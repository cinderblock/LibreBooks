//! Paychecks and payroll liability checks out of the general detail Journal
//! report.
//!
//! qbXML has no `PaycheckQueryRq` or `PayrollLiabilityCheckQueryRq`;
//! `TransactionQueryRq` rows carry no lines, and the payroll report queries need
//! an active payroll subscription. The Journal report needs none: asked for one
//! transaction type with the right columns ([`super::request::journal`]), it lists
//! every posting of every such transaction, with the payroll item each one is
//! for. [`group`] turns its rows back into one record per transaction:
//!
//! ```json
//! { "TxnID": "…", "TxnType": "Paycheck", "TxnDate": "2026-03-13", "RefNumber": "5001",
//!   "EditSequence": "journal:…",
//!   "JournalRow": [ { "Account": "Checking", "Name": "Dana Smith", "Credit": "2167.50" },
//!                   { "Account": "Payroll Expenses:Wages", "PayrollItem": "Salary", "Debit": "3000.00" } ] }
//! ```
//!
//! and [`super::txns`] rebuilds the paycheck from those rows. Report rows have no
//! `EditSequence` or `TimeModified`, so the record's edit sequence is a digest of
//! its rows: an unchanged transaction is skipped, and any change to it is
//! imported again.
//!
//! Report rows name things (an account's full name, the employee's name, the
//! payroll item's name), never their `ListID`s; the normaliser resolves names.
//! QuickBooks shows a transaction's own columns (its id, type, date and number)
//! perhaps only on its first row, so they carry down to the rows below until
//! another transaction starts. Only `DataRow`s are read: subtotal and total rows
//! repeat what the data rows say.
//!
//! **Not seen live**: the user's company has no paychecks. The column names and
//! filter values follow Intuit's qbXML schema as remembered (see
//! `plans/qbd-import.md`); the fake QuickBooks mirrors that.

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::entity::QbdEntity;
use crate::qbxml::request::JOURNAL_COLUMNS;

/// The key the rows of a rebuilt transaction are kept under.
pub const ROW_KEY: &str = "JournalRow";

/// The prefix of the edit sequence a rebuilt transaction is given.
pub const EDIT_SEQUENCE_PREFIX: &str = "journal:";

/// A column's meaning from its title, for a QuickBooks that leaves out
/// `ColType`. Titles as QuickBooks' own Journal report shows them.
fn column_for_title(title: &str) -> Option<&'static str> {
    Some(match title.trim() {
        "TxnID" | "Txn ID" | "Transaction ID" => "TxnID",
        "Type" => "TxnType",
        "Date" => "Date",
        "Num" => "RefNumber",
        "Name" => "Name",
        "Memo" => "Memo",
        "Account" => "Account",
        "Payroll Item" => "PayrollItem",
        "Qty" | "Quantity" => "Quantity",
        "Class" => "Class",
        "Debit" => "Debit",
        "Credit" => "Credit",
        _ => return None,
    })
}

/// Which columns hold what: `colID` → one of [`JOURNAL_COLUMNS`].
fn columns(report: &Value) -> HashMap<String, &'static str> {
    let mut out = HashMap::new();
    for c in report
        .get("columns")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(id) = c.get("id").and_then(|v| match v {
            Value::Number(n) => Some(n.to_string()),
            Value::String(s) => Some(s.clone()),
            _ => None,
        }) else {
            continue;
        };
        let by_type = c
            .get("col_type")
            .and_then(Value::as_str)
            .and_then(|t| JOURNAL_COLUMNS.iter().copied().find(|k| *k == t));
        let meaning = by_type.or_else(|| {
            c.get("title")
                .and_then(Value::as_str)
                .and_then(column_for_title)
        });
        if let Some(m) = meaning {
            out.insert(id, m);
        }
    }
    out
}

/// An amount as qbXML's `AMTTYPE` reads it: no thousands separators.
fn amount(s: &str) -> String {
    s.trim().replace(',', "")
}

/// A report date as `yyyy-mm-dd` (qbXML reports give that; a `mm/dd/yyyy`
/// display date is converted too).
fn report_date(s: &str) -> String {
    let s = s.trim();
    let parts: Vec<&str> = s.split('/').collect();
    if let [m, d, y] = parts.as_slice()
        && let (Ok(m), Ok(d), Ok(y)) = (m.parse::<u8>(), d.parse::<u8>(), y.parse::<u16>())
    {
        return format!("{y:04}-{m:02}-{d:02}");
    }
    s.to_owned()
}

/// FNV-1a, 64 bits: a digest that stays the same across Rust releases (std's
/// hasher doesn't promise to), so an unchanged transaction keeps its edit
/// sequence from one version of LibreBooks to the next.
fn digest(text: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{EDIT_SEQUENCE_PREFIX}{h:016x}")
}

/// One transaction being collected.
struct Txn {
    id: String,
    header: Map<String, Value>,
    rows: Vec<Value>,
}

/// Group a Journal report (in the bridge's report shape, as
/// [`super::report::to_bridge_report`] makes it) into one record per
/// transaction, in the report's order. `Err`: the report can't be read that
/// way (no transaction id column).
pub fn group(report: &Value, entity: QbdEntity) -> Result<Vec<Value>, String> {
    let cols = columns(report);
    if !cols.values().any(|c| *c == "TxnID") {
        return Err(
            "the Journal report has no transaction id column, so its rows can't be grouped into transactions"
                .into(),
        );
    }
    let mut txns: Vec<Txn> = Vec::new();
    for row in report
        .get("rows")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if row.get("type").and_then(Value::as_str) != Some("DataRow") {
            continue;
        }
        let Some(values) = row.get("values").and_then(Value::as_object) else {
            continue;
        };
        let mut fields: HashMap<&'static str, String> = HashMap::new();
        for (id, v) in values {
            if let (Some(col), Some(text)) = (cols.get(id), v.as_str())
                && !text.trim().is_empty()
            {
                fields.insert(col, text.to_owned());
            }
        }
        if let Some(id) = fields.get("TxnID")
            && txns.last().is_none_or(|t| t.id != *id)
        {
            txns.push(Txn {
                id: id.clone(),
                header: Map::new(),
                rows: Vec::new(),
            });
        }
        // A row before any transaction id can't be placed.
        let Some(txn) = txns.last_mut() else {
            continue;
        };
        for (col, key) in [
            ("TxnType", "TxnType"),
            ("Date", "TxnDate"),
            ("RefNumber", "RefNumber"),
        ] {
            if let Some(v) = fields.get(col)
                && !txn.header.contains_key(key)
            {
                let v = if col == "Date" {
                    report_date(v)
                } else {
                    v.clone()
                };
                txn.header.insert(key.into(), Value::String(v));
            }
        }
        let mut r = Map::new();
        for col in [
            "Account",
            "Name",
            "Memo",
            "PayrollItem",
            "Quantity",
            "Class",
            "Debit",
            "Credit",
        ] {
            if let Some(v) = fields.get(col) {
                let v = if matches!(col, "Debit" | "Credit" | "Quantity") {
                    amount(v)
                } else {
                    v.clone()
                };
                r.insert(col.into(), Value::String(v));
            }
        }
        if !r.is_empty() {
            txn.rows.push(Value::Object(r));
        }
    }
    // A transaction listed in two places (QuickBooks sorts the Journal by date
    // and number, so it shouldn't happen) is put back together.
    let mut merged: Vec<Txn> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for t in txns {
        if let Some(&i) = at.get(&t.id) {
            let m = &mut merged[i];
            m.rows.extend(t.rows);
            for (k, v) in t.header {
                m.header.entry(k).or_insert(v);
            }
        } else {
            at.insert(t.id.clone(), merged.len());
            merged.push(t);
        }
    }
    Ok(merged
        .into_iter()
        .map(|t| {
            let mut rec = Map::new();
            rec.insert("TxnID".into(), Value::String(t.id));
            rec.insert(
                "TxnType".into(),
                t.header
                    .get("TxnType")
                    .cloned()
                    .unwrap_or_else(|| Value::String(entity.name().to_owned())),
            );
            for (k, v) in t.header {
                if k != "TxnType" {
                    rec.insert(k, v);
                }
            }
            rec.insert(ROW_KEY.into(), Value::Array(t.rows));
            let sequence = digest(&Value::Object(rec.clone()).to_string());
            rec.insert("EditSequence".into(), Value::String(sequence));
            Value::Object(rec)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serde_json::json;

    fn report(rows: Value) -> Value {
        let mut r = json!({
            "title": "Journal",
            "columns": [
                {"id": 1, "type": "IDTYPE", "title": "", "col_type": "TxnID"},
                {"id": 2, "type": "STRTYPE", "title": "Type", "col_type": "TxnType"},
                {"id": 3, "type": "DATETYPE", "title": "Date"},
                {"id": 4, "type": "STRTYPE", "title": "Num"},
                {"id": 5, "type": "STRTYPE", "title": "Name"},
                {"id": 6, "type": "STRTYPE", "title": "Account", "col_type": "Account"},
                {"id": 7, "type": "STRTYPE", "title": "Payroll Item", "col_type": "PayrollItem"},
                {"id": 8, "type": "AMTTYPE", "title": "Debit", "col_type": "Debit"},
                {"id": 9, "type": "AMTTYPE", "title": "Credit", "col_type": "Credit"}
            ],
        });
        r["rows"] = rows;
        r
    }

    #[test]
    fn rows_group_into_transactions_and_header_columns_carry_down() {
        let r = report(json!([
            {"type": "DataRow", "label": "", "values": {"1": "PC-1", "2": "Paycheck", "3": "03/13/2026", "4": "5001",
                "5": "Dana Smith", "6": "Checking", "9": "2,167.50"}},
            {"type": "DataRow", "label": "", "values": {"5": "Dana Smith", "6": "Payroll Expenses:Wages", "7": "Salary", "8": "3,000.00"}},
            {"type": "TotalRow", "label": "", "values": {"8": "3000.00", "9": "3000.00"}},
            {"type": "DataRow", "label": "", "values": {"1": "PC-2", "3": "2026-03-27", "6": "Checking", "9": ""}},
            {"type": "DataRow", "label": "", "values": {"1": "PC-2", "6": "Payroll Expenses:Wages", "7": "Hourly Rate"}}
        ]));
        let g = group(&r, QbdEntity::Paycheck).unwrap();
        assert_eq!(g.len(), 2);
        assert_eq!(g[0]["TxnID"], "PC-1");
        assert_eq!(g[0]["TxnDate"], "2026-03-13");
        assert_eq!(g[0]["RefNumber"], "5001");
        assert_eq!(
            g[0][ROW_KEY],
            json!([
                {"Account": "Checking", "Name": "Dana Smith", "Credit": "2167.50"},
                {"Account": "Payroll Expenses:Wages", "Name": "Dana Smith", "PayrollItem": "Salary", "Debit": "3000.00"}
            ])
        );
        // No type column value on the second: the type asked for.
        assert_eq!(g[1]["TxnType"], "Paycheck");
        assert_eq!(g[1][ROW_KEY].as_array().unwrap().len(), 2);
        let seq = g[0]["EditSequence"].as_str().unwrap();
        assert!(seq.starts_with(EDIT_SEQUENCE_PREFIX));
        // The same rows give the same sequence; a changed amount doesn't.
        assert_eq!(
            group(&r, QbdEntity::Paycheck).unwrap()[0]["EditSequence"],
            seq
        );
        let mut changed = r.clone();
        changed["rows"][1]["values"]["8"] = json!("3001.00");
        assert_ne!(
            group(&changed, QbdEntity::Paycheck).unwrap()[0]["EditSequence"],
            seq
        );
    }

    #[test]
    fn a_report_without_transaction_ids_is_refused() {
        let r = json!({"columns": [{"id": 1, "title": "Account"}], "rows": []});
        assert!(group(&r, QbdEntity::Paycheck).is_err());
        assert_eq!(
            group(&report(json!([])), QbdEntity::Paycheck)
                .unwrap()
                .len(),
            0
        );
    }
}
