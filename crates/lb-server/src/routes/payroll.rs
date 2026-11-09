//! Payroll (`plans/payroll.md`): what Pay Employees and Pay Payroll
//! Liabilities need beyond the generic transaction routes. Payroll items
//! themselves are a list (`/payroll-items`, in routes/lists.rs).

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use lb_core::{CompanyId, EntityId, Txn, TxnId};
use lb_store::payroll::{self, LiabilityBalance, YtdAmount};
use lb_store::txns::SaveOutcome;
use serde::Deserialize;

use super::blocking;
use crate::auth::{Principal, Role};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

/// `GET /payroll/last-paychecks`: each employee's most recent paycheck, which
/// a new paycheck (and a pay run) starts from, as QBD does.
async fn last_paychecks(
    State(s): State<AppState>,
    p: Principal,
    Path(company): Path<CompanyId>,
) -> ApiResult<Json<Vec<Txn>>> {
    let books = s.books_for(&p, company, Role::Viewer)?;
    Ok(Json(
        blocking(move || books.read(payroll::last_paychecks)).await?,
    ))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RangeQuery {
    from: Option<jiff::civil::Date>,
    to: Option<jiff::civil::Date>,
}

/// `GET /payroll/liabilities?from=&to=`: what each liability item accrued,
/// was paid and still owes for the period (Pay Payroll Liabilities).
async fn liabilities(
    State(s): State<AppState>,
    p: Principal,
    Path(company): Path<CompanyId>,
    Query(q): Query<RangeQuery>,
) -> ApiResult<Json<Vec<LiabilityBalance>>> {
    if let (Some(f), Some(t)) = (q.from, q.to)
        && f > t
    {
        return Err(ApiError::invalid("the period ends before it starts"));
    }
    let books = s.books_for(&p, company, Role::Viewer)?;
    Ok(Json(
        blocking(move || books.read(|c| payroll::liabilities(c, q.from, q.to))).await?,
    ))
}

#[derive(Debug, Deserialize)]
struct YtdQuery {
    employee_id: EntityId,
    as_of: jiff::civil::Date,
    /// The paycheck being edited, left out of its own year-to-date.
    exclude: Option<TxnId>,
}

/// `GET /payroll/ytd?employee_id=&as_of=&exclude=`: the employee's
/// year-to-date amount per payroll item (the paycheck's YTD column).
async fn year_to_date(
    State(s): State<AppState>,
    p: Principal,
    Path(company): Path<CompanyId>,
    Query(q): Query<YtdQuery>,
) -> ApiResult<Json<Vec<YtdAmount>>> {
    let books = s.books_for(&p, company, Role::Viewer)?;
    let map = blocking(move || {
        books.read(|c| payroll::year_to_date(c, q.employee_id, q.as_of, q.exclude))
    })
    .await?;
    Ok(Json(
        map.into_iter()
            .map(|(payroll_item_id, amount)| YtdAmount {
                payroll_item_id,
                amount,
            })
            .collect(),
    ))
}

/// `POST /payroll/pay-run`: `Txn[]` (new paychecks) → 201 `SaveOutcome[]`,
/// all saved in one write or none.
async fn pay_run(
    State(s): State<AppState>,
    p: Principal,
    Path(company): Path<CompanyId>,
    Json(paychecks): Json<Vec<Txn>>,
) -> ApiResult<(StatusCode, Json<Vec<SaveOutcome>>)> {
    if paychecks.iter().any(|t| t.edit_seq != 0) {
        return Err(ApiError::invalid("a pay run saves new paychecks only"));
    }
    if paychecks.len() > 1000 {
        return Err(ApiError::invalid("a pay run holds at most 1000 paychecks"));
    }
    let books = s.books_for(&p, company, Role::Bookkeeper)?;
    let actor = p.actor();
    let out =
        blocking(move || books.write(&actor, |w| payroll::save_pay_run(w, paychecks))).await?;
    Ok((StatusCode::CREATED, Json(out)))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/payroll/last-paychecks", get(last_paychecks))
        .route("/payroll/liabilities", get(liabilities))
        .route("/payroll/ytd", get(year_to_date))
        .route("/payroll/pay-run", post(pay_run))
}
