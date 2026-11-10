//! The LibreHours exchange against a real (in-memory) company file: records
//! in, lists out, the books' own edits back, conflicts held, jobs asked for.

use jiff::civil::{Date, date};
use lb_core::*;
use lb_hours::{
    HoursRecord, JobRequest, JobResult, Outcome, RecordState, Refusal, Sender, apply_records,
    changes, jobs, lists, settings,
};
use lb_store::{Actor, Books, accounts, audit, company, entities, extref, items, txns};
use pretty_assertions::assert_eq;
use rust_decimal::Decimal;
use uuid::Uuid;

const INSTANCE: &str = "0b9c6f2e-hours-instance";

struct Co {
    books: Books,
    dana: EntityId,
    vendor: EntityId,
    acme: EntityId,
    phase2: EntityId,
    design: ItemId,
    widget: ItemId,
    hourly: PayrollItemId,
    bonus: PayrollItemId,
}

fn bookkeeper() -> Actor {
    Actor {
        user_id: Some("bookkeeper".into()),
        may_override_closing_date: false,
        via: None,
    }
}

fn company() -> Co {
    let books = Books::in_memory(&CompanyInfo {
        name: "Hours Co".into(),
        ..CompanyInfo::default()
    })
    .unwrap();
    books
        .write(&Actor::system(), |w| {
            let income = accounts::save(w, accounts::new_account("Sales", AccountType::Income))?.id;
            let wages = accounts::save(w, accounts::new_account("Wages", AccountType::Expense))?.id;
            let dana = entities::save(w, Entity::blank(EntityKind::Employee, "Dana Lee"))?.id;
            let vendor = entities::save(w, Entity::blank(EntityKind::Vendor, "Contractor"))?.id;
            let acme = entities::save(w, Entity::blank(EntityKind::Customer, "Acme"))?.id;
            let mut p2 = Entity::blank(EntityKind::Customer, "Phase 2");
            p2.parent_id = Some(acme);
            let phase2 = entities::save(w, p2)?.id;
            let mut d = Item::blank(ItemType::Service, "Design");
            d.income_account_id = Some(income);
            let design = items::save(w, d)?.id;
            let mut wd = Item::blank(ItemType::NonInventory, "Widget");
            wd.income_account_id = Some(income);
            let widget = items::save(w, wd)?.id;
            let mut h = PayrollItem::new("Hourly", PayrollItemKind::Wage);
            h.expense_account_id = Some(wages);
            let hourly = lb_store::lists::save(w, h)?.id;
            let mut b = PayrollItem::new("Bonus", PayrollItemKind::Addition);
            b.expense_account_id = Some(wages);
            let bonus = lb_store::lists::save(w, b)?.id;
            Ok(Co {
                books: books.clone(),
                dana,
                vendor,
                acme,
                phase2,
                design,
                widget,
                hourly,
                bonus,
            })
        })
        .unwrap()
}

fn sender() -> Sender {
    Sender {
        hours_instance: INSTANCE.to_owned(),
        name: "LibreHours (time.example.com)".to_owned(),
    }
}

fn day() -> Date {
    date(2026, 11, 9)
}

fn record(co: &Co, hours: &str) -> HoursRecord {
    HoursRecord {
        entry_id: Uuid::new_v4(),
        hours_rev: 1,
        books_rev: 0,
        state: RecordState::Live,
        date: Some(day()),
        person: Some(co.dana),
        job: Some(co.phase2),
        service_item: Some(co.design),
        wage_item: Some(co.hourly),
        hours: Some(hours.parse().unwrap()),
        billable: true,
        billed: false,
        notes: "Framing plans".to_owned(),
        detail: Some(serde_json::json!({ "url": "https://time.example.com/e/1" })),
        adopt: None,
    }
}

fn one(co: &Co, r: &HoursRecord) -> Outcome {
    let mut out = apply_records(&co.books, &sender(), std::slice::from_ref(r));
    assert_eq!(out.len(), 1);
    out.remove(0)
}

fn txn_of(o: &Outcome) -> TxnId {
    match o {
        Outcome::Applied {
            txn_id: Some(t), ..
        } => *t,
        other => panic!("expected applied with a transaction, got {other:?}"),
    }
}

fn time_txns(co: &Co) -> i64 {
    co.books
        .read(|c| {
            Ok(c.query_row(
                "SELECT count(*) FROM txn WHERE txn_type = 'TimeTracking'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap()
}

fn get(co: &Co, id: TxnId) -> Txn {
    co.books.read(|c| txns::get(c, id)).unwrap()
}

fn refusal(o: &Outcome) -> Refusal {
    match o {
        Outcome::Refused { code, .. } => *code,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// A bookkeeper changes the hours on a time transaction in the books.
fn books_edit(co: &Co, id: TxnId, hours: &str) {
    co.books
        .write(&bookkeeper(), |w| {
            let mut t = txns::get(&w.tx, id)?;
            t.lines[0].quantity = Some(hours.parse().unwrap());
            txns::save(w, t)
        })
        .unwrap();
}

#[test]
fn a_record_becomes_a_time_transaction() {
    let co = company();
    let r = record(&co, "1.5");
    let o = one(&co, &r);
    let id = txn_of(&o);
    assert_eq!(
        o,
        Outcome::Applied {
            entry_id: r.entry_id,
            txn_id: Some(id),
            hours_rev: 1,
            books_rev: 0
        }
    );
    let t = get(&co, id);
    assert_eq!(t.txn_type, TxnType::TimeTracking);
    assert_eq!(t.date, day());
    assert_eq!(t.entity_id, Some(co.dana));
    assert_eq!(t.lines.len(), 1);
    let l = &t.lines[0];
    assert_eq!(l.kind, LineKind::Item);
    assert_eq!(l.item_id, Some(co.design));
    assert_eq!(l.entity_id, Some(co.phase2));
    assert_eq!(l.quantity, Some(Decimal::new(15, 1)));
    assert_eq!(l.payroll_item_id, Some(co.hourly));
    assert_eq!(l.billable, BillableStatus::Billable);
    assert_eq!(l.description.as_deref(), Some("Framing plans"));
    assert_eq!(
        l.extra.as_ref().unwrap()["librehours"]["url"],
        "https://time.example.com/e/1"
    );
    assert_eq!(
        t.extra.as_ref().unwrap()["librehours"]["entry_id"],
        r.entry_id.to_string()
    );

    // The audit trail says who: no user, but LibreHours by name.
    let history = co
        .books
        .read(|c| audit::history(c, "txn", &id.to_string()))
        .unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].user_id, None);
    assert_eq!(
        history[0].note.as_deref(),
        Some("LibreHours (time.example.com)")
    );
}

#[test]
fn repeats_change_nothing_and_newer_revisions_amend() {
    let co = company();
    let mut r = record(&co, "2");
    let id = txn_of(&one(&co, &r));
    assert_eq!(
        one(&co, &r),
        Outcome::Unchanged {
            entry_id: r.entry_id,
            txn_id: Some(id),
            hours_rev: 1,
            books_rev: 0
        }
    );
    assert_eq!(time_txns(&co), 1);

    r.hours_rev = 2;
    r.hours = Some(Decimal::from(3));
    r.notes = "Framing plans, revised".into();
    r.service_item = None;
    r.billable = false;
    assert_eq!(txn_of(&one(&co, &r)), id);
    let t = get(&co, id);
    assert_eq!(time_txns(&co), 1);
    assert_eq!(t.lines[0].quantity, Some(Decimal::from(3)));
    assert_eq!(t.lines[0].kind, LineKind::Text);
    assert_eq!(t.lines[0].billable, BillableStatus::NotBillable);
    assert_eq!(
        t.lines[0].description.as_deref(),
        Some("Framing plans, revised")
    );

    // An older revision arriving late is a repeat, not a regression.
    r.hours_rev = 1;
    r.hours = Some(Decimal::from(8));
    assert!(matches!(one(&co, &r), Outcome::Unchanged { .. }));
    assert_eq!(get(&co, id).lines[0].quantity, Some(Decimal::from(3)));
}

#[test]
fn the_books_check_every_reference() {
    let co = company();
    let r = record(&co, "1");
    let cases: Vec<(HoursRecord, Refusal)> = vec![
        (
            HoursRecord {
                person: Some(co.acme),
                ..r.clone()
            },
            Refusal::UnknownPerson,
        ),
        (
            HoursRecord {
                person: Some(EntityId::new()),
                ..r.clone()
            },
            Refusal::UnknownPerson,
        ),
        (
            HoursRecord {
                job: Some(co.dana),
                ..r.clone()
            },
            Refusal::UnknownJob,
        ),
        (
            HoursRecord {
                service_item: Some(co.widget),
                ..r.clone()
            },
            Refusal::UnknownItem,
        ),
        (
            HoursRecord {
                wage_item: Some(co.bonus),
                ..r.clone()
            },
            Refusal::UnknownWageItem,
        ),
        (
            HoursRecord {
                person: Some(co.vendor),
                ..r.clone()
            },
            Refusal::UnknownWageItem,
        ),
        (
            HoursRecord {
                hours: Some(Decimal::ZERO),
                ..r.clone()
            },
            Refusal::Invalid,
        ),
        (
            HoursRecord {
                hours: Some(Decimal::from(25)),
                ..r.clone()
            },
            Refusal::Invalid,
        ),
        (
            HoursRecord {
                date: None,
                ..r.clone()
            },
            Refusal::Invalid,
        ),
        (
            HoursRecord {
                notes: "x".repeat(5000),
                ..r.clone()
            },
            Refusal::Invalid,
        ),
        (
            HoursRecord {
                detail: Some(serde_json::json!("not an object")),
                ..r.clone()
            },
            Refusal::Invalid,
        ),
    ];
    for (bad, code) in cases {
        let bad = HoursRecord {
            entry_id: Uuid::new_v4(),
            ..bad
        };
        assert_eq!(refusal(&one(&co, &bad)), code, "{bad:?}");
    }
    assert_eq!(time_txns(&co), 0);

    // A vendor's time takes no wage item, and is fine without one.
    let vendor = HoursRecord {
        person: Some(co.vendor),
        wage_item: None,
        ..record(&co, "1")
    };
    txn_of(&one(&co, &vendor));
}

#[test]
fn a_day_holds_at_most_24_hours() {
    let co = company();
    txn_of(&one(&co, &record(&co, "16")));
    let more = record(&co, "9");
    assert_eq!(refusal(&one(&co, &more)), Refusal::TooManyHours);
    txn_of(&one(&co, &record(&co, "8")));
    assert_eq!(
        refusal(&one(&co, &record(&co, "0.5"))),
        Refusal::TooManyHours
    );
    // Another person's day is their own.
    let vendor = HoursRecord {
        person: Some(co.vendor),
        wage_item: None,
        ..record(&co, "8")
    };
    txn_of(&one(&co, &vendor));
}

#[test]
fn an_amendment_doesnt_count_its_own_hours_twice() {
    let co = company();
    let mut r = record(&co, "20");
    txn_of(&one(&co, &r));
    r.hours_rev = 2;
    r.hours = Some(Decimal::from(22));
    txn_of(&one(&co, &r));
}

#[test]
fn closed_periods_are_refused_whoever_minted_the_token() {
    let co = company();
    co.books
        .write(&Actor::system(), |w| {
            company::set_closing_date(w, Some(date(2026, 11, 30)))
        })
        .unwrap();
    let o = one(&co, &record(&co, "1"));
    assert_eq!(refusal(&o), Refusal::ClosedPeriod);
    assert!(matches!(
        o,
        Outcome::Refused {
            retryable: false,
            ..
        }
    ));
    assert_eq!(time_txns(&co), 0);
}

#[test]
fn deleting_in_libre_hours_deletes_the_transaction() {
    let co = company();
    let mut r = record(&co, "1");
    let id = txn_of(&one(&co, &r));
    r.hours_rev = 2;
    r.state = RecordState::Deleted;
    assert!(matches!(
        one(&co, &r),
        Outcome::Applied { txn_id: None, .. }
    ));
    assert!(co.books.read(|c| txns::find(c, id)).unwrap().is_none());
    // And again: a repeat.
    assert!(matches!(one(&co, &r), Outcome::Unchanged { .. }));
    // Undone in LibreHours: it comes back as a new transaction.
    r.hours_rev = 3;
    r.state = RecordState::Live;
    let back = txn_of(&one(&co, &r));
    assert_ne!(back, id);
    assert_eq!(time_txns(&co), 1);
}

#[test]
fn a_bookkeepers_edit_goes_back_to_libre_hours() {
    let co = company();
    let r = record(&co, "2");
    let id = txn_of(&one(&co, &r));
    assert_eq!(changes::pending(&co.books, &sender(), 50).unwrap(), vec![]);

    books_edit(&co, id, "1.75");
    let pending = changes::pending(&co.books, &sender(), 50).unwrap();
    assert_eq!(pending.len(), 1);
    let theirs = &pending[0];
    assert_eq!(theirs.entry_id, r.entry_id);
    assert_eq!(theirs.hours_rev, 1);
    assert_eq!(theirs.books_rev, 1);
    assert_eq!(theirs.hours, Some(Decimal::new(175, 2)));
    assert_eq!(theirs.person, Some(co.dana));
    assert_eq!(theirs.notes, "Framing plans");
    // Who changed it, for "Changed in LibreBooks by …" (the server puts the
    // name on), and never in the notes.
    let detail = theirs.detail.as_ref().expect("who changed it");
    assert_eq!(detail["changed_by_user"], "bookkeeper");
    assert!(detail["changed_at"].is_string());
    // Asking again doesn't count the same edit twice.
    assert_eq!(
        changes::pending(&co.books, &sender(), 50).unwrap()[0].books_rev,
        1
    );

    changes::acknowledge(
        &co.books,
        &sender(),
        &[Outcome::Applied {
            entry_id: r.entry_id,
            txn_id: None,
            hours_rev: 1,
            books_rev: 1,
        }],
    )
    .unwrap();
    assert_eq!(changes::pending(&co.books, &sender(), 50).unwrap(), vec![]);

    // LibreHours' next change is made on top of the books' version.
    let next = HoursRecord {
        hours_rev: 2,
        books_rev: 1,
        hours: Some(Decimal::from(2)),
        ..r
    };
    assert!(matches!(
        one(&co, &next),
        Outcome::Applied {
            hours_rev: 2,
            books_rev: 1,
            ..
        }
    ));
}

#[test]
fn both_sides_changing_it_is_held_not_overwritten() {
    let co = company();
    let r = record(&co, "2");
    let id = txn_of(&one(&co, &r));
    books_edit(&co, id, "1");

    // LibreHours changed it too, not having seen the books' edit.
    let mine = HoursRecord {
        hours_rev: 2,
        books_rev: 0,
        hours: Some(Decimal::from(3)),
        ..r.clone()
    };
    let o = one(&co, &mine);
    let Outcome::Conflict {
        hours_rev,
        books_rev,
        theirs,
        ..
    } = &o
    else {
        panic!("expected a conflict, got {o:?}");
    };
    assert_eq!((*hours_rev, *books_rev), (2, 0));
    assert_eq!(theirs.hours, Some(Decimal::from(1)));
    assert_eq!(theirs.books_rev, 1);
    assert_eq!(get(&co, id).lines[0].quantity, Some(Decimal::from(1)));
    // Repeating it says the same, still overwriting nothing.
    assert!(matches!(one(&co, &mine), Outcome::Conflict { .. }));

    // Someone in LibreHours keeps LibreHours' version: sent again on top of
    // the books' latest.
    let keep_mine = HoursRecord {
        hours_rev: 3,
        books_rev: 1,
        ..mine
    };
    assert!(matches!(one(&co, &keep_mine), Outcome::Applied { .. }));
    assert_eq!(get(&co, id).lines[0].quantity, Some(Decimal::from(3)));
    assert_eq!(changes::pending(&co.books, &sender(), 50).unwrap(), vec![]);
}

#[test]
fn deleting_in_the_books_goes_back_as_a_deletion() {
    let co = company();
    let r = record(&co, "2");
    let id = txn_of(&one(&co, &r));
    co.books
        .write(&bookkeeper(), |w| {
            let t = txns::get(&w.tx, id)?;
            txns::delete(w, id, t.edit_seq)
        })
        .unwrap();
    let pending = changes::pending(&co.books, &sender(), 50).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].state, RecordState::Deleted);
    assert_eq!(pending[0].books_rev, 1);
    changes::acknowledge(
        &co.books,
        &sender(),
        &[Outcome::Applied {
            entry_id: r.entry_id,
            txn_id: None,
            hours_rev: 1,
            books_rev: 1,
        }],
    )
    .unwrap();
    assert_eq!(changes::pending(&co.books, &sender(), 50).unwrap(), vec![]);
}

#[test]
fn a_conflict_answer_stops_resending_and_a_retryable_refusal_doesnt() {
    let co = company();
    let r = record(&co, "2");
    let id = txn_of(&one(&co, &r));
    books_edit(&co, id, "1");
    let busy = Outcome::Refused {
        entry_id: r.entry_id,
        code: Refusal::Busy,
        message: "later".into(),
        retryable: true,
    };
    changes::acknowledge(&co.books, &sender(), &[busy]).unwrap();
    assert_eq!(changes::pending(&co.books, &sender(), 50).unwrap().len(), 1);
    let held = Outcome::Conflict {
        entry_id: r.entry_id,
        hours_rev: 2,
        books_rev: 1,
        theirs: Box::new(r.clone()),
    };
    changes::acknowledge(&co.books, &sender(), &[held]).unwrap();
    assert_eq!(changes::pending(&co.books, &sender(), 50).unwrap(), vec![]);
}

#[test]
fn invoiced_time_is_locked() {
    let co = company();
    let r = record(&co, "2");
    let id = txn_of(&one(&co, &r));
    co.books
        .write(&Actor::system(), |w| {
            let mut t = txns::get(&w.tx, id)?;
            t.lines[0].billable = BillableStatus::HasBeenBilled;
            txns::save(w, t)
        })
        .unwrap();
    // The books' own change (it was billed) goes back marked billed.
    let pending = changes::pending(&co.books, &sender(), 50).unwrap();
    assert!(pending[0].billed);
    let next = HoursRecord {
        hours_rev: 2,
        books_rev: 1,
        hours: Some(Decimal::from(5)),
        ..r
    };
    assert_eq!(refusal(&one(&co, &next)), Refusal::Billed);
    assert_eq!(get(&co, id).lines[0].quantity, Some(Decimal::from(2)));
}

#[test]
fn another_libre_hours_cant_touch_this_ones_entries() {
    let co = company();
    let r = record(&co, "2");
    txn_of(&one(&co, &r));
    let other = Sender {
        hours_instance: "someone-else".into(),
        name: "LibreHours (elsewhere)".into(),
    };
    let next = HoursRecord {
        hours_rev: 2,
        ..r.clone()
    };
    let o = apply_records(&co.books, &other, &[next]).remove(0);
    assert_eq!(refusal(&o), Refusal::WrongInstance);
    assert_eq!(changes::pending(&co.books, &other, 50).unwrap(), vec![]);
}

#[test]
fn time_imported_from_quickbooks_is_adopted_not_doubled() {
    let co = company();
    // The QuickBooks import made this one from TxnID 1F-170.
    let imported = co
        .books
        .write(&Actor::system(), |w| {
            let mut t = Txn::new(TxnType::TimeTracking, day());
            t.entity_id = Some(co.dana);
            let mut l = TxnLine::new(LineKind::Item);
            l.item_id = Some(co.design);
            l.entity_id = Some(co.phase2);
            l.quantity = Some(Decimal::from(2));
            t.lines = vec![l];
            let saved = txns::save(w, t)?.txn;
            extref::put(
                w,
                "qbd:ein-12-3456789",
                "TimeTracking",
                "1F-170",
                "txn",
                &saved.id.to_string(),
                Some("1"),
                None,
            )?;
            Ok(saved.id)
        })
        .unwrap();
    let r = HoursRecord {
        adopt: Some("qbd:1F-170".into()),
        ..record(&co, "2")
    };
    assert_eq!(txn_of(&one(&co, &r)), imported);
    assert_eq!(time_txns(&co), 1);

    // Another entry can't claim the same record.
    let thief = HoursRecord {
        adopt: Some("qbd:1F-170".into()),
        ..record(&co, "1")
    };
    assert_eq!(refusal(&one(&co, &thief)), Refusal::Invalid);
}

#[test]
fn lists_carry_what_time_is_booked_against() {
    let co = company();
    let snap = co.books.read(lists::snapshot).unwrap();
    let names = |v: Vec<String>| v;
    assert_eq!(
        names(snap.people.iter().map(|p| p.name.clone()).collect()),
        vec!["Contractor".to_owned(), "Dana Lee".to_owned()]
    );
    assert_eq!(
        snap.jobs
            .iter()
            .map(|j| (j.full_name.clone(), j.parent))
            .collect::<Vec<_>>(),
        vec![
            ("Acme".to_owned(), None),
            ("Acme:Phase 2".to_owned(), Some(co.acme))
        ]
    );
    assert_eq!(snap.service_items.len(), 1);
    assert_eq!(snap.service_items[0].id, co.design);
    assert_eq!(snap.wage_items.len(), 1);
    assert_eq!(snap.wage_items[0].id, co.hourly);

    // Same lists, same etag; a change, a new one.
    assert_eq!(co.books.read(lists::snapshot).unwrap().etag, snap.etag);
    co.books
        .write(&Actor::system(), |w| {
            entities::save(w, Entity::blank(EntityKind::Employee, "New Hire"))
        })
        .unwrap();
    assert_ne!(co.books.read(lists::snapshot).unwrap().etag, snap.etag);

    // QuickBooks ids come along, for a LibreHours moving over from QBD.
    co.books
        .write(&Actor::system(), |w| {
            extref::put(
                w,
                "qbd:ein-12-3456789",
                "Employee",
                "80000001-1",
                "entity",
                &co.dana.to_string(),
                None,
                None,
            )
        })
        .unwrap();
    let snap = co.books.read(lists::snapshot).unwrap();
    let dana = snap.people.iter().find(|p| p.id == co.dana).unwrap();
    assert_eq!(dana.aka, vec!["qbd:80000001-1".to_owned()]);
}

#[test]
fn job_requests_wait_unless_the_company_allows_them() {
    let co = company();
    let ask = |name: &str, parent| JobRequest {
        request_id: Uuid::new_v4(),
        name: name.into(),
        parent,
    };
    let waiting = ask("Phase 3", Some(co.acme));
    let r = jobs::request_jobs(&co.books, &sender(), false, std::slice::from_ref(&waiting));
    assert_eq!(
        r,
        vec![JobResult::Pending {
            request_id: waiting.request_id
        }]
    );

    let made = ask("Phase 4", Some(co.acme));
    let r = jobs::request_jobs(&co.books, &sender(), true, std::slice::from_ref(&made));
    let JobResult::Created { id, .. } = r[0] else {
        panic!("expected created, got {r:?}");
    };
    let job = co.books.read(|c| entities::get(c, id)).unwrap();
    assert_eq!(job.full_name, "Acme:Phase 4");
    // Asking again answers the same, making nothing new.
    assert_eq!(
        jobs::request_jobs(&co.books, &sender(), true, std::slice::from_ref(&made)),
        r
    );

    let dup = ask("Phase 2", Some(co.acme));
    assert!(matches!(
        jobs::request_jobs(&co.books, &sender(), true, &[dup])[0],
        JobResult::Refused { .. }
    ));
    let not_a_customer = ask("Odd", Some(co.dana));
    assert!(matches!(
        jobs::request_jobs(&co.books, &sender(), true, &[not_a_customer])[0],
        JobResult::Refused { .. }
    ));
}

#[test]
fn the_pairing_binds_to_the_first_libre_hours() {
    let co = company();
    assert_eq!(
        settings::load(&co.books).unwrap(),
        settings::ExchangeSettings::default()
    );
    let bound = co
        .books
        .write(&Actor::system(), |w| settings::pair(w, INSTANCE))
        .unwrap();
    assert!(bound);
    let again = co
        .books
        .write(&Actor::system(), |w| settings::pair(w, INSTANCE))
        .unwrap();
    assert!(again);
    let other = co
        .books
        .write(&Actor::system(), |w| settings::pair(w, "someone-else"))
        .unwrap();
    assert!(!other);
    assert_eq!(
        settings::load(&co.books).unwrap().hours_instance.as_deref(),
        Some(INSTANCE)
    );
}
