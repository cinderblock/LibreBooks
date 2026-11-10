//! LibreHours' records into the books, one at a time.
//!
//! Each record is its own write: one refused record never holds up the rest
//! of a batch. What the books check before saving anything (decision 8 in the
//! plan): the person, job, service item and wage item are ones these books
//! published, the hours are sane, and the day doesn't go past 24 hours. The
//! store then checks the closing date, and the actor here can never pass it.

use lb_core::{
    BillableStatus, EntityKind, Item, ItemType, LineKind, PayrollItem, PayrollItemKind, Txn,
    TxnLine, TxnType,
};
use lb_store::{Actor, Books, Result, StoreError, Writer, entities, items, lists, txns};
use rust_decimal::Decimal;
use serde_json::{Map, Value};

use crate::link::{self, Link};
use crate::proto::{HoursRecord, Outcome, RecordState, Refusal};

/// Longest note QuickBooks keeps, and so the longest the books take.
pub const MAX_NOTES: usize = 4095;
/// Largest `detail`, as JSON.
pub const MAX_DETAIL_BYTES: usize = 16 * 1024;

/// Who is sending, and as whom the books record it.
#[derive(Clone, Debug)]
pub struct Sender {
    /// The LibreHours instance this company is paired with.
    pub hours_instance: String,
    /// For the audit trail: "LibreHours (time.example.com)".
    pub name: String,
}

impl Sender {
    /// The store actor for this sender: no user, never past the closing
    /// date, named in the audit trail.
    pub fn actor(&self) -> Actor {
        Actor {
            user_id: None,
            may_override_closing_date: false,
            via: Some(self.name.clone()),
        }
    }
}

/// Apply a batch, answering each record.
pub fn apply_records(books: &Books, sender: &Sender, records: &[HoursRecord]) -> Vec<Outcome> {
    let actor = sender.actor();
    records
        .iter()
        .map(|r| match books.write(&actor, |w| apply_one(w, sender, r)) {
            Ok(outcome) => outcome,
            Err(StoreError::ClosedPeriod { closing_date }) => Outcome::refused(
                r.entry_id,
                Refusal::ClosedPeriod,
                format!("the books are closed through {closing_date}"),
            ),
            Err(StoreError::Invalid(message)) => {
                Outcome::refused(r.entry_id, Refusal::Invalid, message)
            }
            Err(e) => {
                tracing::warn!(entry = %r.entry_id, error = %e, "couldn't apply LibreHours record");
                Outcome::refused(
                    r.entry_id,
                    Refusal::Busy,
                    "the books couldn't save this just now",
                )
            }
        })
        .collect()
}

fn applied(link: &Link) -> Outcome {
    Outcome::Applied {
        entry_id: link.entry_id,
        txn_id: link.txn_id,
        hours_rev: link.hours_rev,
        books_rev: link.books_rev,
    }
}

fn apply_one(w: &mut Writer<'_>, sender: &Sender, r: &HoursRecord) -> Result<Outcome> {
    let refuse = |code, msg: &str| Ok(Outcome::refused(r.entry_id, code, msg));
    let mut link = match link::get(&w.tx, r.entry_id)? {
        Some(l) if l.hours_instance != sender.hours_instance => {
            return refuse(
                Refusal::WrongInstance,
                "another LibreHours already sent this entry",
            );
        }
        Some(l) => l,
        None => match adopt(w, r, sender)? {
            Adopted::Link(l) => *l,
            Adopted::Refused(o) => return Ok(o),
        },
    };
    let current = link::observe(&w.tx, &mut link)?;

    if r.hours_rev <= link.hours_rev {
        // A repeat. If it's the change already waiting on a conflict, say so
        // again; otherwise it's simply done.
        if link.held.as_ref().is_some_and(|h| h == r) {
            return conflict(&link, current.as_ref(), r);
        }
        link::put(w, &link)?;
        return Ok(Outcome::Unchanged {
            entry_id: link.entry_id,
            txn_id: link.txn_id,
            hours_rev: link.hours_rev,
            books_rev: link.books_rev,
        });
    }
    if r.books_rev != link.books_rev {
        // Made on top of a books version that has since changed.
        link.held = Some(r.clone());
        link::put(w, &link)?;
        return conflict(&link, current.as_ref(), r);
    }
    if let Some(txn) = &current
        && link::is_billed(txn)
    {
        link::put(w, &link)?;
        return refuse(
            Refusal::Billed,
            "it's on an invoice; take it off the invoice in the books first",
        );
    }

    match r.state {
        RecordState::Deleted => {
            if let Some(txn) = current {
                txns::delete(w, txn.id, txn.edit_seq)?;
            }
            link.txn_id = None;
            link.seen_edit_seq = None;
            link.deleted = true;
        }
        RecordState::Live => {
            if let Some(o) = check(w, r, current.as_ref())? {
                return Ok(o);
            }
            let txn = build(r, sender, current);
            let saved = txns::save(w, txn)?;
            link.txn_id = Some(saved.txn.id);
            link.seen_edit_seq = Some(saved.txn.edit_seq);
            link.deleted = false;
        }
    }
    link.hours_rev = r.hours_rev;
    link.held = None;
    // Whatever Books had changed, this change was made on top of it.
    link.acked_books_rev = link.acked_books_rev.max(link.books_rev);
    link::put(w, &link)?;
    Ok(applied(&link))
}

fn conflict(link: &Link, current: Option<&Txn>, r: &HoursRecord) -> Result<Outcome> {
    Ok(Outcome::Conflict {
        entry_id: link.entry_id,
        hours_rev: r.hours_rev,
        books_rev: r.books_rev,
        theirs: Box::new(link::record_of(link, current)?),
    })
}

enum Adopted {
    Link(Box<Link>),
    Refused(Outcome),
}

/// A new entry: a fresh link, or (with `adopt`) a link to the transaction
/// imported from QuickBooks Desktop for it, so it isn't booked twice.
fn adopt(w: &mut Writer<'_>, r: &HoursRecord, sender: &Sender) -> Result<Adopted> {
    let mut link = Link::new(r.entry_id, &sender.hours_instance);
    let Some(adopt) = r.adopt.as_deref() else {
        return Ok(Adopted::Link(Box::new(link)));
    };
    let Some(qbd_id) = adopt.strip_prefix("qbd:") else {
        return Ok(Adopted::Refused(Outcome::refused(
            r.entry_id,
            Refusal::Invalid,
            format!("can't adopt {adopt:?}: only qbd:<TxnID> is understood"),
        )));
    };
    let found: Option<String> =
        w.tx.query_row(
            "SELECT local_id FROM external_ref
             WHERE source LIKE 'qbd:%' AND local_kind = 'txn' AND external_id = ?1
             LIMIT 1",
            [qbd_id],
            |row| row.get(0),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            e => Err(e),
        })?;
    let Some(txn_id) = found else {
        // Not imported (yet, or ever): an ordinary new entry.
        return Ok(Adopted::Link(Box::new(link)));
    };
    let txn_id = lb_store::codec::parse_id(&txn_id)?;
    if let Some(other) = link::for_txn(&w.tx, txn_id)? {
        return Ok(Adopted::Refused(Outcome::refused(
            r.entry_id,
            Refusal::Invalid,
            format!(
                "that QuickBooks record is already linked to LibreHours entry {}",
                other.entry_id
            ),
        )));
    }
    let Some(txn) = txns::find(&w.tx, txn_id)? else {
        return Ok(Adopted::Link(Box::new(link)));
    };
    if txn.txn_type != TxnType::TimeTracking {
        return Ok(Adopted::Refused(Outcome::refused(
            r.entry_id,
            Refusal::Invalid,
            "that QuickBooks record isn't time",
        )));
    }
    link.txn_id = Some(txn.id);
    link.seen_edit_seq = Some(txn.edit_seq);
    Ok(Adopted::Link(Box::new(link)))
}

/// Everything about a live record the books check before saving. `None`
/// when it's fine.
fn check(w: &Writer<'_>, r: &HoursRecord, current: Option<&Txn>) -> Result<Option<Outcome>> {
    let refuse = |code, msg: String| Ok(Some(Outcome::refused(r.entry_id, code, msg)));
    let (Some(date), Some(person), Some(hours)) = (r.date, r.person, r.hours) else {
        return refuse(
            Refusal::Invalid,
            "a live record needs a date, a person and hours".to_owned(),
        );
    };
    if hours <= Decimal::ZERO || hours > Decimal::from(24) {
        return refuse(
            Refusal::Invalid,
            format!("{hours} hours isn't between 0 and 24"),
        );
    }
    if hours.scale() > 6 {
        return refuse(
            Refusal::Invalid,
            "hours are kept to six decimal places".to_owned(),
        );
    }
    if r.notes.chars().count() > MAX_NOTES {
        return refuse(
            Refusal::Invalid,
            format!("notes are limited to {MAX_NOTES} characters"),
        );
    }
    if let Some(d) = &r.detail {
        if !d.is_object() {
            return refuse(Refusal::Invalid, "detail must be an object".to_owned());
        }
        if serde_json::to_vec(d)?.len() > MAX_DETAIL_BYTES {
            return refuse(
                Refusal::Invalid,
                format!("detail is limited to {MAX_DETAIL_BYTES} bytes"),
            );
        }
    }

    let who = match entities::find(&w.tx, person)? {
        Some(e) if e.kind != EntityKind::Customer => e,
        _ => {
            return refuse(
                Refusal::UnknownPerson,
                format!("{person} isn't an employee, vendor or other name here"),
            );
        }
    };
    if let Some(job) = r.job
        && !matches!(entities::find(&w.tx, job)?, Some(e) if e.kind == EntityKind::Customer)
    {
        return refuse(
            Refusal::UnknownJob,
            format!("{job} isn't a customer or job here"),
        );
    }
    if let Some(item) = r.service_item
        && !matches!(
            items::find(&w.tx, item)?,
            Some(Item {
                item_type: ItemType::Service,
                ..
            })
        )
    {
        return refuse(
            Refusal::UnknownItem,
            format!("{item} isn't a service item here"),
        );
    }
    if let Some(wage) = r.wage_item {
        if who.kind != EntityKind::Employee {
            return refuse(
                Refusal::UnknownWageItem,
                format!(
                    "{} isn't an employee, so their time takes no wage item",
                    who.name
                ),
            );
        }
        if !matches!(
            lists::find::<PayrollItem>(&w.tx, &wage.to_string())?,
            Some(p) if p.kind == PayrollItemKind::Wage
        ) {
            return refuse(
                Refusal::UnknownWageItem,
                format!("{wage} isn't a wage payroll item here"),
            );
        }
    }
    let others = link::hours_that_day(&w.tx, person, date, current.map(|t| t.id))?;
    if others + hours > Decimal::from(24) {
        return refuse(
            Refusal::TooManyHours,
            format!(
                "{} already has {others} hours on {date}; {hours} more is past 24",
                who.name
            ),
        );
    }
    Ok(None)
}

/// The time transaction for a record: the existing one changed, or a new one.
/// Fields the record doesn't speak for (class, the line's id) are kept.
fn build(r: &HoursRecord, sender: &Sender, current: Option<Txn>) -> Txn {
    let date = r.date.unwrap_or_default();
    let mut txn = current.unwrap_or_else(|| Txn::new(TxnType::TimeTracking, date));
    let mut line = txn
        .lines
        .iter()
        .find(|l| matches!(l.kind, LineKind::Item | LineKind::Text))
        .cloned()
        .unwrap_or_else(|| TxnLine::new(LineKind::Text));
    txn.date = date;
    txn.entity_id = r.person;
    line.kind = if r.service_item.is_some() {
        LineKind::Item
    } else {
        LineKind::Text
    };
    line.item_id = r.service_item;
    line.entity_id = r.job;
    line.quantity = r.hours;
    line.payroll_item_id = r.wage_item;
    line.description = (!r.notes.is_empty()).then(|| r.notes.clone());
    line.billable = if r.billable {
        BillableStatus::Billable
    } else {
        BillableStatus::NotBillable
    };
    line.extra = with_key(line.extra.take(), "librehours", r.detail.clone());
    txn.lines = vec![line];
    txn.extra = with_key(
        txn.extra.take(),
        "librehours",
        Some(serde_json::json!({
            "entry_id": r.entry_id,
            "hours_instance": sender.hours_instance,
        })),
    );
    txn
}

/// `extra` with `key` set (or removed, for `None`), keeping the rest.
fn with_key(extra: Option<Value>, key: &str, value: Option<Value>) -> Option<Value> {
    let mut map = match extra {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    };
    match value {
        Some(v) => {
            map.insert(key.to_owned(), v);
        }
        None => {
            map.remove(key);
        }
    }
    (!map.is_empty()).then_some(Value::Object(map))
}
