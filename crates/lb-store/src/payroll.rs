//! Payroll records: the `payroll_line` table beside paychecks and liability
//! checks, and the questions payroll asks of it (`plans/payroll.md`).
//!
//! - what each liability item is owed over a period (Pay Payroll Liabilities and
//!   the Payroll Liability Balances report);
//! - each employee's last paycheck (QBD fills the next one in from it);
//! - year-to-date amounts per item (the paycheck's YTD column);
//! - a whole pay run saved in one write.
//!
//! `payroll_line.amount` is in the payroll item's own sense: wages paid, a
//! deduction or tax withheld, a company tax owed, a liability paid.

use std::collections::BTreeMap;

use jiff::civil::Date;
use lb_core::{
    AccountId, EntityId, LineId, LineKind, Money, PayrollItem, PayrollItemId, Txn, TxnId, TxnType,
};
use rusqlite::{Connection, params};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::codec::{self, SqlDate};
use crate::txns::SaveOutcome;
use crate::{Result, StoreError, Writer, lists};

/// Replace a transaction's `payroll_line` rows: one per payroll line of a
/// non-void paycheck or liability check, none otherwise.
pub(crate) fn write_lines(c: &Connection, txn: &Txn) -> Result<()> {
    let id = txn.id.to_string();
    c.execute("DELETE FROM payroll_line WHERE txn_id = ?1", [&id])?;
    if txn.is_void || !matches!(txn.txn_type, TxnType::Paycheck | TxnType::LiabilityCheck) {
        return Ok(());
    }
    for (seq, line) in txn.lines.iter().enumerate() {
        let (LineKind::Payroll, Some(item)) = (line.kind, line.payroll_item_id) else {
            continue;
        };
        c.execute(
            "INSERT INTO payroll_line (txn_id, line_id, seq, txn_type, date, period_start, period_end,
                                       entity_id, payroll_item_id, quantity, rate, amount)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                id,
                line.id.to_string(),
                seq as i64,
                txn.txn_type.as_str(),
                SqlDate(txn.date),
                codec::opt_date(txn.period_start),
                codec::opt_date(txn.period_end),
                txn.entity_id.map(|e| e.to_string()),
                item.to_string(),
                line.quantity.map(|q| q.to_string()),
                line.rate.map(|r| r.to_string()),
                line.amount.minor(),
            ],
        )?;
    }
    Ok(())
}

/// One payroll line as reports read it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PayrollLine {
    pub txn_id: TxnId,
    pub line_id: LineId,
    pub txn_type: TxnType,
    pub date: Date,
    pub number: Option<String>,
    /// The employee on a paycheck, the agency on a liability check.
    pub entity_id: Option<EntityId>,
    pub payroll_item_id: PayrollItemId,
    #[ts(type = "string | null")]
    pub quantity: Option<Decimal>,
    #[ts(type = "string | null")]
    pub rate: Option<Decimal>,
    pub amount: Money,
    pub period_start: Option<Date>,
    pub period_end: Option<Date>,
}

/// Payroll lines dated in a range (either end open), of the given types (all
/// when empty), oldest first.
pub fn lines(
    c: &Connection,
    from: Option<Date>,
    to: Option<Date>,
    types: &[TxnType],
) -> Result<Vec<PayrollLine>> {
    let types: Vec<&str> = if types.is_empty() {
        vec!["Paycheck", "LiabilityCheck"]
    } else {
        types.iter().map(|t| t.as_str()).collect()
    };
    let mut stmt = c.prepare(
        "SELECT p.txn_id, p.line_id, p.txn_type, p.date, t.number, p.entity_id, p.payroll_item_id,
                p.quantity, p.rate, p.amount, p.period_start, p.period_end
         FROM payroll_line p JOIN txn t ON t.id = p.txn_id
         WHERE (?1 IS NULL OR p.date >= ?1) AND (?2 IS NULL OR p.date <= ?2)
           AND p.txn_type IN (SELECT value FROM json_each(?3))
         ORDER BY p.date, t.number, p.txn_id, p.seq",
    )?;
    let rows = stmt.query_map(
        params![
            codec::opt_date(from),
            codec::opt_date(to),
            serde_json::to_string(&types)?
        ],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, i64>(9)?,
                r.get::<_, Option<String>>(10)?,
                r.get::<_, Option<String>>(11)?,
            ))
        },
    )?;
    let mut out = Vec::new();
    for row in rows {
        let (txn, line, ty, date, number, entity, item, qty, rate, amount, ps, pe) = row?;
        out.push(PayrollLine {
            txn_id: codec::parse_id(&txn)?,
            line_id: codec::parse_id(&line)?,
            txn_type: TxnType::parse(&ty)
                .ok_or_else(|| StoreError::Corrupt(format!("transaction type {ty}")))?,
            date: parse_date(&date)?,
            number,
            entity_id: entity.as_deref().map(codec::parse_id).transpose()?,
            payroll_item_id: codec::parse_id(&item)?,
            quantity: qty.as_deref().map(parse_decimal).transpose()?,
            rate: rate.as_deref().map(parse_decimal).transpose()?,
            amount: Money(amount),
            period_start: ps.as_deref().map(parse_date).transpose()?,
            period_end: pe.as_deref().map(parse_date).transpose()?,
        });
    }
    Ok(out)
}

fn parse_date(s: &str) -> Result<Date> {
    s.parse()
        .map_err(|_| StoreError::Corrupt(format!("date {s}")))
}

fn parse_decimal(s: &str) -> Result<Decimal> {
    s.parse()
        .map_err(|_| StoreError::Corrupt(format!("number {s}")))
}

/// What one liability payroll item is owed over a period.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LiabilityBalance {
    pub payroll_item_id: PayrollItemId,
    /// Who it is paid to (the item's agency), if the item names one.
    pub agency_id: Option<EntityId>,
    /// Where it sits until paid (`None`: the Payroll Liabilities role account).
    pub liability_account_id: Option<AccountId>,
    /// Withheld or owed by paychecks dated in the period.
    pub accrued: Money,
    /// Paid by liability checks for the period (their period's end, else their
    /// date, in it).
    pub paid: Money,
    /// `accrued - paid`: what is still owed for the period.
    pub balance: Money,
}

/// Every liability item with something accrued or paid in the period, by name.
/// Either end of the range may be open.
pub fn liabilities(
    c: &Connection,
    from: Option<Date>,
    to: Option<Date>,
) -> Result<Vec<LiabilityBalance>> {
    let mut stmt = c.prepare(
        "SELECT payroll_item_id,
           SUM(CASE WHEN txn_type = 'Paycheck'
                     AND (?1 IS NULL OR date >= ?1) AND (?2 IS NULL OR date <= ?2)
                    THEN amount ELSE 0 END),
           SUM(CASE WHEN txn_type = 'LiabilityCheck'
                     AND (?1 IS NULL OR COALESCE(period_end, date) >= ?1)
                     AND (?2 IS NULL OR COALESCE(period_end, date) <= ?2)
                    THEN amount ELSE 0 END)
         FROM payroll_line GROUP BY payroll_item_id",
    )?;
    let rows = stmt.query_map(params![codec::opt_date(from), codec::opt_date(to)], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, accrued, paid) = row?;
        let Some(item) = lists::find::<PayrollItem>(c, &id)? else {
            continue;
        };
        if !item.is_liability() || (accrued == 0 && paid == 0) {
            continue;
        }
        out.push((
            item.name.to_lowercase(),
            LiabilityBalance {
                payroll_item_id: item.id,
                agency_id: item.agency_id,
                liability_account_id: item.liability_account_id,
                accrued: Money(accrued),
                paid: Money(paid),
                balance: Money(accrued - paid),
            },
        ));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out.into_iter().map(|(_, b)| b).collect())
}

/// Each employee's most recent non-void paycheck (by date, then when it was
/// entered), the default for their next one.
pub fn last_paychecks(c: &Connection) -> Result<Vec<Txn>> {
    let mut stmt = c.prepare(
        "SELECT t.doc FROM txn t
         WHERE t.txn_type = 'Paycheck' AND t.is_void = 0 AND t.entity_id IS NOT NULL
           AND t.id = (SELECT t2.id FROM txn t2
                       WHERE t2.txn_type = 'Paycheck' AND t2.is_void = 0 AND t2.entity_id = t.entity_id
                       ORDER BY t2.date DESC, t2.created_at DESC, t2.id DESC LIMIT 1)
         ORDER BY t.entity_id",
    )?;
    let rows = stmt.query_map([], |r| codec::doc::<Txn>(r, 0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// One payroll item's year-to-date total on an employee's paychecks.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct YtdAmount {
    pub payroll_item_id: PayrollItemId,
    pub amount: Money,
}

/// Year-to-date amounts per payroll item on an employee's paychecks: the
/// calendar year of `as_of`, through `as_of`, leaving out `excluding` (the
/// paycheck being edited).
pub fn year_to_date(
    c: &Connection,
    employee: EntityId,
    as_of: Date,
    excluding: Option<TxnId>,
) -> Result<BTreeMap<PayrollItemId, Money>> {
    let start = Date::new(as_of.year(), 1, 1).map_err(|e| StoreError::Invalid(e.to_string()))?;
    let mut stmt = c.prepare(
        "SELECT payroll_item_id, SUM(amount) FROM payroll_line
         WHERE txn_type = 'Paycheck' AND entity_id = ?1 AND date >= ?2 AND date <= ?3
           AND (?4 IS NULL OR txn_id <> ?4)
         GROUP BY payroll_item_id",
    )?;
    let rows = stmt.query_map(
        params![
            employee.to_string(),
            SqlDate(start),
            SqlDate(as_of),
            excluding.map(|t| t.to_string())
        ],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
    )?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (id, amount) = row?;
        out.insert(codec::parse_id(&id)?, Money(amount));
    }
    Ok(out)
}

/// Save a pay run: every paycheck in one write, so the run is saved whole or
/// not at all. Each must be a paycheck.
pub fn save_pay_run(w: &mut Writer<'_>, paychecks: Vec<Txn>) -> Result<Vec<SaveOutcome>> {
    if paychecks.is_empty() {
        return Err(StoreError::Invalid("the pay run has no paychecks".into()));
    }
    let mut out = Vec::with_capacity(paychecks.len());
    for (i, t) in paychecks.into_iter().enumerate() {
        if t.txn_type != TxnType::Paycheck {
            return Err(StoreError::Invalid(format!(
                "item {} of the pay run isn't a paycheck",
                i + 1
            )));
        }
        out.push(crate::txns::save(w, t).map_err(|e| match e {
            StoreError::Posting(p) => StoreError::Invalid(format!("paycheck {}: {p}", i + 1)),
            other => other,
        })?);
    }
    Ok(out)
}
