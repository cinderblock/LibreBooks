//! LibreBooks' side of the LibreHours exchange
//! (`plans/librehours-integration.md`).
//!
//! LibreHours, a separate time-tracking product, sends people's hours here as
//! TimeTracking transactions, and these books send it the lists time is
//! booked against. Either side may open the conversation (push or pull), and
//! the messages are the same either way, so this crate has no HTTP in it:
//! `lb-server` serves it to a LibreHours that pushes, and calls a LibreHours
//! it pulls from.
//!
//! - [`lists::snapshot`]: people, customers:jobs, service items, wage items.
//! - [`apply::apply_records`]: LibreHours' records in, one [`Outcome`] each.
//! - [`changes::pending`] / [`changes::acknowledge`]: the books' own edits to
//!   that time, out, and LibreHours' answers back.
//! - [`jobs::request_jobs`]: customer jobs LibreHours asks for.
//! - [`settings`]: the pairing, kept in the company file.
//!
//! Every message can be repeated safely: records are keyed by LibreHours'
//! entry id, and each side counts its own changes, so a repeat is
//! recognised and a change made on top of an outdated version is held, never
//! applied over the other side's.

pub mod apply;
pub mod changes;
pub mod jobs;
mod link;
pub mod lists;
pub mod proto;
pub mod settings;

pub use apply::{Sender, apply_records};
pub use proto::{
    HoursRecord, JobRequest, JobResult, MAX_BATCH, Outcome, PROTOCOL, RecordState, Refusal,
};
pub use settings::{ExchangeSettings, Mode};
