//! Payroll over qbXML: payroll items from `PayrollItemWageQueryRq` and
//! `PayrollItemNonWageQueryRq`, paychecks and liability checks rebuilt from the
//! Journal report, all against the fake QuickBooks with a month of payroll
//! (`lb_qbd::testing::payroll`, where the figures are worked out).

use std::collections::BTreeMap;

use lb_core::{LineKind, Money, PaidBy, PayrollItem, PayrollItemKind, TaxType, TxnType, WageType};
use lb_qbd::sync::{Severity, SyncOptions, SyncReport};
use lb_qbd::testing::payroll::{self as fx, add_payroll};
use lb_qbd::testing::{FakeQuickBooks, FixtureSource};
use lb_qbd::{QbdEntity, QbxmlSource};
use lb_store::{Books, accounts, lists};
use pretty_assertions::assert_eq;
use serde_json::json;

use crate::common::*;

fn payroll_fixtures() -> FixtureSource {
    let f = larkspur();
    add_payroll(&f);
    f
}

fn source(f: FixtureSource) -> QbxmlSource<FakeQuickBooks> {
    QbxmlSource::new(FakeQuickBooks::new(f)).with_page_size(4)
}

fn item(books: &Books, name: &str) -> PayrollItem {
    books
        .read(|c| lists::by_name::<PayrollItem>(c, name))
        .unwrap()
        .unwrap_or_else(|| panic!("no payroll item {name}"))
}

fn account_id(books: &Books, name: &str) -> lb_core::AccountId {
    account(books, name).id
}

/// What a transaction posted, per account full name, debit-positive.
fn postings(books: &Books, entity: QbdEntity, qbd_id: &str) -> BTreeMap<String, Money> {
    let t = txn(books, entity, qbd_id);
    let mut out = BTreeMap::new();
    for p in books.read(|c| lb_store::txns::postings(c, t.id)).unwrap() {
        let name = books
            .read(|c| accounts::find(c, p.account_id))
            .unwrap()
            .unwrap()
            .full_name;
        *out.entry(name).or_insert(Money::ZERO) += p.amount;
    }
    out.retain(|_, m| !m.is_zero());
    out
}

/// What the fixture's Journal rows say it posted, the same way.
fn journal(src: &FixtureSource, entity: QbdEntity, qbd_id: &str) -> BTreeMap<String, Money> {
    let rec = src
        .records(entity)
        .into_iter()
        .find(|r| r["TxnID"] == qbd_id)
        .unwrap();
    let mut out = BTreeMap::new();
    for row in rec["JournalRow"].as_array().unwrap() {
        let amt = |k: &str| row[k].as_str().map_or(Money::ZERO, m);
        *out.entry(row["Account"].as_str().unwrap().to_owned())
            .or_insert(Money::ZERO) += amt("Debit") - amt("Credit");
    }
    out.retain(|_, v| !v.is_zero());
    out
}

async fn imported() -> (Books, QbxmlSource<FakeQuickBooks>, SyncReport) {
    let src = source(payroll_fixtures());
    let b = books();
    let report = run_clean(&b, &src, &SyncOptions::default()).await;
    (b, src, report)
}

#[tokio::test]
async fn payroll_items_are_mapped_from_qbxml() {
    let (b, _src, report) = imported().await;
    let wage = report.entity(QbdEntity::PayrollItemWage).unwrap();
    assert_eq!((wage.listed, wage.created), (4, 4));
    let non_wage = report.entity(QbdEntity::PayrollItemNonWage).unwrap();
    assert_eq!(
        (non_wage.listed, non_wage.created, non_wage.skipped),
        (16, 15, 1)
    );

    let salary = item(&b, "Salary");
    assert_eq!(salary.kind, PayrollItemKind::Wage);
    assert_eq!(salary.wage_type, Some(WageType::Salary));
    assert_eq!(
        salary.expense_account_id,
        Some(account_id(&b, "Payroll Expenses:Wages"))
    );
    assert_eq!(item(&b, "Hourly Rate").wage_type, Some(WageType::Hourly));
    assert_eq!(
        item(&b, "Overtime Rate").wage_type,
        Some(WageType::HourlyOvertime)
    );
    let bonus = item(&b, "Holiday Bonus");
    assert_eq!(bonus.wage_type, Some(WageType::Bonus));
    assert!(!bonus.is_active);

    let pl = account_id(&b, "Payroll Liabilities");
    let taxes = account_id(&b, "Payroll Expenses:Taxes");
    use PayrollItemKind::{FederalTax as F, OtherTax as O, StateTax as S};
    for (name, kind, tax, paid_by) in [
        (
            "Federal Withholding",
            F,
            TaxType::FederalWithholding,
            PaidBy::Employee,
        ),
        (
            "Social Security Employee",
            F,
            TaxType::SocialSecurity,
            PaidBy::Employee,
        ),
        (
            "Social Security Company",
            F,
            TaxType::SocialSecurity,
            PaidBy::Company,
        ),
        ("Medicare Employee", F, TaxType::Medicare, PaidBy::Employee),
        ("Medicare Company", F, TaxType::Medicare, PaidBy::Company),
        (
            "Medicare Employee Addl Tax",
            F,
            TaxType::AdditionalMedicare,
            PaidBy::Employee,
        ),
        (
            "Federal Unemployment",
            F,
            TaxType::FederalUnemployment,
            PaidBy::Company,
        ),
        (
            "Advance Earned Income Credit",
            F,
            TaxType::Other,
            PaidBy::Employee,
        ),
        (
            "CA - Withholding",
            S,
            TaxType::StateWithholding,
            PaidBy::Employee,
        ),
        (
            "CA - Disability Employee",
            S,
            TaxType::StateDisability,
            PaidBy::Employee,
        ),
        (
            "CA - Unemployment Company",
            S,
            TaxType::StateUnemployment,
            PaidBy::Company,
        ),
        (
            "CA - Employment Training Tax",
            S,
            TaxType::Other,
            PaidBy::Company,
        ),
        ("Local Income Tax", O, TaxType::Other, PaidBy::Employee),
    ] {
        let i = item(&b, name);
        assert_eq!(
            (i.kind, i.tax_type, i.paid_by),
            (kind, Some(tax), paid_by),
            "{name}"
        );
        assert_eq!(i.liability_account_id, Some(pl), "{name}");
        let expense = (paid_by == PaidBy::Company).then_some(taxes);
        assert_eq!(i.expense_account_id, expense, "{name}");
    }
    // The one name QuickBooks doesn't ship gets a note.
    assert!(
        report
            .issues
            .iter()
            .any(|i| i.record.contains("Local Income Tax")
                && i.severity == Severity::Info
                && i.message.contains("Other Tax"))
    );

    let health = item(&b, "Health Insurance");
    assert_eq!(health.kind, PayrollItemKind::Deduction);
    assert_eq!(
        health.liability_account_id,
        Some(account_id(&b, "Payroll Liabilities:Health Insurance"))
    );
    let k = item(&b, "401k Match");
    assert_eq!(k.kind, PayrollItemKind::CompanyContribution);
    assert_eq!(k.paid_by, PaidBy::Company);
    assert_eq!(
        (k.expense_account_id, k.liability_account_id),
        (
            Some(account_id(&b, "Payroll Expenses:Benefits")),
            Some(account_id(&b, "Payroll Liabilities:401k"))
        )
    );
}

#[tokio::test]
async fn direct_deposit_items_are_reported_not_dropped() {
    let (b, _src, report) = imported().await;
    assert!(
        b.read(|c| lists::by_name::<PayrollItem>(c, "Direct Deposit"))
            .unwrap()
            .is_none()
    );
    let issue = report
        .issues
        .iter()
        .find(|i| i.entity == QbdEntity::PayrollItemNonWage && i.record.contains("Direct Deposit"))
        .expect("the skip is reported");
    assert_eq!(issue.severity, Severity::Warning);
    assert!(
        issue.message.contains("direct deposit"),
        "{}",
        issue.message
    );
    let gap = report
        .gaps
        .iter()
        .find(|g| g.qbd_type.contains("DirectDeposit"))
        .expect("and listed as a gap");
    assert_eq!(gap.count, Some(1));
}

#[tokio::test]
async fn paychecks_are_rebuilt_to_post_exactly_what_the_journal_shows() {
    let (b, src, report) = imported().await;
    let fixtures = src.transport().fixtures();
    let pay = report.entity(QbdEntity::Paycheck).unwrap();
    assert_eq!((pay.listed, pay.created, pay.failed), (3, 3, 0));
    // QuickBooks' net pay is what LibreBooks computes (the fixture company's own
    // known mismatch is elsewhere).
    assert!(
        !report
            .mismatches
            .iter()
            .any(|x| x.entity.from_journal_report()),
        "{:#?}",
        report.mismatches
    );

    for id in [fx::PAYCHECK_DANA, fx::PAYCHECK_ALEX] {
        assert_eq!(
            postings(&b, QbdEntity::Paycheck, id),
            journal(fixtures, QbdEntity::Paycheck, id),
            "{id}"
        );
    }

    let dana = txn(&b, QbdEntity::Paycheck, fx::PAYCHECK_DANA);
    assert_eq!(dana.txn_type, TxnType::Paycheck);
    assert_eq!(dana.number.as_deref(), Some("5001"));
    assert_eq!(dana.date, jiff::civil::date(2026, 3, 13));
    assert_eq!(dana.account_id, Some(account_id(&b, "Checking")));
    assert_eq!(
        dana.memo.as_deref(),
        Some("Pay period 2026-03-01 to 2026-03-14")
    );
    let dana_entity = b
        .read(|c| lb_store::entities::by_full_name(c, "Dana Smith"))
        .unwrap()
        .unwrap();
    assert_eq!(dana.entity_id, Some(dana_entity.id));
    // Every row but the bank's is a payroll line; a company item's two rows
    // are one line, in the item's own sense.
    assert!(dana.lines.iter().all(|l| l.kind == LineKind::Payroll));
    assert_eq!(dana.lines.len(), 11);
    let line = |t: &lb_core::Txn, name: &str| {
        let id = item(&b, name).id;
        t.lines
            .iter()
            .find(|l| l.payroll_item_id == Some(id))
            .cloned()
            .unwrap_or_else(|| panic!("no {name} line"))
    };
    assert_eq!(line(&dana, "Salary").amount, m("3000.00"));
    assert_eq!(line(&dana, "Federal Withholding").amount, m("300.00"));
    assert_eq!(line(&dana, "Social Security Company").amount, m("186.00"));
    assert_eq!(line(&dana, "401k Match").amount, m("90.00"));
    assert_eq!(line(&dana, "Health Insurance").amount, m("150.00"));
    // Accounts are kept only where QuickBooks used another than the item's.
    assert!(dana.lines.iter().all(|l| l.account_id.is_none()));
    assert!(dana.lines.iter().all(|l| l.entity_id.is_none()));

    let alex = txn(&b, QbdEntity::Paycheck, fx::PAYCHECK_ALEX);
    let hourly = line(&alex, "Hourly Rate");
    assert_eq!(hourly.quantity, Some("80".parse().unwrap()));
    assert!(hourly.class_id.is_some());
    let overtime = line(&alex, "Overtime Rate");
    assert_eq!(overtime.amount, m("187.50"));
    assert_eq!(
        overtime.account_id,
        Some(account_id(&b, "Payroll Expenses:Overtime"))
    );

    let void = txn(&b, QbdEntity::Paycheck, fx::PAYCHECK_VOID);
    assert!(void.is_void);
    assert!(postings(&b, QbdEntity::Paycheck, fx::PAYCHECK_VOID).is_empty());
}

#[tokio::test]
async fn liability_checks_pay_the_items_down_and_keep_penalties() {
    let base = books();
    run_clean(&base, &source(larkspur()), &SyncOptions::default()).await;
    let (b, src, report) = imported().await;
    let fixtures = src.transport().fixtures();
    let lc = report.entity(QbdEntity::PayrollLiabilityCheck).unwrap();
    assert_eq!((lc.created, lc.failed), (2, 0));
    for id in [fx::LIABILITY_FEDERAL, fx::LIABILITY_STATE] {
        assert_eq!(
            postings(&b, QbdEntity::PayrollLiabilityCheck, id),
            journal(fixtures, QbdEntity::PayrollLiabilityCheck, id),
            "{id}"
        );
    }
    let federal = txn(&b, QbdEntity::PayrollLiabilityCheck, fx::LIABILITY_FEDERAL);
    assert_eq!(federal.txn_type, TxnType::LiabilityCheck);
    let penalty = federal
        .lines
        .iter()
        .find(|l| l.kind == LineKind::Account)
        .expect("the penalty is an expense line");
    assert_eq!(penalty.amount, m("25.00"));
    assert_eq!(penalty.account_id, Some(account_id(&b, "Penalties")));
    assert_eq!(penalty.description.as_deref(), Some("Late deposit penalty"));
    assert_eq!(
        federal
            .lines
            .iter()
            .filter(|l| l.kind == LineKind::Payroll)
            .count(),
        5
    );

    // The month's books, as worked out in the fixtures.
    assert_eq!(
        balance(&b, "Checking") - balance(&base, "Checking"),
        m("-5561.35")
    );
    assert_eq!(balance(&b, "Payroll Liabilities"), m("0.00"));
    assert_eq!(
        balance(&b, "Payroll Liabilities:Health Insurance"),
        m("150.00")
    );
    assert_eq!(balance(&b, "Payroll Liabilities:401k"), m("90.00"));
    assert_eq!(balance(&b, "Payroll Expenses:Wages"), m("5000.00"));
    assert_eq!(balance(&b, "Payroll Expenses:Overtime"), m("187.50"));
    assert_eq!(balance(&b, "Payroll Expenses:Taxes"), m("498.85"));
    assert_eq!(balance(&b, "Payroll Expenses:Benefits"), m("90.00"));
    assert_eq!(balance(&b, "Penalties"), m("25.00"));
}

#[tokio::test]
async fn the_census_counts_paychecks_as_imported() {
    let (_b, src, report) = imported().await;
    assert_eq!(report.census["Paycheck"], 3);
    assert_eq!(report.census["PayrollLiabilityCheck"], 2);
    assert!(
        !report
            .gaps
            .iter()
            .any(|g| g.qbd_type == "Paycheck" || g.qbd_type == "PayrollLiabilityCheck"),
        "{:#?}",
        report.gaps
    );
    assert!(!report.issues.iter().any(|i| i.message.contains("counted")));
    // One report per type, never a per-paycheck fetch.
    let reports = src
        .transport()
        .requests()
        .iter()
        .filter(|r| *r == "GeneralDetailReportQueryRq")
        .count();
    assert_eq!(reports, 2);
}

#[tokio::test]
async fn reimporting_payroll_is_idempotent_and_picks_up_edits_and_deletions() {
    let (b, src, _) = imported().await;
    let fixtures = src.transport().fixtures();
    // Something QuickBooks doesn't send, filled in here.
    let treasury = b
        .read(|c| lb_store::entities::by_full_name(c, "United States Treasury"))
        .unwrap()
        .unwrap();
    let mut fit = item(&b, "Federal Withholding");
    fit.agency_id = Some(treasury.id);
    b.write(&lb_store::Actor::system(), |w| lists::save(w, fit))
        .unwrap();

    let again = run_clean(&b, &src, &SyncOptions::default()).await;
    for e in [
        QbdEntity::PayrollItemWage,
        QbdEntity::Paycheck,
        QbdEntity::PayrollLiabilityCheck,
    ] {
        let r = again.entity(e).unwrap();
        assert_eq!((r.created, r.updated, r.failed), (0, 0, 0), "{e:?}");
        assert!(r.unchanged > 0, "{e:?}");
    }

    // QuickBooks edits a paycheck's memo, renames an item, and deletes a
    // liability check.
    fixtures.update(QbdEntity::Paycheck, fx::PAYCHECK_DANA, |p| {
        p["Memo"] = json!("Pay period 2026-03-01 to 2026-03-15");
    });
    fixtures.update(QbdEntity::PayrollItemNonWage, "80000001-1700000500", |p| {
        p["EditSequence"] = json!("1700000999");
        p["TimeModified"] = json!("2026-04-01T09:00:00-08:00");
        p["IsActive"] = json!("false");
    });
    assert!(fixtures.remove(QbdEntity::PayrollLiabilityCheck, fx::LIABILITY_STATE));
    let options = SyncOptions {
        sweep: true,
        ..SyncOptions::default()
    };
    let r = run_clean(&b, &src, &options).await;
    assert_eq!(r.entity(QbdEntity::Paycheck).unwrap().updated, 1);
    assert_eq!(r.entity(QbdEntity::PayrollItemNonWage).unwrap().updated, 1);
    assert_eq!(
        r.entity(QbdEntity::PayrollLiabilityCheck).unwrap().deleted,
        1
    );
    assert_eq!(
        txn(&b, QbdEntity::Paycheck, fx::PAYCHECK_DANA)
            .memo
            .as_deref(),
        Some("Pay period 2026-03-01 to 2026-03-15")
    );
    let fit = item(&b, "Federal Withholding");
    assert!(!fit.is_active);
    assert_eq!(fit.agency_id, Some(treasury.id), "kept across the update");
    // The state taxes are owed again.
    assert_eq!(balance(&b, "Payroll Liabilities"), m("339.06"));
}

#[tokio::test]
async fn a_paycheck_that_wont_tie_is_reported_not_imported() {
    let f = payroll_fixtures();
    // QuickBooks put the company's Social Security on the 401(k) liability,
    // which isn't the item's liability account: a company item's liability
    // side can't be overridden, so LibreBooks would post elsewhere.
    f.update(QbdEntity::Paycheck, fx::PAYCHECK_DANA, |p| {
        let rows = p["JournalRow"].as_array_mut().unwrap();
        let ss = rows
            .iter_mut()
            .find(|r| r["PayrollItem"] == "Social Security Company" && r.get("Credit").is_some())
            .unwrap();
        ss["Account"] = json!("Payroll Liabilities:401k");
    });
    // And a paycheck names a payroll item QuickBooks didn't list.
    f.update(QbdEntity::Paycheck, fx::PAYCHECK_ALEX, |p| {
        p["JournalRow"][1]["PayrollItem"] = json!("Piecework");
    });
    let src = source(f);
    let b = books();
    let report = run(&b, &src, &SyncOptions::default()).await;
    let pay = report.entity(QbdEntity::Paycheck).unwrap();
    assert_eq!((pay.created, pay.failed), (1, 2), "{}", report.summary());
    let untied = report
        .errors()
        .find(|i| i.qbd_id.as_deref() == Some(fx::PAYCHECK_DANA))
        .unwrap();
    assert!(
        untied
            .message
            .contains("wouldn't post what QuickBooks posted")
            && untied
                .message
                .contains("Payroll Liabilities:401k: QuickBooks -276.00, LibreBooks -90.00"),
        "{}",
        untied.message
    );
    let unknown = report
        .errors()
        .find(|i| i.qbd_id.as_deref() == Some(fx::PAYCHECK_ALEX))
        .unwrap();
    assert!(
        unknown.message.contains("\"Piecework\""),
        "{}",
        unknown.message
    );
    // Neither is in the books.
    let source_id = lb_qbd::sync::bound_source(&b).unwrap().unwrap();
    for id in [fx::PAYCHECK_DANA, fx::PAYCHECK_ALEX] {
        assert!(
            b.read(|c| lb_store::extref::get(c, &source_id, "Paycheck", id))
                .unwrap()
                .is_none()
        );
    }
}

#[tokio::test]
async fn a_dated_run_asks_the_journal_for_its_dates_only() {
    let src = source(payroll_fixtures());
    let options = SyncOptions {
        txn_from: Some(jiff::civil::date(2026, 3, 20)),
        txn_to: Some(jiff::civil::date(2026, 3, 31)),
        ..SyncOptions::default()
    };
    let report = run_clean(&books(), &src, &options).await;
    assert_eq!(report.entity(QbdEntity::Paycheck).unwrap().created, 1);
    assert_eq!(
        report
            .entity(QbdEntity::PayrollLiabilityCheck)
            .unwrap()
            .created,
        2
    );
}

#[tokio::test]
async fn the_bridge_imports_wage_items_and_reports_the_rest() {
    let f = payroll_fixtures();
    let b = books();
    let report = run_clean(&b, &f, &SyncOptions::default()).await;
    assert_eq!(
        report.entity(QbdEntity::PayrollItemWage).unwrap().created,
        4
    );
    assert_eq!(item(&b, "Salary").kind, PayrollItemKind::Wage);
    assert!(report.entity(QbdEntity::Paycheck).is_none());
    for t in ["PayrollItemNonWage", "Paycheck", "PayrollLiabilityCheck"] {
        assert!(report.gaps.iter().any(|g| g.qbd_type == t), "{t}");
    }
}

#[test]
fn the_fake_journal_refuses_what_quickbooks_would() {
    use lb_qbd::testing::fake::responses;
    let fake = FakeQuickBooks::new(payroll_fixtures());
    let doc = |body: &str| {
        format!(
            "<?xml version=\"1.0\"?><?qbxml version=\"13.0\"?><QBXML><QBXMLMsgsRq onError=\"stopOnError\">\
             <GeneralDetailReportQueryRq requestID=\"1\">{body}</GeneralDetailReportQueryRq></QBXMLMsgsRq></QBXML>"
        )
    };
    // Columns before the transaction type filter: out of the schema's order.
    let out_of_order = doc(
        "<GeneralDetailReportType>Journal</GeneralDetailReportType><ReportDateMacro>All</ReportDateMacro>\
         <IncludeColumn>TxnID</IncludeColumn>\
         <ReportTxnTypeFilter><TxnTypeFilter>Paycheck</TxnTypeFilter></ReportTxnTypeFilter>",
    );
    let rs = responses(&fake.answer(&out_of_order));
    assert_eq!(rs[0].status_code, 0x8004_0400, "{}", rs[0].status_message);
    // What the import sends is answered, with one report.
    let ok = lb_qbd::qbxml::request::journal(
        QbdEntity::PayrollLiabilityCheck,
        &lb_qbd::ListQuery::default(),
        2,
    );
    let rs = responses(&fake.answer(&ok.xml));
    assert!(rs[0].is_ok(), "{}", rs[0].status_message);
    assert_eq!(rs[0].records.len(), 1);
    assert_eq!(rs[0].records[0].0, "ReportRet");
}
