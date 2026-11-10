//! The LibreHours exchange (`plans/librehours-integration.md`): the endpoints a
//! LibreHours that *pushes* calls, and the admin routes that set the exchange
//! up.
//!
//! **Exchange endpoints** (`/c/{company}/hours/*`) answer a program, not a
//! person. The caller presents an integration token (`Authorization: Bearer
//! lbi_…`, minted below), and checking it gives a [`lb_auth::IntegrationPrincipal`]
//! that is good for this one company and the `hours` scope, and nothing else.
//! Every request also names the LibreHours sending it
//! (`X-LibreHours-Instance`). The first one to call pairs with the company,
//! and from then on a different instance is refused, so a token pasted into
//! the wrong LibreHours can't mix two businesses' time. The work itself is
//! `lb-hours`'s; this file only maps it onto HTTP.
//!
//! **Admin routes** (company admins, signed in as people):
//! - `GET`/`PUT /c/{company}/hours-exchange`: the exchange's settings (on or
//!   off, push/pull/both, the pairing, whether LibreHours may create jobs).
//! - `PUT /c/{company}/hours-exchange/key`: save the key a LibreHours we pull
//!   from minted (kept in the server's secrets, never shown again).
//! - `GET /c/{company}/hours-exchange/status`, `POST …/fetch-now`: the last
//!   pull, and one now.
//! - `GET`/`POST /c/{company}/integration-tokens` and `DELETE …/{id}`: the
//!   tokens a pushing LibreHours uses.

use axum::extract::{FromRequestParts, Path, Query, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use lb_auth::{
    IntegrationPrincipal, IntegrationScope, IntegrationTokenId, IntegrationTokenInfo,
    MintedIntegrationToken, NewIntegrationToken,
};
use lb_core::CompanyId;
use lb_hours::settings::{self, ExchangeSettings};
use lb_hours::{
    HoursRecord, JobRequest, JobResult, MAX_BATCH, Outcome, PROTOCOL, Sender, apply_records,
    changes, jobs, lists,
};
use lb_store::{Books, company};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::blocking;
use crate::auth::{Client, Principal, Role};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

/// The header naming the LibreHours instance making a request.
pub const INSTANCE_HEADER: &str = "x-librehours-instance";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/hours/hello", get(hello))
        .route("/hours/lists", get(get_lists))
        .route("/hours/records", post(post_records))
        .route("/hours/changes", get(get_changes))
        .route("/hours/outcomes", post(post_outcomes))
        .route("/hours/jobs", post(post_jobs))
        .route("/hours-exchange", get(get_settings).put(put_settings))
        .route("/hours-exchange/key", axum::routing::put(put_key))
        .route("/hours-exchange/status", get(get_status))
        .route("/hours-exchange/fetch-now", post(fetch_now))
        .route("/integration-tokens", get(list_tokens).post(create_token))
        .route("/integration-tokens/{id}", delete(revoke_token))
}

/// A program calling with an integration token. Only the `Authorization`
/// header carries it: never a cookie (a browser would send that by itself)
/// or the query string (which ends up in logs).
#[derive(Clone, Debug)]
pub struct Program(pub IntegrationPrincipal);

impl FromRequestParts<AppState> for Program {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let Some(token) = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(|t| t.trim().to_owned())
            .filter(|t| t.starts_with("lbi_"))
        else {
            return Err(ApiError::unauthenticated());
        };
        let Some(sessions) = &state.sessions else {
            return Err(ApiError::unauthenticated());
        };
        let Client(client) = Client::from_request_parts(parts, state).await?;
        let store = sessions.store.clone();
        let p =
            tokio::task::spawn_blocking(move || store.validate_integration_token(&token, &client))
                .await??;
        Ok(Program(p))
    }
}

/// The LibreHours instance a request comes from.
fn instance(headers: &HeaderMap) -> ApiResult<String> {
    headers
        .get(INSTANCE_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| !v.is_empty() && v.len() <= 100 && v.chars().all(|c| c.is_ascii_graphic()))
        .map(str::to_owned)
        .ok_or_else(|| {
            ApiError::invalid(format!(
                "say which LibreHours is calling in the {INSTANCE_HEADER} header"
            ))
        })
}

/// Everything an exchange request needs, once it has checked out: the token
/// is this company's, the exchange is on and takes pushes, and the caller is
/// the paired LibreHours (pairing it if none is yet).
struct Exchange {
    books: Books,
    sender: Sender,
    settings: ExchangeSettings,
}

async fn exchange(
    state: &AppState,
    program: &Program,
    company: CompanyId,
    headers: &HeaderMap,
) -> ApiResult<Exchange> {
    program
        .0
        .require(company, IntegrationScope::Hours)
        .map_err(|_| ApiError::unauthenticated())?;
    let instance = instance(headers)?;
    let books = state.companies.get(company)?;
    let (settings, paired) = {
        let books = books.clone();
        let instance = instance.clone();
        let actor = Sender {
            hours_instance: instance.clone(),
            name: program.0.name.clone(),
        }
        .actor();
        blocking(move || {
            let settings = settings::load(&books)?;
            if !settings.enabled || !settings.mode.pushes() {
                return Ok((settings, true));
            }
            let paired = match settings.hours_instance.as_deref() {
                Some(i) => i == instance,
                None => books.write(&actor, |w| settings::pair(w, &instance))?,
            };
            Ok((settings::load(&books)?, paired))
        })
        .await?
    };
    if !settings.enabled {
        return Err(ApiError::forbidden().with_detail(json!({
            "reason": "the LibreHours exchange is turned off for this company"
        })));
    }
    if !settings.mode.pushes() {
        return Err(ApiError::forbidden().with_detail(json!({
            "reason": "this company asks LibreHours for time (pull); it doesn't take pushes"
        })));
    }
    if !paired {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "wrong_instance",
            "this company is paired with another LibreHours",
        ));
    }
    Ok(Exchange {
        books,
        sender: Sender {
            hours_instance: instance,
            name: program.0.name.clone(),
        },
        settings,
    })
}

async fn hello(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    program: Program,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let ex = exchange(&state, &program, company, &headers).await?;
    let books = ex.books.clone();
    let info = blocking(move || books.read(company::info)).await?;
    Ok(Json(json!({
        "protocol": PROTOCOL,
        "books_company": company,
        "company_name": info.name,
        "hours_instance": ex.sender.hours_instance,
        "mode": ex.settings.mode,
        "allow_job_create": ex.settings.allow_job_create,
        "max_batch": MAX_BATCH,
    })))
}

async fn get_lists(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    program: Program,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let ex = exchange(&state, &program, company, &headers).await?;
    let books = ex.books;
    let snapshot = blocking(move || books.read(lists::snapshot)).await?;
    let etag = HeaderValue::from_str(&snapshot.etag)
        .map_err(|_| ApiError::internal("the lists' etag isn't a header value"))?;
    if headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|v| v.as_bytes() == snapshot.etag.as_bytes())
    {
        return Ok((StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response());
    }
    Ok(([(header::ETAG, etag)], Json(snapshot)).into_response())
}

#[derive(Deserialize)]
struct Records {
    records: Vec<HoursRecord>,
}

#[derive(Serialize)]
struct Outcomes {
    outcomes: Vec<Outcome>,
}

fn batch<T>(items: &[T]) -> ApiResult<()> {
    if items.len() > MAX_BATCH {
        return Err(ApiError::invalid(format!(
            "send at most {MAX_BATCH} at a time"
        )));
    }
    Ok(())
}

async fn post_records(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    program: Program,
    headers: HeaderMap,
    Json(body): Json<Records>,
) -> ApiResult<Json<Outcomes>> {
    batch(&body.records)?;
    let ex = exchange(&state, &program, company, &headers).await?;
    let outcomes =
        blocking(move || Ok(apply_records(&ex.books, &ex.sender, &body.records))).await?;
    Ok(Json(Outcomes { outcomes }))
}

#[derive(Deserialize)]
struct ChangesQuery {
    #[serde(default)]
    limit: Option<usize>,
}

async fn get_changes(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    program: Program,
    headers: HeaderMap,
    Query(q): Query<ChangesQuery>,
) -> ApiResult<Json<Value>> {
    let ex = exchange(&state, &program, company, &headers).await?;
    let limit = q.limit.unwrap_or(MAX_BATCH);
    let mut records = blocking(move || changes::pending(&ex.books, &ex.sender, limit)).await?;
    crate::ops::hours::name_changers(&state, &mut records);
    Ok(Json(json!({ "records": records })))
}

#[derive(Deserialize)]
struct OutcomesBody {
    outcomes: Vec<Outcome>,
}

async fn post_outcomes(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    program: Program,
    headers: HeaderMap,
    Json(body): Json<OutcomesBody>,
) -> ApiResult<StatusCode> {
    batch(&body.outcomes)?;
    let ex = exchange(&state, &program, company, &headers).await?;
    blocking(move || changes::acknowledge(&ex.books, &ex.sender, &body.outcomes)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct JobsBody {
    requests: Vec<JobRequest>,
}

#[derive(Serialize)]
struct JobsReply {
    results: Vec<JobResult>,
}

async fn post_jobs(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    program: Program,
    headers: HeaderMap,
    Json(body): Json<JobsBody>,
) -> ApiResult<Json<JobsReply>> {
    batch(&body.requests)?;
    let ex = exchange(&state, &program, company, &headers).await?;
    let allow = ex.settings.allow_job_create;
    let results = blocking(move || {
        Ok(jobs::request_jobs(
            &ex.books,
            &ex.sender,
            allow,
            &body.requests,
        ))
    })
    .await?;
    Ok(Json(JobsReply { results }))
}

// ---- admin ----

async fn get_settings(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    p: Principal,
) -> ApiResult<Json<ExchangeSettings>> {
    let books = state.books_for(&p, company, Role::Admin)?;
    Ok(Json(blocking(move || settings::load(&books)).await?))
}

async fn put_settings(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    p: Principal,
    Json(mut new): Json<ExchangeSettings>,
) -> ApiResult<Json<ExchangeSettings>> {
    let books = state.books_for(&p, company, Role::Admin)?;
    if let Some(key) = &new.key_ref {
        // Only this company's own secrets: a reference to anything else could
        // send a server secret to an address the admin typed.
        let own = format!("secret:hours.{company}.");
        if !key.starts_with(&own) {
            return Err(ApiError::invalid(format!(
                "LibreHours' key must be one of this company's secrets ({own}…)"
            )));
        }
    }
    if let Some(url) = &new.hours_url {
        let ok = url::Url::parse(url)
            .ok()
            .filter(|u| matches!(u.scheme(), "https" | "http") && u.host().is_some());
        if ok.is_none() {
            return Err(ApiError::invalid(
                "LibreHours' address must be an http(s) URL",
            ));
        }
    }
    new.hours_instance = new
        .hours_instance
        .map(|i| i.trim().to_owned())
        .filter(|i| !i.is_empty());
    let actor = p.actor();
    let saved = blocking(move || {
        books.write(&actor, |w| settings::save(w, &new))?;
        settings::load(&books)
    })
    .await?;
    state.ops.hours.forget_lists(company);
    Ok(Json(saved))
}

#[derive(Deserialize)]
struct KeyBody {
    key: String,
}

/// Save LibreHours' key for pulling, as `secret:hours.<company>.key`, and
/// point the settings at it.
async fn put_key(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    p: Principal,
    Json(body): Json<KeyBody>,
) -> ApiResult<Json<ExchangeSettings>> {
    let books = state.books_for(&p, company, Role::Admin)?;
    let key = body.key.trim().to_owned();
    if key.len() < 20 || key.chars().any(char::is_whitespace) {
        return Err(ApiError::invalid(
            "that doesn't look like a LibreHours key; copy it whole from LibreHours' Accounting page",
        ));
    }
    let name = crate::ops::hours::key_secret_name(company);
    state
        .ops
        .secrets
        .set(&name, &key)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let actor = p.actor();
    let saved = blocking(move || {
        let mut s = settings::load(&books)?;
        s.key_ref = Some(format!("secret:{name}"));
        books.write(&actor, |w| settings::save(w, &s))?;
        settings::load(&books)
    })
    .await?;
    Ok(Json(saved))
}

async fn get_status(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    p: Principal,
) -> ApiResult<Json<crate::ops::hours::PullStatus>> {
    state.books_for(&p, company, Role::Admin)?;
    Ok(Json(state.ops.hours.status(company)))
}

async fn fetch_now(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    p: Principal,
) -> ApiResult<Json<crate::ops::hours::PullReport>> {
    state.books_for(&p, company, Role::Admin)?;
    crate::ops::hours::pull_once(&state, company)
        .await
        .map(Json)
        .map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, "librehours", e.0))
}

fn auth_store(state: &AppState) -> ApiResult<lb_auth::AuthStore> {
    state
        .sessions
        .as_ref()
        .map(|s| s.store.clone())
        .ok_or_else(|| {
            ApiError::invalid(
                "integration tokens need sign-in turned on (they are kept with the server's users)",
            )
        })
}

async fn list_tokens(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    p: Principal,
) -> ApiResult<Json<Vec<IntegrationTokenInfo>>> {
    state.books_for(&p, company, Role::Admin)?;
    let store = auth_store(&state)?;
    let person = p.person()?.clone();
    let list = tokio::task::spawn_blocking(move || store.list_integration_tokens(&person, company))
        .await??;
    Ok(Json(list))
}

async fn create_token(
    State(state): State<AppState>,
    Path(company): Path<CompanyId>,
    p: Principal,
    Json(new): Json<NewIntegrationToken>,
) -> ApiResult<Json<MintedIntegrationToken>> {
    state.books_for(&p, company, Role::Admin)?;
    let store = auth_store(&state)?;
    let person = p.person()?.clone();
    let minted =
        tokio::task::spawn_blocking(move || store.create_integration_token(&person, company, &new))
            .await??;
    Ok(Json(minted))
}

async fn revoke_token(
    State(state): State<AppState>,
    Path((company, id)): Path<(CompanyId, IntegrationTokenId)>,
    p: Principal,
) -> ApiResult<StatusCode> {
    state.books_for(&p, company, Role::Admin)?;
    let store = auth_store(&state)?;
    let person = p.person()?.clone();
    tokio::task::spawn_blocking(move || store.revoke_integration_token(&person, company, id))
        .await??;
    Ok(StatusCode::NO_CONTENT)
}
