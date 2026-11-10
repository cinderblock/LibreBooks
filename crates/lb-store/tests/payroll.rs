//! Payroll in the store: payroll items as a list, paychecks and liability
//! checks keeping `payroll_line` in step, what is owed, last paychecks,
//! year-to-date and pay runs saved whole.

use jiff::civil::date;
use lb_core::*;
use lb_store::{Actor, Books, StoreError, accounts, entities, lists, merge, payroll, txns};
use pretty_assertions::assert_eq;
use rust_decimal::Decimal;

fn books() -> Books {
    let info = CompanyInfo {
        name: "Payroll Co".into(),
        ..CompanyInfo::default()
    };
    Books::in_memory(&info).unwrap()
}

fn me() -> Actor {
    Actor {
        user_id: Some("tester".into()),
        may_override_closing_date: false,
        via: None,
    }
}

struct Setup {
    bank: AccountId,
    liabilities: AccountId,
    dana: EntityId,
    lee: EntityId,
    irs: EntityId,
    salary: PayrollItemId,
    hourly: PayrollItemId,
    fit: PayrollItemId,
    futa: PayrollItemId,
}

fn setup(b: &Books) -> Setup {
    b.write(&me(), |w| {
        let bank = accounts::save(w, accounts::new_account("Checking", AccountType::Bank))?.id;
        let wages = accounts::save(w, accounts::new_account("Wages", AccountType::Expense))?.id;
        let taxes = accounts::save(
            w,
            accounts::new_account("Payroll Taxes", AccountType::Expense),
        )?
        .id;
        let liabilities = accounts::save(
            w,
            accounts::new_account("Payroll Tax Payable", AccountType::OtherCurrentLiability),
        )?
        .id;
        let dana = entities::save(w, Entity::blank(EntityKind::Employee, "Dana Lee"))?.id;
        let lee = entities::save(w, Entity::blank(EntityKind::Employee, "Lee Park"))?.id;
        let irs = entities::save(w, Entity::blank(EntityKind::Vendor, "EFTPS"))?.id;
        let item = |name: &str, kind: PayrollItemKind, paid_by: PaidBy| {
            let mut i = PayrollItem::new(name, kind);
            i.paid_by = paid_by;
            i.expense_account_id = Some(if kind == PayrollItemKind::Wage {
                wages
            } else {
                taxes
            });
            i.liability_account_id = Some(liabilities);
            i.agency_id = Some(irs);
            i
        };
        let salary = lists::save(w, item("Salary", PayrollItemKind::Wage, PaidBy::Employee))?.id;
        let mut h = item("Hourly Rate", PayrollItemKind::Wage, PaidBy::Employee);
        h.wage_type = Some(WageType::Hourly);
        h.default_rate = Some(Decimal::from(25));
        let hourly = lists::save(w, h)?.id;
        let fit = lists::save(
            w,
            item(
                "Federal Withholding",
                PayrollItemKind::FederalTax,
                PaidBy::Employee,
            ),
        )?
        .id;
        let futa = lists::save(
            w,
            item(
                "Federal Unemployment",
                PayrollItemKind::FederalTax,
                PaidBy::Company,
            ),
        )?
        .id;
        Ok(Setup {
            bank,
            liabilities,
            dana,
            lee,
            irs,
            salary,
            hourly,
            fit,
            futa,
        })
    })
    .unwrap()
}

fn paycheck(s: &Setup, who: EntityId, day: jiff::civil::Date, gross: i64) -> Txn {
    let mut t = Txn::new(TxnType::Paycheck, day);
    t.account_id = Some(s.bank);
    t.entity_id = Some(who);
    t.period_start = Some(day.checked_sub(jiff::Span::new().days(13)).unwrap());
    t.period_end = Some(day);
    t.lines.push(TxnLine::payroll(s.salary, Money(gross)));
    t.lines.push(TxnLine::payroll(s.fit, Money(gross / 10)));
    t.lines
        .push(TxnLine::payroll(s.futa, Money(gross * 6 / 1000)));
    t
}

#[test]
fn payroll_items_are_a_list_normalised_on_save() {
    let b = books();
    let s = setup(&b);
    let items: Vec<PayrollItem> = b.read(|c| lists::list(c, false)).unwrap();
    assert_eq!(items.len(), 4);
    let salary: PayrollItem = b.read(|c| lists::get(c, &s.salary.to_string())).unwrap();
    // A wage item owes no one: its liability account and agency were cleared.
    assert_eq!(salary.liability_account_id, None);
    assert_eq!(salary.agency_id, None);
    assert_eq!(salary.wage_type, Some(WageType::Salary));
    // Names are unique within the list, at most 31 characters.
    let dup = b.write(&me(), |w| {
        lists::save(w, PayrollItem::new("salary", PayrollItemKind::Wage))
    });
    assert!(matches!(dup, Err(StoreError::Duplicate { .. })), "{dup:?}");
    let long = b.write(&me(), |w| {
        lists::save(
            w,
            PayrollItem::new(&"x".repeat(32), PayrollItemKind::Addition),
        )
    });
    assert!(matches!(long, Err(StoreError::Invalid(_))));
}

#[test]
fn paycheck_posts_and_fills_payroll_lines() {
    let b = books();
    let s = setup(&b);
    let out = b
        .write(&me(), |w| {
            txns::save(w, paycheck(&s, s.dana, date(2026, 10, 15), 200_000))
        })
        .unwrap();
    // 2,000.00 gross less 200.00 withheld.
    assert_eq!(out.total, Money(180_000));
    let lines = b.read(|c| payroll::lines(c, None, None, &[])).unwrap();
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[0].payroll_item_id, s.salary);
    assert_eq!(lines[0].entity_id, Some(s.dana));
    assert_eq!(lines[0].period_end, Some(date(2026, 10, 15)));

    // Voiding drops its payroll lines; so does deleting.
    let voided = b
        .write(&me(), |w| txns::void(w, out.txn.id, out.txn.edit_seq))
        .unwrap();
    assert_eq!(
        b.read(|c| payroll::lines(c, None, None, &[])).unwrap(),
        Vec::new()
    );
    b.write(&me(), |w| {
        txns::delete(w, voided.txn.id, voided.txn.edit_seq)
    })
    .unwrap();
}

#[test]
fn payroll_items_in_use_cannot_be_deleted() {
    let b = books();
    let s = setup(&b);
    b.write(&me(), |w| {
        txns::save(w, paycheck(&s, s.dana, date(2026, 10, 15), 100_000))
    })
    .unwrap();
    let fit: PayrollItem = b.read(|c| lists::get(c, &s.fit.to_string())).unwrap();
    let del = b.write(&me(), |w| {
        lists::delete::<PayrollItem>(w, &s.fit.to_string(), fit.edit_seq)
    });
    assert!(matches!(del, Err(StoreError::InUse { .. })), "{del:?}");
    // An unused one can.
    let hourly: PayrollItem = b.read(|c| lists::get(c, &s.hourly.to_string())).unwrap();
    b.write(&me(), |w| {
        lists::delete::<PayrollItem>(w, &s.hourly.to_string(), hourly.edit_seq)
    })
    .unwrap();
}

#[test]
fn liabilities_owed_are_accrued_less_paid_for_the_period() {
    let b = books();
    let s = setup(&b);
    b.write(&me(), |w| {
        txns::save(w, paycheck(&s, s.dana, date(2026, 9, 30), 300_000))?;
        txns::save(w, paycheck(&s, s.dana, date(2026, 10, 15), 200_000))?;
        txns::save(w, paycheck(&s, s.lee, date(2026, 10, 15), 100_000))?;
        Ok(())
    })
    .unwrap();
    let oct = |b: &Books| {
        b.read(|c| payroll::liabilities(c, Some(date(2026, 10, 1)), Some(date(2026, 10, 31))))
            .unwrap()
    };
    let owed = oct(&b);
    // Federal Unemployment then Federal Withholding (by name); no wages.
    assert_eq!(owed.len(), 2);
    assert_eq!(owed[0].payroll_item_id, s.futa);
    assert_eq!(owed[0].accrued, Money(1_800));
    assert_eq!(owed[1].payroll_item_id, s.fit);
    assert_eq!(owed[1].accrued, Money(30_000));
    assert_eq!(owed[1].balance, Money(30_000));
    assert_eq!(owed[1].agency_id, Some(s.irs));
    assert_eq!(owed[1].liability_account_id, Some(s.liabilities));

    // Pay October's withholding in November, for the October period.
    let mut chk = Txn::new(TxnType::LiabilityCheck, date(2026, 11, 14));
    chk.account_id = Some(s.bank);
    chk.entity_id = Some(s.irs);
    chk.period_start = Some(date(2026, 10, 1));
    chk.period_end = Some(date(2026, 10, 31));
    chk.lines.push(TxnLine::payroll(s.fit, Money(30_000)));
    let paid = b.write(&me(), |w| txns::save(w, chk)).unwrap();
    assert_eq!(paid.total, Money(30_000));
    let owed = oct(&b);
    assert_eq!(owed[1].paid, Money(30_000));
    assert_eq!(owed[1].balance, Money::ZERO);
    assert_eq!(owed[0].balance, Money(1_800));

    // All time: September's are still owed.
    let all = b.read(|c| payroll::liabilities(c, None, None)).unwrap();
    let fit = all.iter().find(|x| x.payroll_item_id == s.fit).unwrap();
    assert_eq!(fit.balance, Money(30_000));

    // The ledger agrees: the liability account holds what is owed in total.
    let bal = b.read(|c| lb_store::balances::sums(c, None, None)).unwrap();
    let owed_total: i64 = all.iter().map(|x| x.balance.minor()).sum();
    assert_eq!(bal[&s.liabilities], Money(-owed_total));
}

#[test]
fn last_paychecks_and_year_to_date() {
    let b = books();
    let s = setup(&b);
    let latest = b
        .write(&me(), |w| {
            txns::save(w, paycheck(&s, s.dana, date(2025, 12, 31), 50_000))?;
            txns::save(w, paycheck(&s, s.dana, date(2026, 9, 30), 300_000))?;
            txns::save(w, paycheck(&s, s.lee, date(2026, 9, 30), 100_000))?;
            txns::save(w, paycheck(&s, s.dana, date(2026, 10, 15), 200_000))
        })
        .unwrap();
    let last = b.read(payroll::last_paychecks).unwrap();
    assert_eq!(last.len(), 2);
    let dana = last.iter().find(|t| t.entity_id == Some(s.dana)).unwrap();
    assert_eq!(dana.id, latest.txn.id);

    let ytd = b
        .read(|c| payroll::year_to_date(c, s.dana, date(2026, 12, 31), None))
        .unwrap();
    assert_eq!(ytd[&s.salary], Money(500_000));
    let without = b
        .read(|c| payroll::year_to_date(c, s.dana, date(2026, 12, 31), Some(latest.txn.id)))
        .unwrap();
    assert_eq!(without[&s.salary], Money(300_000));
}

#[test]
fn a_pay_run_saves_whole_or_not_at_all() {
    let b = books();
    let s = setup(&b);
    let run = vec![
        paycheck(&s, s.dana, date(2026, 10, 31), 200_000),
        paycheck(&s, s.lee, date(2026, 10, 31), 100_000),
    ];
    let out = b.write(&me(), |w| payroll::save_pay_run(w, run)).unwrap();
    assert_eq!(out.len(), 2);

    // The second paycheck withholds more than it pays: neither is saved.
    let mut bad = paycheck(&s, s.lee, date(2026, 11, 15), 100_000);
    bad.lines.push(TxnLine::payroll(s.fit, Money(500_000)));
    let run = vec![paycheck(&s, s.dana, date(2026, 11, 15), 200_000), bad];
    let err = b.write(&me(), |w| payroll::save_pay_run(w, run));
    assert!(
        matches!(&err, Err(StoreError::Invalid(m)) if m.starts_with("paycheck 2")),
        "{err:?}"
    );
    let count = b
        .read(|c| {
            txns::query(
                c,
                &txns::TxnFilter {
                    types: vec![TxnType::Paycheck],
                    ..txns::TxnFilter::default()
                },
            )
        })
        .unwrap()
        .len();
    assert_eq!(count, 2);

    // Only paychecks.
    let mut chk = Txn::new(TxnType::Check, date(2026, 11, 15));
    chk.account_id = Some(s.bank);
    let err = b.write(&me(), |w| payroll::save_pay_run(w, vec![chk]));
    assert!(matches!(err, Err(StoreError::Invalid(_))));
}

#[test]
fn merging_employees_moves_their_payroll_lines() {
    let b = books();
    let s = setup(&b);
    b.write(&me(), |w| {
        txns::save(w, paycheck(&s, s.lee, date(2026, 10, 15), 100_000))?;
        merge::merge_entities(w, s.lee, s.dana)
    })
    .unwrap();
    let lines = b.read(|c| payroll::lines(c, None, None, &[])).unwrap();
    assert!(lines.iter().all(|l| l.entity_id == Some(s.dana)));
    assert_eq!(b.check_integrity().unwrap(), Vec::<String>::new());
    let ytd = b
        .read(|c| payroll::year_to_date(c, s.dana, date(2026, 12, 31), None))
        .unwrap();
    assert_eq!(ytd[&s.salary], Money(100_000));
}

#[test]
fn an_agency_or_account_a_payroll_item_uses_cannot_be_deleted() {
    let b = books();
    let s = setup(&b);
    let irs = b.read(|c| entities::get(c, s.irs)).unwrap();
    let del = b.write(&me(), |w| entities::delete(w, s.irs, irs.edit_seq));
    assert!(matches!(del, Err(StoreError::InUse { .. })), "{del:?}");
    let acct = b.read(|c| accounts::get(c, s.liabilities)).unwrap();
    let del = b.write(&me(), |w| accounts::delete(w, s.liabilities, acct.edit_seq));
    assert!(matches!(del, Err(StoreError::InUse { .. })), "{del:?}");
}
