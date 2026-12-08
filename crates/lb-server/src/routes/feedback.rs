//! In-app feedback (`plans/feedback.md`).
//!
//! - `POST /feedback`: anyone signed in sends a piece (`NewFeedback`).
//! - `GET /feedback/mine`: what the caller sent, and whether it's fixed.
//! - `GET /feedback/{id}`, `GET /feedback/{id}/screenshot`: one piece, for
//!   its sender or a server admin.
//! - `GET /feedback?status=open|resolved|all`, `POST /feedback/{id}/resolve`
//!   and `…/reopen`: server admins.
//! - `POST /feedback/ingest`: another server forwarding a piece, with the
//!   source token minted for it here (`Authorization: Bearer lbf_…`). Not a
//!   person: no session, no cookie.
//!
//! All of it answers `feedback_off` (404) unless `feedback.enabled`.

use axum::extract::{DefaultBodyLimit, FromRequestParts, Path, Query, State};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use jiff::Timestamp;
use lb_feedback::{
    Author, CompanyRef, FeedbackItem, FeedbackStore, Forwarded, NewFeedback, StatusFilter,
    Submission,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::{Client, Principal, Role};
use crate::error::{ApiError, ApiResult};
use crate::ops::feedback::store_if_enabled;
use crate::state::AppState;

/// Room for a 4 MB screenshot as base64, and the rest.
const BODY_LIMIT: usize = 8 * 1024 * 1024;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/feedback",
            get(list)
                .post(submit)
                .layer(DefaultBodyLimit::max(BODY_LIMIT)),
        )
        .route("/feedback/mine", get(mine))
        .route(
            "/feedback/ingest",
            post(ingest).layer(DefaultBodyLimit::max(BODY_LIMIT)),
        )
        .route("/feedback/{id}", get(one))
        .route("/feedback/{id}/screenshot", get(screenshot))
        .route("/feedback/{id}/resolve", post(resolve))
        .route("/feedback/{id}/reopen", post(reopen))
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> lb_feedback::Result<T> + Send + 'static,
) -> ApiResult<T> {
    Ok(tokio::task::spawn_blocking(f).await??)
}

async fn submit(
    State(s): State<AppState>,
    p: Principal,
    Json(body): Json<NewFeedback>,
) -> ApiResult<(StatusCode, Json<FeedbackItem>)> {
    let store = store_if_enabled(&s)?;
    let screenshot = body.screenshot_bytes()?;
    // The company only if the caller may see it; its name as it is now.
    let company = match body.company_id {
        Some(id) if s.company_role(&p, id)?.is_some() => s
            .companies_for(&p)?
            .into_iter()
            .find(|(c, _)| c.id == id)
            .map(|(c, _)| CompanyRef { id, name: c.name }),
        _ => None,
    };
    let submission = Submission {
        author: Author {
            id: p.user_id.clone(),
            name: p.display_name.clone(),
        },
        company,
        comment: body.comment,
        context: body.context,
        app_version: s.version.to_owned(),
        screenshot,
    };
    let item = blocking(move || store.submit(&submission, Timestamp::now())).await?;
    tracing::info!(id = %item.id, fix_tag = %item.fix_tag, "feedback received");
    s.ops.feedback.wake();
    Ok((StatusCode::CREATED, Json(item)))
}

async fn mine(State(s): State<AppState>, p: Principal) -> ApiResult<Json<Vec<FeedbackItem>>> {
    let store = store_if_enabled(&s)?;
    let me = p.user_id.clone();
    Ok(Json(blocking(move || store.list_by(me.as_deref())).await?))
}

#[derive(Deserialize)]
struct ListQuery {
    #[serde(default)]
    status: StatusFilter,
}

async fn list(
    State(s): State<AppState>,
    p: Principal,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Vec<FeedbackItem>>> {
    p.require(Role::Admin)?;
    let store = store_if_enabled(&s)?;
    Ok(Json(blocking(move || store.list(q.status)).await?))
}

/// A piece the caller may see: their own (sent here), or any for an admin.
async fn visible(
    s: &AppState,
    p: &Principal,
    id: Uuid,
) -> ApiResult<(FeedbackStore, FeedbackItem)> {
    let store = store_if_enabled(s)?;
    let st = store.clone();
    let item = blocking(move || st.get(id))
        .await?
        .ok_or_else(|| ApiError::not_found("feedback"))?;
    let own = item.source.is_none() && item.author.id == p.user_id;
    if !own && p.require(Role::Admin).is_err() {
        // Someone else's is "not found", not "forbidden".
        return Err(ApiError::not_found("feedback"));
    }
    Ok((store, item))
}

async fn one(
    State(s): State<AppState>,
    p: Principal,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<FeedbackItem>> {
    Ok(Json(visible(&s, &p, id).await?.1))
}

async fn screenshot(
    State(s): State<AppState>,
    p: Principal,
    Path(id): Path<Uuid>,
) -> ApiResult<Response> {
    let (store, _) = visible(&s, &p, id).await?;
    let png = blocking(move || store.screenshot(id))
        .await?
        .ok_or_else(|| ApiError::not_found("screenshot"))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "private, max-age=3600"),
        ],
        png,
    )
        .into_response())
}

async fn resolve(
    State(s): State<AppState>,
    p: Principal,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<FeedbackItem>> {
    p.require(Role::Admin)?;
    let store = store_if_enabled(&s)?;
    let by = p.display_name.clone();
    Ok(Json(
        blocking(move || store.set_resolved(id, Some(&by), Timestamp::now())).await?,
    ))
}

async fn reopen(
    State(s): State<AppState>,
    p: Principal,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<FeedbackItem>> {
    p.require(Role::Admin)?;
    let store = store_if_enabled(&s)?;
    Ok(Json(
        blocking(move || store.set_resolved(id, None, Timestamp::now())).await?,
    ))
}

/// A server forwarding feedback, by its source token. Only the
/// `Authorization` header carries it: never a cookie or the query string.
struct Source(String);

impl FromRequestParts<AppState> for Source {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let Some(token) = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(|t| t.trim().to_owned())
            .filter(|t| t.starts_with(lb_feedback::SOURCE_PREFIX))
        else {
            return Err(ApiError::unauthenticated());
        };
        let store = store_if_enabled(state)?;
        let Client(client) = Client::from_request_parts(parts, state).await?;
        let ip = client.ip.map(|ip| ip.to_string());
        blocking(move || store.check_source(&token, ip.as_deref(), Timestamp::now()))
            .await?
            .map(Source)
            .ok_or_else(ApiError::unauthenticated)
    }
}

#[derive(Serialize)]
struct Ingested {
    id: Uuid,
    /// False when this piece had already been forwarded here.
    new: bool,
}

async fn ingest(
    State(s): State<AppState>,
    Source(source): Source,
    Json(item): Json<Forwarded>,
) -> ApiResult<(StatusCode, Json<Ingested>)> {
    let store = store_if_enabled(&s)?;
    let src = source.clone();
    let (id, new) = blocking(move || store.ingest(&src, &item, Timestamp::now())).await?;
    if new {
        tracing::info!(%id, %source, "feedback forwarded here");
    }
    Ok((
        if new {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(Ingested { id, new }),
    ))
}
