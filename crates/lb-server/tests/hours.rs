//! The LibreHours exchange over HTTP: integration tokens, pairing, the push
//! endpoints, and the admin routes around them.

mod support;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use lb_auth::Role;
use lb_core::{CompanyId, Entity, EntityKind};
use lb_server::OpsOptions;
use lb_store::{Actor, entities};
use serde_json::{Value, json};
use support::{Reply, Server};
use tower::ServiceExt;
use uuid::Uuid;

const INSTANCE: &str = "hours-instance-1";

/// A request as LibreHours sends it: a bearer token, its instance, no cookie,
/// no browser headers.
async fn program(
    s: &Server,
    token: &str,
    instance: &str,
    method: &str,
    uri: &str,
    body: Option<Value>,
) -> Reply {
    let mut req = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header("x-librehours-instance", instance);
    let body = match body {
        Some(b) => {
            req = req.header("content-type", "application/json");
            Body::from(b.to_string())
        }
        None => Body::empty(),
    };
    let res = s
        .app
        .clone()
        .oneshot(req.body(body).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    Reply {
        status,
        headers,
        bytes,
    }
}

struct Setup {
    s: Server,
    company: String,
    token: String,
    dana: String,
}

/// A company with an employee, the exchange turned on, and a token.
async fn setup(settings: Value) -> Setup {
    let mut s = Server::with_sessions(OpsOptions::default());
    s.cookie = Some(s.sign_in("Ada", Role::Admin).await);
    let company = s.company("Hours Co").await;
    let books = s
        .state
        .companies
        .get(company.parse::<CompanyId>().unwrap())
        .unwrap();
    let dana = books
        .write(&Actor::system(), |w| {
            entities::save(w, Entity::blank(EntityKind::Employee, "Dana Lee"))
        })
        .unwrap()
        .id
        .to_string();
    let (st, v) = s
        .call(
            "PUT",
            &format!("/api/v1/c/{company}/hours-exchange"),
            Some(settings),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (st, minted) = s
        .call(
            "POST",
            &format!("/api/v1/c/{company}/integration-tokens"),
            Some(json!({ "scope": "hours", "name": "LibreHours (time.example.com)" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{minted}");
    let token = minted["token"].as_str().unwrap().to_owned();
    Setup {
        s,
        company,
        token,
        dana,
    }
}

fn on() -> Value {
    json!({ "enabled": true, "mode": "push" })
}

#[tokio::test]
async fn a_pushing_libre_hours_says_hello_and_sends_time() {
    let t = setup(on()).await;
    let base = format!("/api/v1/c/{}/hours", t.company);

    let r = program(
        &t.s,
        &t.token,
        INSTANCE,
        "GET",
        &format!("{base}/hello"),
        None,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let hello = r.json();
    assert_eq!(hello["protocol"], 1);
    assert_eq!(hello["company_name"], "Hours Co");
    assert_eq!(hello["hours_instance"], INSTANCE);

    // The first caller is now the paired one.
    let (_, settings) =
        t.s.call(
            "GET",
            &format!("/api/v1/c/{}/hours-exchange", t.company),
            None,
        )
        .await;
    assert_eq!(settings["hours_instance"], INSTANCE);

    // Lists, with an etag that makes a repeat poll cheap.
    let r = program(
        &t.s,
        &t.token,
        INSTANCE,
        "GET",
        &format!("{base}/lists"),
        None,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["people"][0]["name"], "Dana Lee");
    let etag = r.headers[header::ETAG].to_str().unwrap().to_owned();
    let again =
        t.s.app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("{base}/lists"))
                    .header(header::AUTHORIZATION, format!("Bearer {}", t.token))
                    .header("x-librehours-instance", INSTANCE)
                    .header(header::IF_NONE_MATCH, &etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
    assert_eq!(again.status(), StatusCode::NOT_MODIFIED);

    // A record, and what became of it. No X-LibreBooks header is needed: a
    // bearer token isn't something a browser sends by itself.
    let entry = Uuid::new_v4();
    let r = program(
        &t.s,
        &t.token,
        INSTANCE,
        "POST",
        &format!("{base}/records"),
        Some(json!({ "records": [{
            "entry_id": entry, "hours_rev": 1, "books_rev": 0, "state": "live",
            "date": "2026-11-09", "person": t.dana, "hours": "1.5",
            "billable": false, "notes": "Site visit"
        }] })),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let out = &r.json()["outcomes"][0];
    assert_eq!(out["result"], "applied", "{out}");
    let txn = out["txn_id"].as_str().unwrap().to_owned();

    // People see it as an ordinary time transaction.
    let (st, got) =
        t.s.call("GET", &format!("/api/v1/c/{}/txns/{txn}", t.company), None)
            .await;
    assert_eq!(st, StatusCode::OK, "{got}");
    assert_eq!(got["txn"]["txn_type"], "TimeTracking");
    assert_eq!(got["txn"]["lines"][0]["description"], "Site visit");

    // Nothing changed in the books yet, so nothing goes back.
    let r = program(
        &t.s,
        &t.token,
        INSTANCE,
        "GET",
        &format!("{base}/changes"),
        None,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["records"], json!([]));
}

#[tokio::test]
async fn the_token_opens_only_its_own_company_and_nothing_else() {
    let t = setup(on()).await;
    let other = t.s.company("Other Co").await;

    for uri in [
        format!("/api/v1/c/{other}/hours/hello"),
        format!("/api/v1/c/{}/accounts", t.company),
        format!("/api/v1/c/{}/txns", t.company),
        "/api/v1/companies".to_owned(),
        "/api/v1/session".to_owned(),
    ] {
        let r = program(&t.s, &t.token, INSTANCE, "GET", &uri, None).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{uri}: {}", r.text());
    }
    // A person's session can't call the exchange either.
    let (st, _) =
        t.s.call("GET", &format!("/api/v1/c/{}/hours/hello", t.company), None)
            .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_second_libre_hours_is_refused_once_one_is_paired() {
    let t = setup(on()).await;
    let hello = format!("/api/v1/c/{}/hours/hello", t.company);
    assert_eq!(
        program(&t.s, &t.token, INSTANCE, "GET", &hello, None)
            .await
            .status,
        StatusCode::OK
    );
    let r = program(&t.s, &t.token, "someone-else", "GET", &hello, None).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(r.json()["error"]["code"], "wrong_instance");
    let r = program(&t.s, &t.token, "", "GET", &hello, None).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn off_or_pull_only_means_no_pushes() {
    for (settings, why) in [
        (json!({ "enabled": false, "mode": "push" }), "turned off"),
        (json!({ "enabled": true, "mode": "pull" }), "pull"),
    ] {
        let t = setup(settings).await;
        let r = program(
            &t.s,
            &t.token,
            INSTANCE,
            "GET",
            &format!("/api/v1/c/{}/hours/hello", t.company),
            None,
        )
        .await;
        assert_eq!(r.status, StatusCode::FORBIDDEN);
        assert!(
            r.json()["error"]["detail"]["reason"]
                .as_str()
                .unwrap()
                .contains(why)
        );
    }
}

#[tokio::test]
async fn a_revoked_token_stops_working() {
    let t = setup(on()).await;
    let (_, list) =
        t.s.call(
            "GET",
            &format!("/api/v1/c/{}/integration-tokens", t.company),
            None,
        )
        .await;
    let id = list[0]["id"].as_str().unwrap().to_owned();
    assert!(list[0].get("token").is_none(), "the secret is never listed");
    let (st, _) =
        t.s.call(
            "DELETE",
            &format!("/api/v1/c/{}/integration-tokens/{id}", t.company),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let r = program(
        &t.s,
        &t.token,
        INSTANCE,
        "GET",
        &format!("/api/v1/c/{}/hours/hello", t.company),
        None,
    )
    .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn only_admins_set_up_the_exchange() {
    let mut t = setup(on()).await;
    let bob = t.s.sign_in("Bob", Role::Bookkeeper).await;
    t.s.cookie = Some(bob);
    for (method, uri, body) in [
        ("GET", "hours-exchange", None),
        ("PUT", "hours-exchange", Some(on())),
        ("GET", "integration-tokens", None),
        (
            "POST",
            "integration-tokens",
            Some(json!({ "scope": "hours", "name": "Mine" })),
        ),
    ] {
        let (st, _) =
            t.s.call(method, &format!("/api/v1/c/{}/{uri}", t.company), body)
                .await;
        assert!(
            st == StatusCode::NOT_FOUND || st == StatusCode::FORBIDDEN,
            "{method} {uri}: {st}"
        );
    }
}

#[tokio::test]
async fn the_key_for_pulling_must_be_this_companys_own_secret() {
    let t = setup(on()).await;
    let uri = format!("/api/v1/c/{}/hours-exchange", t.company);
    let (st, _) =
        t.s.call(
            "PUT",
            &uri,
            Some(json!({ "enabled": true, "mode": "pull", "key_ref": "env:SOME_SERVER_SECRET" })),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let own = format!("secret:hours.{}.key", t.company);
    let (st, v) =
        t.s.call(
            "PUT",
            &uri,
            Some(json!({
                "enabled": true, "mode": "pull", "key_ref": own,
                "hours_url": "https://time.example.com"
            })),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["key_ref"], own);
    let (st, _) =
        t.s.call(
            "PUT",
            &uri,
            Some(json!({ "enabled": true, "mode": "pull", "hours_url": "ftp://nope" })),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}
