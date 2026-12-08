//! Health, the session, the company list, a new company (from its
//! information, or read from QuickBooks first), and bringing a company in from
//! a `.lbk` file.

use axum::Json;
use axum::extract::{Multipart, State};
use axum::http::StatusCode;
use lb_core::CompanyInfo;
use lb_qbd::config::ImportSettings;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;

use crate::auth::{Principal, Role};
use crate::error::{ApiError, ApiResult};
use crate::ops::backups;
use crate::state::AppState;

/// The most a `.lbk` upload may be: well past any company file SQLite would
/// still be a sensible home for.
pub const IMPORT_BODY_LIMIT: usize = 8 << 30;

pub async fn health(State(s): State<AppState>) -> Json<Value> {
    Json(json!({ "ok": true, "version": s.version, "mode": s.mode }))
}

pub async fn session(State(s): State<AppState>, p: Principal) -> ApiResult<Json<Value>> {
    let companies = companies_json(&s, &p)?;
    let kind = p.session.as_ref().map(|sp| sp.kind);
    let alpha_notice = crate::notices::alpha_for(&s, &p)?;
    Ok(Json(json!({
        "user": {
            "id": p.user_id,
            "display_name": p.display_name,
            "role": p.role,
            "kind": kind,
            "alpha_notice": alpha_notice,
        },
        "companies": companies,
        "sign_in": s.sessions.is_some(),
        // The Feedback button (plans/feedback.md).
        "feedback": crate::ops::feedback::enabled(&s),
    })))
}

#[derive(Deserialize)]
pub struct AcceptNotice {
    version: u32,
}

/// `POST /alpha-notice`: the caller accepted the web UI's alpha-software
/// notice `version`; answers what's now stored (never a lower version).
pub async fn accept_alpha_notice(
    State(s): State<AppState>,
    p: Principal,
    Json(body): Json<AcceptNotice>,
) -> ApiResult<Json<lb_auth::NoticeAcceptance>> {
    let accepted =
        tokio::task::spawn_blocking(move || crate::notices::accept_alpha(&s, &p, body.version))
            .await??;
    Ok(Json(accepted))
}

pub async fn companies(State(s): State<AppState>, p: Principal) -> ApiResult<Json<Value>> {
    Ok(Json(companies_json(&s, &p)?))
}

fn companies_json(s: &AppState, p: &Principal) -> ApiResult<Value> {
    Ok(json!(
        s.companies_for(p)?
            .into_iter()
            .map(|(c, role)| json!({ "id": c.id, "name": c.name, "role": role, "color": c.color }))
            .collect::<Vec<_>>()
    ))
}

#[derive(Deserialize)]
pub struct CreateCompany {
    info: CompanyInfo,
    /// New company → From QuickBooks: how this company reaches its QuickBooks
    /// (its import settings from the start).
    #[serde(default)]
    import: Option<CreateImport>,
}

#[derive(Deserialize)]
struct CreateImport {
    settings: ImportSettings,
    #[serde(default)]
    bridge_key: Option<String>,
}

/// `POST /companies` (server admin): a new company from its information, and
/// optionally its QuickBooks import settings. The settings are checked first,
/// so a connection that can't work never leaves a company half made. A new
/// company always gets its own Web Connector user name and `.qwc` ids.
pub async fn create_company(
    State(s): State<AppState>,
    p: Principal,
    Json(body): Json<CreateCompany>,
) -> ApiResult<Json<Value>> {
    p.require(Role::Admin)?;
    let import = body.import.map(|mut i| {
        // Minted with the company (`apply_settings` keeps the stored ones).
        i.settings.qbwc = ImportSettings::default().qbwc;
        i.settings.qbwc.user_name.clear();
        i.settings.bridge.key_ref = None;
        i.bridge_key = i.bridge_key.filter(|k| !k.trim().is_empty());
        i
    });
    if let Some(i) = &import {
        // As they'll be once the company has its own Web Connector user name.
        let check = ImportSettings {
            qbwc: ImportSettings::new_for("new").qbwc,
            ..i.settings.clone()
        };
        crate::import::check_problems(&check.problems_with_key(i.bridge_key.is_some()))?;
    }
    let name = body.info.name.trim().to_owned();
    let color = body.info.theme_color;
    let s2 = s.clone();
    let id = tokio::task::spawn_blocking(move || s2.companies.create(&body.info)).await??;
    if let Some(i) = import {
        let books = s.companies.get(id)?;
        crate::import::apply_settings(&s, id, &books, i.settings, i.bridge_key).await?;
    }
    // What `GET /companies` would list, so the picker needn't ask again.
    Ok(Json(
        json!({ "id": id, "name": name, "role": p.role, "color": color }),
    ))
}

/// `GET /companies/qbd` (server admin): how this server can reach QuickBooks
/// before a company exists.
pub async fn qbd_host(p: Principal) -> ApiResult<Json<crate::import::QbdHost>> {
    p.require(Role::Admin)?;
    Ok(Json(crate::import::QbdHost {
        sdk_available: crate::import::sdk_available(),
        quickbooks: crate::import::quickbooks_here().await,
    }))
}

/// `POST /companies/qbd/preview` (server admin): QuickBooks' company
/// information, read through the bridge or the SDK, for New company → From
/// QuickBooks. Reads only.
pub async fn qbd_preview(
    State(s): State<AppState>,
    p: Principal,
    Json(body): Json<crate::import::QbdPreviewBody>,
) -> ApiResult<Json<crate::import::QbdPreview>> {
    p.require(Role::Admin)?;
    Ok(Json(crate::import::preview(&s, body).await?))
}

/// `POST /companies/import` (multipart `file`: a `.lbk` from `GET
/// /c/:company/backups/export` or the desktop app; `name?`): the file becomes a
/// **new** company with a fresh id. Server admin. The upload streams to a
/// working file under the data folder, so a large company doesn't sit in
/// memory.
pub async fn import_company(
    State(s): State<AppState>,
    p: Principal,
    mut form: Multipart,
) -> ApiResult<(StatusCode, Json<Value>)> {
    p.require(Role::Admin)?;
    let work = s.ops.data_dir().join(".restore");
    tokio::fs::create_dir_all(&work)
        .await
        .map_err(|e| ApiError::internal(format!("could not create {}: {e}", work.display())))?;
    let upload = work.join(format!("{}.lbk", uuid::Uuid::now_v7()));
    let mut name: Option<String> = None;
    let mut received = false;
    let outcome: ApiResult<()> = async {
        while let Some(mut field) = form
            .next_field()
            .await
            .map_err(|e| ApiError::invalid(e.to_string()))?
        {
            match field.name() {
                Some("file") => {
                    let mut out = tokio::fs::File::create(&upload).await.map_err(|e| {
                        ApiError::internal(format!("could not write {}: {e}", upload.display()))
                    })?;
                    while let Some(chunk) = field
                        .chunk()
                        .await
                        .map_err(|e| ApiError::invalid(e.to_string()))?
                    {
                        received |= !chunk.is_empty();
                        out.write_all(&chunk).await.map_err(|e| {
                            ApiError::internal(format!("could not write the upload: {e}"))
                        })?;
                    }
                    out.flush().await.map_err(|e| {
                        ApiError::internal(format!("could not write the upload: {e}"))
                    })?;
                }
                Some("name") => {
                    name = Some(
                        field
                            .text()
                            .await
                            .map_err(|e| ApiError::invalid(e.to_string()))?,
                    );
                }
                _ => {}
            }
        }
        if !received {
            return Err(ApiError::invalid("no file was sent"));
        }
        Ok(())
    }
    .await;
    let imported = match outcome {
        Ok(()) => backups::import_lbk(&s, upload.clone(), name, &p.actor()).await,
        Err(e) => Err(e),
    };
    let _ = tokio::fs::remove_file(&upload).await;
    let (id, manifest) = imported?;
    let books = s.companies.get(id)?;
    let name = tokio::task::spawn_blocking(move || {
        books.read(|c| lb_store::company::info(c).map(|i| i.name))
    })
    .await??;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": id, "name": name, "role": p.role, "from": manifest })),
    ))
}
