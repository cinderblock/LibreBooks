//! `hours_link`: which transaction a LibreHours entry became, and where each
//! side's change count stands.
//!
//! Books' own edits are noticed, not reported: [`observe`] compares the
//! transaction's `edit_seq` with the one the link last saw. Anything else
//! that saved it (a bookkeeper in a form, an import, a merge) bumped
//! `edit_seq`, so it shows up as a Books change, with no hook in the store's
//! save path.

use jiff::civil::Date;
use lb_core::{BillableStatus, LineKind, Txn, TxnId, TxnType};
use lb_store::{Result, StoreError, Writer, codec, txns};
use rusqlite::{Connection, OptionalExtension as _, params};
use uuid::Uuid;

use crate::proto::{HoursRecord, RecordState};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Link {
    pub entry_id: Uuid,
    pub hours_instance: String,
    pub txn_id: Option<TxnId>,
    pub hours_rev: u64,
    pub books_rev: u64,
    pub acked_books_rev: u64,
    pub seen_edit_seq: Option<i64>,
    pub deleted: bool,
    pub held: Option<HoursRecord>,
}

impl Link {
    pub fn new(entry_id: Uuid, hours_instance: &str) -> Link {
        Link {
            entry_id,
            hours_instance: hours_instance.to_owned(),
            txn_id: None,
            hours_rev: 0,
            books_rev: 0,
            acked_books_rev: 0,
            seen_edit_seq: None,
            deleted: false,
            held: None,
        }
    }
}

const COLUMNS: &str = "entry_id, hours_instance, txn_id, hours_rev, books_rev, acked_books_rev,
                       seen_edit_seq, deleted, held";

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<(Link, Option<String>, String, Option<String>)> {
    Ok((
        Link {
            entry_id: Uuid::nil(),
            hours_instance: r.get(1)?,
            txn_id: None,
            hours_rev: r.get::<_, i64>(3)?.max(0) as u64,
            books_rev: r.get::<_, i64>(4)?.max(0) as u64,
            acked_books_rev: r.get::<_, i64>(5)?.max(0) as u64,
            seen_edit_seq: r.get(6)?,
            deleted: r.get(7)?,
            held: None,
        },
        r.get(2)?,
        r.get(0)?,
        r.get(8)?,
    ))
}

fn finish(raw: (Link, Option<String>, String, Option<String>)) -> Result<Link> {
    let (mut link, txn, entry, held) = raw;
    link.entry_id = codec::parse_id(&entry)?;
    link.txn_id = txn.map(|t| codec::parse_id(&t)).transpose()?;
    link.held = held.map(|h| serde_json::from_str(&h)).transpose()?;
    Ok(link)
}

pub(crate) fn get(c: &Connection, entry_id: Uuid) -> Result<Option<Link>> {
    c.query_row(
        &format!("SELECT {COLUMNS} FROM hours_link WHERE entry_id = ?1"),
        [entry_id.to_string()],
        row,
    )
    .optional()?
    .map(finish)
    .transpose()
}

pub(crate) fn for_txn(c: &Connection, txn_id: TxnId) -> Result<Option<Link>> {
    c.query_row(
        &format!("SELECT {COLUMNS} FROM hours_link WHERE txn_id = ?1"),
        [txn_id.to_string()],
        row,
    )
    .optional()?
    .map(finish)
    .transpose()
}

/// Links of `hours_instance` that might have a Books change LibreHours hasn't
/// answered: the transaction was saved since the link last looked, it was
/// deleted, or a change was noticed and not yet answered.
pub(crate) fn maybe_pending(c: &Connection, hours_instance: &str) -> Result<Vec<Link>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {} FROM hours_link l LEFT JOIN txn t ON t.id = l.txn_id
         WHERE l.hours_instance = ?1 AND NOT l.deleted
           AND (l.books_rev > l.acked_books_rev
                OR (l.txn_id IS NULL AND l.seen_edit_seq IS NOT NULL)
                OR (t.id IS NOT NULL AND t.edit_seq IS NOT l.seen_edit_seq))
         ORDER BY l.updated_at, l.entry_id",
        COLUMNS
            .split(',')
            .map(|c| format!("l.{}", c.trim()))
            .collect::<Vec<_>>()
            .join(", ")
    ))?;
    let rows = stmt.query_map([hours_instance], row)?;
    rows.map(|r| finish(r?)).collect()
}

pub(crate) fn put(w: &mut Writer<'_>, link: &Link) -> Result<()> {
    let held = link.held.as_ref().map(serde_json::to_string).transpose()?;
    w.tx.execute(
        "INSERT INTO hours_link (entry_id, hours_instance, txn_id, hours_rev, books_rev,
                                 acked_books_rev, seen_edit_seq, deleted, held, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(entry_id) DO UPDATE SET txn_id = excluded.txn_id,
           hours_rev = excluded.hours_rev, books_rev = excluded.books_rev,
           acked_books_rev = excluded.acked_books_rev, seen_edit_seq = excluded.seen_edit_seq,
           deleted = excluded.deleted, held = excluded.held, updated_at = excluded.updated_at",
        params![
            link.entry_id.to_string(),
            link.hours_instance,
            link.txn_id.map(|t| t.to_string()),
            i64::try_from(link.hours_rev).unwrap_or(i64::MAX),
            i64::try_from(link.books_rev).unwrap_or(i64::MAX),
            i64::try_from(link.acked_books_rev).unwrap_or(i64::MAX),
            link.seen_edit_seq,
            link.deleted,
            held,
            lb_store::now(),
        ],
    )?;
    Ok(())
}

/// Notice a Books change since the link last looked, counting it once.
/// Returns the transaction as it stands (`None` once deleted).
pub(crate) fn observe(c: &Connection, link: &mut Link) -> Result<Option<Txn>> {
    let txn = match link.txn_id {
        Some(id) => txns::find(c, id)?,
        None => None,
    };
    if link.deleted {
        return Ok(txn);
    }
    let now_seq = txn.as_ref().map(|t| t.edit_seq);
    if now_seq != link.seen_edit_seq && (now_seq.is_some() || link.seen_edit_seq.is_some()) {
        link.books_rev += 1;
        link.seen_edit_seq = now_seq;
        if txn.is_none() {
            link.txn_id = None;
        }
    }
    Ok(txn)
}

/// The transaction made from a LibreHours entry must still be one: a
/// TimeTracking with its single line.
pub(crate) fn time_line(txn: &Txn) -> Result<&lb_core::TxnLine> {
    if txn.txn_type != TxnType::TimeTracking {
        return Err(StoreError::Corrupt(format!(
            "transaction {} linked to LibreHours isn't time",
            txn.id
        )));
    }
    txn.lines
        .iter()
        .find(|l| matches!(l.kind, LineKind::Item | LineKind::Text))
        .ok_or_else(|| StoreError::Corrupt(format!("time transaction {} has no line", txn.id)))
}

pub(crate) fn is_billed(txn: &Txn) -> bool {
    txn.lines
        .iter()
        .any(|l| l.billable == BillableStatus::HasBeenBilled)
}

/// The books' version of an entry, to send to LibreHours.
pub(crate) fn record_of(link: &Link, txn: Option<&Txn>) -> Result<HoursRecord> {
    let mut r = HoursRecord {
        entry_id: link.entry_id,
        hours_rev: link.hours_rev,
        books_rev: link.books_rev,
        state: RecordState::Deleted,
        date: None,
        person: None,
        job: None,
        service_item: None,
        wage_item: None,
        hours: None,
        billable: false,
        billed: false,
        notes: String::new(),
        detail: None,
        adopt: None,
    };
    let Some(txn) = txn else {
        return Ok(r);
    };
    if txn.is_void {
        return Ok(r);
    }
    let line = time_line(txn)?;
    r.state = RecordState::Live;
    r.date = Some(txn.date);
    r.person = txn.entity_id;
    r.job = line.entity_id;
    r.service_item = line.item_id;
    r.wage_item = line.payroll_item_id;
    r.hours = line.quantity;
    r.billable = line.billable != BillableStatus::NotBillable;
    r.billed = is_billed(txn);
    r.notes = line.description.clone().unwrap_or_default();
    Ok(r)
}

/// Who last changed a transaction, and when, from the audit trail, as the
/// `detail` of a record going back to LibreHours ("Changed in LibreBooks by
/// …"): `changed_at`, and `changed_by_user` (a user id, which the server
/// turns into a name) or `changed_by` (the audit note, for a change no person
/// made). Never in the notes.
pub(crate) fn who_changed(c: &Connection, txn: TxnId) -> Result<Option<serde_json::Value>> {
    let history = lb_store::audit::history(c, "txn", &txn.to_string())?;
    Ok(history.last().map(|e| {
        let mut d = serde_json::json!({ "changed_at": e.at });
        if let Some(user) = &e.user_id {
            d["changed_by_user"] = user.clone().into();
        } else if let Some(note) = &e.note {
            d["changed_by"] = note.clone().into();
        }
        d
    }))
}

/// Hours already booked for `person` on `date` in time transactions other
/// than `except`.
pub(crate) fn hours_that_day(
    c: &Connection,
    person: lb_core::EntityId,
    date: Date,
    except: Option<TxnId>,
) -> Result<rust_decimal::Decimal> {
    let mut stmt = c.prepare(
        "SELECT doc FROM txn
         WHERE txn_type = 'TimeTracking' AND entity_id = ?1 AND date = ?2 AND NOT is_void
           AND (?3 IS NULL OR id <> ?3)",
    )?;
    let rows = stmt.query_map(
        params![
            person.to_string(),
            codec::SqlDate(date),
            except.map(|t| t.to_string())
        ],
        |r| codec::doc::<Txn>(r, 0),
    )?;
    let mut total = rust_decimal::Decimal::ZERO;
    for txn in rows {
        for line in txn?.lines {
            total += line.quantity.unwrap_or_default();
        }
    }
    Ok(total)
}
