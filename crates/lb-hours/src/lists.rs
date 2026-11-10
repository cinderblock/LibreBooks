//! The lists time is booked against, as LibreHours sees them.
//!
//! A whole snapshot every time, with an ETag: these lists are hundreds of
//! rows, not millions, so a snapshot is simpler than a change feed and an
//! unchanged poll costs a hash. Inactive rows are included (with
//! `active: false`), so LibreHours learns that something was retired rather
//! than wondering where it went.
//!
//! Every row may carry `aka`: the QuickBooks Desktop ids it was imported
//! from (`qbd:<ListID>`). A LibreHours that used to send to QuickBooks knows
//! its people and jobs by those ids, and relinks itself with them when it
//! moves to these books.

use lb_core::{
    EntityId, EntityKind, ItemId, ItemType, PayrollItem, PayrollItemId, PayrollItemKind,
};
use lb_store::{Result, entities, extref, items, lists};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use ts_rs::TS;

/// Someone time can be booked to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "HoursPerson")]
pub struct Person {
    pub id: EntityId,
    pub name: String,
    pub kind: PersonKind,
    pub active: bool,
    pub aka: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, rename = "HoursPersonKind")]
pub enum PersonKind {
    Employee,
    Vendor,
    Other,
}

/// A customer or customer:job.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "HoursJob")]
pub struct Job {
    pub id: EntityId,
    /// Its own name ("Phase 2").
    pub name: String,
    /// Where it sits ("Acme:Building 4:Phase 2").
    pub full_name: String,
    pub parent: Option<EntityId>,
    pub active: bool,
    pub aka: Vec<String>,
}

/// A service item.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "HoursServiceItem")]
pub struct ServiceItem {
    pub id: ItemId,
    pub name: String,
    pub full_name: String,
    pub parent: Option<ItemId>,
    pub active: bool,
    pub aka: Vec<String>,
}

/// A wage payroll item.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "HoursWageItem")]
pub struct WageItem {
    pub id: PayrollItemId,
    pub name: String,
    pub active: bool,
    pub aka: Vec<String>,
}

/// Everything LibreHours books time against.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "HoursLists")]
pub struct Lists {
    pub people: Vec<Person>,
    pub jobs: Vec<Job>,
    pub service_items: Vec<ServiceItem>,
    pub wage_items: Vec<WageItem>,
    /// A hash of the rest: equal snapshots have equal etags.
    pub etag: String,
}

/// The QuickBooks ids a local record was imported from.
fn aka(c: &Connection, local_kind: &str, id: &str) -> Result<Vec<String>> {
    let mut out: Vec<String> = extref::for_local(c, local_kind, id)?
        .into_iter()
        .filter(|r| r.source.starts_with("qbd:"))
        .map(|r| format!("qbd:{}", r.external_id))
        .collect();
    out.sort();
    out.dedup();
    Ok(out)
}

/// The snapshot as it stands.
pub fn snapshot(c: &Connection) -> Result<Lists> {
    let mut people = Vec::new();
    let mut jobs = Vec::new();
    for e in entities::list(c, None, true)? {
        let kind = match e.kind {
            EntityKind::Customer => {
                jobs.push(Job {
                    aka: aka(c, "entity", &e.id.to_string())?,
                    id: e.id,
                    name: e.name,
                    full_name: e.full_name,
                    parent: e.parent_id,
                    active: e.is_active,
                });
                continue;
            }
            EntityKind::Employee => PersonKind::Employee,
            EntityKind::Vendor => PersonKind::Vendor,
            EntityKind::OtherName => PersonKind::Other,
        };
        people.push(Person {
            aka: aka(c, "entity", &e.id.to_string())?,
            id: e.id,
            name: e.name,
            kind,
            active: e.is_active,
        });
    }
    let mut service_items = Vec::new();
    for i in items::list(c, Some(ItemType::Service), true)? {
        service_items.push(ServiceItem {
            aka: aka(c, "item", &i.id.to_string())?,
            id: i.id,
            name: i.name,
            full_name: i.full_name,
            parent: i.parent_id,
            active: i.is_active,
        });
    }
    let mut wage_items = Vec::new();
    for p in lists::list::<PayrollItem>(c, true)? {
        if p.kind != PayrollItemKind::Wage {
            continue;
        }
        wage_items.push(WageItem {
            aka: aka(c, "list", &p.id.to_string())?,
            id: p.id,
            name: p.name,
            active: p.is_active,
        });
    }
    let mut lists = Lists {
        people,
        jobs,
        service_items,
        wage_items,
        etag: String::new(),
    };
    lists.etag = etag(&lists);
    Ok(lists)
}

fn etag(lists: &Lists) -> String {
    let body = serde_json::to_vec(&(
        &lists.people,
        &lists.jobs,
        &lists.service_items,
        &lists.wage_items,
    ))
    .unwrap_or_default();
    let digest = Sha256::digest(&body);
    format!("\"{}\"", hex::encode(&digest[..16]))
}
