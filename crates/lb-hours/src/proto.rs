//! What crosses the wire, in both directions and both transports
//! (`plans/librehours-integration.md`, "Protocol").
//!
//! JSON, snake_case. Ids are the books' own (UUIDs), never names: LibreHours
//! learns them from the lists [`crate::lists`] publishes. Hours are a decimal
//! string, as everywhere in LibreBooks' API.

use jiff::civil::Date;
use lb_core::{EntityId, ItemId, PayrollItemId, TxnId};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

/// The protocol version both sides speak. Bumped only for a change an older
/// peer would misread.
pub const PROTOCOL: u32 = 1;

/// Most records in one message, either way.
pub const MAX_BATCH: usize = 200;

/// Whether the entry still exists.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, rename = "HoursRecordState")]
pub enum RecordState {
    #[default]
    Live,
    /// Deleted on the side that sent it.
    Deleted,
}

/// One LibreHours entry, as either side last had it.
///
/// Each side counts its own changes: `hours_rev` is LibreHours', `books_rev`
/// the books'. A message carries the sender's new count and the *receiver's*
/// count as the sender last saw it, so the receiver can tell whether the
/// change was made on top of its latest version (apply it) or of an older one
/// (both changed it: hold it, overwrite nothing).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HoursRecord {
    /// LibreHours' entry id: the record's identity on both sides.
    #[ts(type = "string")]
    pub entry_id: Uuid,
    #[ts(type = "number")]
    pub hours_rev: u64,
    #[serde(default)]
    #[ts(type = "number")]
    pub books_rev: u64,
    #[serde(default)]
    pub state: RecordState,
    /// The day the work was done (wall clock). Required unless deleted.
    #[serde(default)]
    pub date: Option<Date>,
    /// Whose time: an employee, vendor or other name.
    #[serde(default)]
    pub person: Option<EntityId>,
    /// The customer or customer:job it's for.
    #[serde(default)]
    pub job: Option<EntityId>,
    #[serde(default)]
    pub service_item: Option<ItemId>,
    /// Employees only: the wage payroll item it's paid as.
    #[serde(default)]
    pub wage_item: Option<PayrollItemId>,
    #[serde(default)]
    #[ts(type = "string | null")]
    pub hours: Option<Decimal>,
    #[serde(default)]
    pub billable: bool,
    /// On an invoice in the books (books → LibreHours only): locked on both
    /// sides until someone takes it off the invoice.
    #[serde(default)]
    pub billed: bool,
    /// The note, exactly: it becomes the invoice line's description.
    #[serde(default)]
    pub notes: String,
    /// What else LibreHours knows (its entry's address, start and stop
    /// times, pauses, who approved it). Kept on the transaction, shown there,
    /// never in the notes.
    #[serde(default)]
    #[ts(type = "Record<string, unknown> | null")]
    pub detail: Option<serde_json::Value>,
    /// `qbd:<TxnID>`: this entry was sent to QuickBooks Desktop before the
    /// books moved here; link the transaction imported from it rather than
    /// making a second one.
    #[serde(default)]
    pub adopt: Option<String>,
}

/// Why a record wasn't applied.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, rename = "HoursRefusal")]
pub enum Refusal {
    /// The person isn't an employee, vendor or other name in these books.
    UnknownPerson,
    /// The job isn't a customer or customer:job in these books.
    UnknownJob,
    /// The service item isn't a service item in these books.
    UnknownItem,
    /// The wage item isn't a wage payroll item in these books, or the person
    /// isn't an employee.
    UnknownWageItem,
    /// The date is on or before the books' closing date.
    ClosedPeriod,
    /// It's on an invoice; the books won't change it from here.
    Billed,
    /// More than 24 hours for one person on one day.
    TooManyHours,
    /// Something else about the record is wrong (the message says what).
    Invalid,
    /// Another LibreHours sent this entry first.
    WrongInstance,
    /// The books couldn't save it just now; send it again later.
    Busy,
}

impl Refusal {
    /// Worth sending again unchanged.
    pub fn retryable(self) -> bool {
        matches!(self, Refusal::Busy)
    }
}

/// What became of one record.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "result", rename_all = "snake_case")]
#[ts(export, rename = "HoursOutcome")]
pub enum Outcome {
    /// Saved. The counters are both sides' as they now stand.
    Applied {
        #[ts(type = "string")]
        entry_id: Uuid,
        txn_id: Option<TxnId>,
        #[ts(type = "number")]
        hours_rev: u64,
        #[ts(type = "number")]
        books_rev: u64,
    },
    /// Already had it (a repeat): nothing changed.
    Unchanged {
        #[ts(type = "string")]
        entry_id: Uuid,
        txn_id: Option<TxnId>,
        #[ts(type = "number")]
        hours_rev: u64,
        #[ts(type = "number")]
        books_rev: u64,
    },
    /// Both sides changed it since they last agreed. Nothing was
    /// overwritten. The counters are the ones of the change being answered;
    /// `theirs` is the receiver's own version, for a person to choose
    /// between (in LibreHours, where conflicts are settled).
    Conflict {
        #[ts(type = "string")]
        entry_id: Uuid,
        #[ts(type = "number")]
        hours_rev: u64,
        #[ts(type = "number")]
        books_rev: u64,
        theirs: Box<HoursRecord>,
    },
    Refused {
        #[ts(type = "string")]
        entry_id: Uuid,
        code: Refusal,
        message: String,
        retryable: bool,
    },
}

impl Outcome {
    pub fn entry_id(&self) -> Uuid {
        match self {
            Outcome::Applied { entry_id, .. }
            | Outcome::Unchanged { entry_id, .. }
            | Outcome::Conflict { entry_id, .. }
            | Outcome::Refused { entry_id, .. } => *entry_id,
        }
    }

    pub(crate) fn refused(entry_id: Uuid, code: Refusal, message: impl Into<String>) -> Outcome {
        Outcome::Refused {
            entry_id,
            code,
            message: message.into(),
            retryable: code.retryable(),
        }
    }
}

/// LibreHours asks for a customer job it doesn't have.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "HoursJobRequest")]
pub struct JobRequest {
    /// LibreHours' id for the request, so asking twice is harmless.
    #[ts(type = "string")]
    pub request_id: Uuid,
    pub name: String,
    /// The customer (or job) it goes under; absent for a new customer.
    #[serde(default)]
    pub parent: Option<EntityId>,
}

/// What became of a job request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "result", rename_all = "snake_case")]
#[ts(export, rename = "HoursJobResult")]
pub enum JobResult {
    Created {
        #[ts(type = "string")]
        request_id: Uuid,
        id: EntityId,
    },
    /// Waiting for someone in Books to create it (or say no).
    Pending {
        #[ts(type = "string")]
        request_id: Uuid,
    },
    Refused {
        #[ts(type = "string")]
        request_id: Uuid,
        message: String,
    },
}
