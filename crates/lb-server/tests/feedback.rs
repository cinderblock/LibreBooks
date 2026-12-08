//! In-app feedback over the API: off by default, sent and read back, kept to
//! its sender, and forwarded to a collector (another server, on a loopback
//! port).

mod support;

use axum::http::StatusCode;
use base64::Engine as _;
use lb_auth::Role;
use lb_server::ops::{self, OpsOptions};
use pretty_assertions::assert_eq;
use serde_json::{Value, json};
use support::Server;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot really the rest of a png";

fn feedback(comment: &str, company: Option<&str>) -> Value {
    json!({
        "comment": comment,
        "company_id": company,
        "context": {
            "route": "/c/x/register",
            "window": "Checking",
            "target": {
                "selector": "button:nth-of-type(2)",
                "tag": "button",
                "role": "button",
                "name": "Save & Close",
                "rect": { "x": 1.0, "y": 2.0, "width": 80.0, "height": 24.0 }
            },
            "viewport": { "width": 1440.0, "height": 900.0, "scale": 1.0 },
            "shell": "desktop",
            "theme": "light",
            "user_agent": "test",
            "ui_version": "0.1.0"
        },
        "screenshot_png": base64::engine::general_purpose::STANDARD.encode(PNG),
    })
}

async fn enable(s: &Server, forward: Option<Value>) {
    let (_, view) = s.call("GET", "/api/v1/server", None).await;
    let mut settings = view["settings"].clone();
    settings["feedback"] = json!({ "enabled": true, "forward": forward });
    let (st, v) = s.call("PUT", "/api/v1/server", Some(settings)).await;
    assert_eq!(st, StatusCode::OK, "{v}");
}

#[tokio::test]
async fn feedback_is_off_until_turned_on() {
    let s = Server::open(OpsOptions::default());
    let (_, session) = s.call("GET", "/api/v1/session", None).await;
    assert_eq!(session["feedback"], false);
    let (st, v) = s
        .call("POST", "/api/v1/feedback", Some(feedback("hi", None)))
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["error"]["code"], "feedback_off");
    assert!(!s.dir.path().join("feedback.db").exists());

    enable(&s, None).await;
    let (_, session) = s.call("GET", "/api/v1/session", None).await;
    assert_eq!(session["feedback"], true);
}

#[tokio::test]
async fn feedback_is_kept_with_its_screenshot_and_resolved() {
    let s = Server::open(OpsOptions::default());
    enable(&s, None).await;
    let company = s.company("Acme").await;

    let (st, item) = s
        .call(
            "POST",
            "/api/v1/feedback",
            Some(feedback("Save & Close is too far right", Some(&company))),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED, "{item}");
    assert_eq!(item["company"]["name"], "Acme");
    assert_eq!(item["context"]["target"]["name"], "Save & Close");
    assert_eq!(item["has_screenshot"], true);
    assert_eq!(item["fix_tag"].as_str().unwrap().len(), 16);
    let id = item["id"].as_str().unwrap();

    let (_, mine) = s.call("GET", "/api/v1/feedback/mine", None).await;
    assert_eq!(mine[0]["id"], id);
    let shot = s
        .raw("GET", &format!("/api/v1/feedback/{id}/screenshot"), None)
        .await;
    assert_eq!(shot.status, StatusCode::OK);
    assert_eq!(shot.headers["content-type"], "image/png");
    assert_eq!(shot.bytes, PNG);

    let (st, v) = s
        .call("POST", &format!("/api/v1/feedback/{id}/resolve"), None)
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (_, open) = s.call("GET", "/api/v1/feedback", None).await;
    assert_eq!(open, json!([]));
    let (_, all) = s.call("GET", "/api/v1/feedback?status=all", None).await;
    assert_eq!(all[0]["id"], id);

    // Not a PNG, or nothing said: refused.
    let mut bad = feedback("x", None);
    bad["screenshot_png"] = json!("R0lGODlh");
    let (st, _) = s.call("POST", "/api/v1/feedback", Some(bad)).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = s
        .call("POST", "/api/v1/feedback", Some(feedback("  ", None)))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn people_see_only_their_own_and_admins_see_all() {
    let mut s = Server::with_sessions(OpsOptions::default());
    s.cookie = Some(s.sign_in("Ada", Role::Admin).await);
    enable(&s, None).await;
    let admin = s.cookie.clone();

    s.cookie = Some(s.sign_in("Bea", Role::Bookkeeper).await);
    let (st, item) = s
        .call("POST", "/api/v1/feedback", Some(feedback("from Bea", None)))
        .await;
    assert_eq!(st, StatusCode::CREATED, "{item}");
    assert_eq!(item["author"]["name"], "Bea");
    let id = item["id"].as_str().unwrap().to_owned();
    let (st, _) = s.call("GET", &format!("/api/v1/feedback/{id}"), None).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = s.call("GET", "/api/v1/feedback", None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = s
        .call("POST", &format!("/api/v1/feedback/{id}/resolve"), None)
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    s.cookie = Some(s.sign_in("Cy", Role::Viewer).await);
    let (_, mine) = s.call("GET", "/api/v1/feedback/mine", None).await;
    assert_eq!(mine, json!([]));
    let (st, _) = s.call("GET", &format!("/api/v1/feedback/{id}"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = s
        .call("GET", &format!("/api/v1/feedback/{id}/screenshot"), None)
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    s.cookie = admin;
    let (_, all) = s.call("GET", "/api/v1/feedback", None).await;
    assert_eq!(all[0]["author"]["name"], "Bea");
}

#[tokio::test]
async fn feedback_is_forwarded_to_a_collector_once() {
    // The collector: another server, with a source token for the sender.
    let collector = Server::open(OpsOptions::default());
    enable(&collector, None).await;
    let token = ops::feedback::store(&collector.state)
        .unwrap()
        .add_source("cad-3", jiff::Timestamp::now())
        .unwrap();
    let base = support::serve(collector.app.clone()).await;

    // The sender, with the token in its secrets.
    let sender = Server::open(OpsOptions::default());
    let (st, _) = sender
        .call(
            "PUT",
            &format!("/api/v1/server/secrets/{}", ops::feedback::FORWARD_SECRET),
            Some(json!({ "value": token })),
        )
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (st, item) = sender
        .call(
            "POST",
            "/api/v1/feedback",
            Some(feedback("before forwarding", None)),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{item}");
    enable(
        &sender,
        Some(json!({ "url": base, "token_ref": "secret:feedback-forward" })),
    )
    .await;
    let (_, item) = sender
        .call(
            "POST",
            "/api/v1/feedback",
            Some(feedback("forward me", None)),
        )
        .await;

    let report = ops::feedback::forward_once(&sender.state).await.unwrap();
    assert_eq!((report.sent, report.failed), (1, 0));
    assert_eq!(
        ops::feedback::forward_once(&sender.state)
            .await
            .unwrap()
            .sent,
        0
    );
    let (_, mine) = sender.call("GET", "/api/v1/feedback/mine", None).await;
    assert_eq!(mine[0]["forward"]["attempts"], 1);
    assert!(mine[0]["forward"]["sent_at"].is_string());

    let (_, got) = collector.call("GET", "/api/v1/feedback", None).await;
    assert_eq!(got.as_array().unwrap().len(), 1);
    assert_eq!(got[0]["source"], "cad-3");
    assert_eq!(got[0]["origin_id"], item["id"]);
    assert_eq!(got[0]["fix_tag"], item["fix_tag"]);
    assert_eq!(got[0]["comment"], "forward me");
    assert_eq!(got[0]["has_screenshot"], true);

    // The same piece again is the same piece; a bad token is refused.
    let client = reqwest::Client::new();
    let due = json!({
        "origin_id": item["id"], "created_at": item["created_at"], "author": item["author"],
        "company": null, "comment": "forward me", "context": item["context"],
        "app_version": "0.1.0",
    });
    let res = client
        .post(format!("{base}/api/v1/feedback/ingest"))
        .bearer_auth(&token)
        .json(&due)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::OK);
    assert_eq!(res.json::<Value>().await.unwrap()["new"], false);
    let res = client
        .post(format!("{base}/api/v1/feedback/ingest"))
        .bearer_auth("lbf_not-a-real-token")
        .json(&due)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_collector_that_refuses_is_retried_later() {
    let collector = Server::open(OpsOptions::default());
    enable(&collector, None).await;
    let base = support::serve(collector.app.clone()).await;

    let sender = Server::open(OpsOptions::default());
    sender
        .call(
            "PUT",
            "/api/v1/server/secrets/feedback-forward",
            Some(json!({ "value": "lbf_revoked-or-never-minted" })),
        )
        .await;
    enable(
        &sender,
        Some(json!({ "url": base, "token_ref": "secret:feedback-forward" })),
    )
    .await;
    sender
        .call("POST", "/api/v1/feedback", Some(feedback("x", None)))
        .await;
    let report = ops::feedback::forward_once(&sender.state).await.unwrap();
    assert_eq!((report.sent, report.failed), (0, 1));
    let (_, mine) = sender.call("GET", "/api/v1/feedback/mine", None).await;
    let err = mine[0]["forward"]["last_error"].as_str().unwrap();
    assert!(err.contains("refused this server's token"), "{err}");
    // Not due again yet.
    let report = ops::feedback::forward_once(&sender.state).await.unwrap();
    assert_eq!((report.sent, report.failed), (0, 0));
}

#[tokio::test]
async fn a_bad_collector_address_is_refused_with_the_settings() {
    let s = Server::open(OpsOptions::default());
    let (_, view) = s.call("GET", "/api/v1/server", None).await;
    let mut settings = view["settings"].clone();
    settings["feedback"] = json!({
        "enabled": true,
        "forward": { "url": "http://collector.example.com", "token_ref": "secret:missing" }
    });
    let (st, v) = s.call("PUT", "/api/v1/server", Some(settings)).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    let msg = v["error"]["message"].as_str().unwrap();
    assert!(msg.contains("must be https"), "{msg}");
    assert!(msg.contains("feedback collector token"), "{msg}");
}
