//! The Employees & Payroll reports over two months of paychecks for two
//! employees (one salaried, one hourly), a voided paycheck and two liability
//! checks, hand-computed, and tied to the ledger and to what Pay Payroll
//! Liabilities owes.

mod common;

use common::{Co, amt, company, d, req};
use jiff::civil::Date;
use lb_core::{
    AccountId, AccountType, DateMacro, Entity, EntityId, EntityKind, Money, PaidBy, PayrollItem,
    PayrollItemId, PayrollItemKind, Txn, TxnLine, TxnType, WageType,
};
use lb_reports::{Drill, ExportFormat, Report, ReportId, ReportRequest, RowKind, Value};
use lb_store::{Actor, accounts, entities, lists, payroll, txns};
use pretty_assertions::assert_eq;
use rust_decimal::Decimal;

struct Pay {
    co: Co,
    wages: AccountId,
    dana: EntityId,
    lee: EntityId,
    eftps: EntityId,
    insurer: EntityId,
    salary: PayrollItemId,
    hourly: PayrollItemId,
    reimb: PayrollItemId,
    fwh: PayrollItemId,
    sse: PayrollItemId,
    ssc: PayrollItemId,
    ca: PayrollItemId,
    health: PayrollItemId,
    match401k: PayrollItemId,
}

fn setup() -> Pay {
    let co = company(1);
    let supplies = co.supplies;
    let ids =
        co.b.write(&Actor::system(), |w| {
            let acct = |w: &mut lb_store::Writer<'_>, name: &str, t: AccountType| {
                Ok::<_, lb_store::StoreError>(accounts::save(w, accounts::new_account(name, t))?.id)
            };
            let wages = acct(w, "Wages", AccountType::Expense)?;
            let taxes = acct(w, "Payroll Taxes", AccountType::Expense)?;
            let liab = acct(w, "Payroll Liabilities", AccountType::OtherCurrentLiability)?;
            let dana = entities::save(w, Entity::blank(EntityKind::Employee, "Dana Lee"))?.id;
            let lee = entities::save(w, Entity::blank(EntityKind::Employee, "Lee Park"))?.id;
            let eftps = entities::save(w, Entity::blank(EntityKind::Vendor, "EFTPS"))?.id;
            let insurer = entities::save(w, Entity::blank(EntityKind::Vendor, "Health Co"))?.id;
            let mut save = |name: &str,
                            kind: PayrollItemKind,
                            paid_by: PaidBy,
                            expense: Option<AccountId>,
                            agency: EntityId|
             -> lb_store::Result<PayrollItemId> {
                let mut i = PayrollItem::new(name, kind);
                i.paid_by = paid_by;
                i.expense_account_id = expense;
                i.liability_account_id = Some(liab);
                i.agency_id = Some(agency);
                if name == "Hourly Rate" {
                    i.wage_type = Some(WageType::Hourly);
                }
                Ok(lists::save(w, i)?.id)
            };
            use PaidBy::{Company, Employee};
            use PayrollItemKind::{
                Addition, CompanyContribution, Deduction, FederalTax, StateTax, Wage,
            };
            let salary = save("Salary", Wage, Employee, Some(wages), eftps)?;
            let hourly = save("Hourly Rate", Wage, Employee, Some(wages), eftps)?;
            let reimb = save("Reimbursement", Addition, Employee, Some(supplies), eftps)?;
            let fwh = save("Federal Withholding", FederalTax, Employee, None, eftps)?;
            let sse = save(
                "Social Security Employee",
                FederalTax,
                Employee,
                None,
                eftps,
            )?;
            let ssc = save(
                "Social Security Company",
                FederalTax,
                Company,
                Some(taxes),
                eftps,
            )?;
            let ca = save("CA Withholding", StateTax, Employee, None, eftps)?;
            let health = save("Health Insurance", Deduction, Employee, None, insurer)?;
            let match401k = save(
                "401k Match",
                CompanyContribution,
                Company,
                Some(taxes),
                insurer,
            )?;
            Ok((
                wages, dana, lee, eftps, insurer, salary, hourly, reimb, fwh, sse, ssc, ca, health,
                match401k,
            ))
        })
        .unwrap();
    let (wages, dana, lee, eftps, insurer, salary, hourly, reimb, fwh, sse, ssc, ca, health, k) =
        ids;
    Pay {
        co,
        wages,
        dana,
        lee,
        eftps,
        insurer,
        salary,
        hourly,
        reimb,
        fwh,
        sse,
        ssc,
        ca,
        health,
        match401k: k,
    }
}

impl Pay {
    fn paycheck(&self, day: Date, who: EntityId, num: &str, lines: Vec<TxnLine>) -> Txn {
        let mut t = Txn::new(TxnType::Paycheck, day);
        t.account_id = Some(self.co.bank);
        t.entity_id = Some(who);
        t.number = Some(num.into());
        t.period_start = Some(day.checked_sub(jiff::Span::new().days(14)).unwrap());
        t.period_end = Some(day);
        t.lines = lines;
        self.co.save(t)
    }

    fn line(item: PayrollItemId, cents: i64) -> TxnLine {
        TxnLine::payroll(item, Money(cents))
    }

    fn hours(&self, hours: &str, cents: i64) -> TxnLine {
        let mut l = TxnLine::payroll(self.hourly, Money(cents));
        l.quantity = Some(hours.parse().unwrap());
        l.rate = Some(Decimal::from(25));
        l
    }

    /// Dana: salary $2,000 with federal and state withholding, Social Security
    /// both halves, a health deduction and a 401(k) match.
    fn dana(&self, day: Date, num: &str, reimbursed: i64) -> Txn {
        let mut lines = vec![
            Pay::line(self.salary, 200_000),
            Pay::line(self.fwh, 20_000),
            Pay::line(self.sse, 12_400),
            Pay::line(self.ssc, 12_400),
            Pay::line(self.ca, 5_000),
            Pay::line(self.health, 10_000),
            Pay::line(self.match401k, 4_000),
        ];
        if reimbursed != 0 {
            lines.push(Pay::line(self.reimb, reimbursed));
        }
        self.paycheck(day, self.dana, num, lines)
    }

    fn liability_check(
        &self,
        day: Date,
        payee: EntityId,
        num: &str,
        period_end: Date,
        lines: Vec<TxnLine>,
    ) -> Txn {
        let mut t = Txn::new(TxnType::LiabilityCheck, day);
        t.account_id = Some(self.co.bank);
        t.entity_id = Some(payee);
        t.number = Some(num.into());
        t.period_start = Some(Date::new(period_end.year(), period_end.month(), 1).unwrap());
        t.period_end = Some(period_end);
        t.lines = lines;
        self.co.save(t)
    }
}

/// January and February 2026:
/// - Dana: Jan 15 (#1001), Jan 31 (#1002, with a $25 reimbursement), Feb 15
///   (#1003); net $1,526, $1,551, $1,526.
/// - Lee, hourly at $25: Jan 31 (#1004) 40 hours, $1,000 gross, net $838; Feb
///   15 (#1005) 30.5 hours, $762.50, net $640.22; Feb 20 (#1006) voided.
/// - EFTPS, Feb 10 (#2001), for January: federal withholding $480, Social
///   Security $310 each half, and a $15 penalty on an expense line.
/// - Health Co, Mar 5 (#2002), for February: $200 of health deductions.
fn books() -> Pay {
    let p = setup();
    p.dana(d(2026, 1, 15), "1001", 0);
    p.dana(d(2026, 1, 31), "1002", 2_500);
    p.dana(d(2026, 2, 15), "1003", 0);
    p.paycheck(
        d(2026, 1, 31),
        p.lee,
        "1004",
        vec![
            p.hours("40", 100_000),
            Pay::line(p.fwh, 8_000),
            Pay::line(p.sse, 6_200),
            Pay::line(p.ssc, 6_200),
            Pay::line(p.ca, 2_000),
        ],
    );
    p.paycheck(
        d(2026, 2, 15),
        p.lee,
        "1005",
        vec![
            p.hours("30.5", 76_250),
            Pay::line(p.fwh, 6_000),
            Pay::line(p.sse, 4_728),
            Pay::line(p.ssc, 4_728),
            Pay::line(p.ca, 1_500),
        ],
    );
    let void = p.paycheck(
        d(2026, 2, 20),
        p.lee,
        "1006",
        vec![p.hours("10", 25_000), Pay::line(p.fwh, 2_000)],
    );
    p.co.b
        .write(&Actor::system(), |w| txns::void(w, void.id, void.edit_seq))
        .unwrap();
    let mut penalty = TxnLine::account(p.co.supplies, Money(1_500));
    penalty.description = Some("Late deposit penalty".into());
    p.liability_check(
        d(2026, 2, 10),
        p.eftps,
        "2001",
        d(2026, 1, 31),
        vec![
            Pay::line(p.fwh, 48_000),
            Pay::line(p.sse, 31_000),
            Pay::line(p.ssc, 31_000),
            penalty,
        ],
    );
    p.liability_check(
        d(2026, 3, 5),
        p.insurer,
        "2002",
        d(2026, 2, 28),
        vec![Pay::line(p.health, 20_000)],
    );
    p
}

fn jan_feb(id: ReportId) -> ReportRequest {
    req(id, d(2026, 1, 1), d(2026, 2, 28))
}

fn col(r: &Report, label: &str) -> String {
    r.columns
        .iter()
        .find(|c| c.label == label)
        .unwrap_or_else(|| panic!("no column {label}"))
        .id
        .clone()
}

#[test]
fn payroll_summary_by_employee() {
    let p = books();
    let r = p.co.run(&jan_feb(ReportId::PayrollSummary));
    assert_eq!(r.basis, None);
    assert_eq!(r.subtitle, "January through February 2026");
    // Hours and amount under each employee, by name, then TOTAL.
    let heads: Vec<(Option<&str>, &str)> = r
        .columns
        .iter()
        .map(|c| (c.group.as_deref(), c.label.as_str()))
        .collect();
    assert_eq!(
        heads,
        vec![
            (None, ""),
            (Some("Dana Lee"), "Hours"),
            (Some("Dana Lee"), "Amount"),
            (Some("Lee Park"), "Hours"),
            (Some("Lee Park"), "Amount"),
            (Some("TOTAL"), "Hours"),
            (Some("TOTAL"), "Amount"),
        ]
    );
    assert_eq!(amt(&r, "Salary", "e0"), 600_000);
    assert_eq!(amt(&r, "Hourly Rate", "e1"), 176_250);
    let hours = r.column_index("h1").unwrap();
    assert_eq!(
        r.row("Hourly Rate").unwrap().cells[hours].value,
        Value::Number("70.5".into())
    );
    let total_hours = r.column_index("hours").unwrap();
    assert_eq!(
        r.row("Total Gross Pay").unwrap().cells[total_hours].value,
        Value::Number("70.5".into())
    );
    assert_eq!(amt(&r, "Reimbursement", "e0"), 2_500);
    assert_eq!(amt(&r, "Total Gross Pay", "e0"), 602_500);
    assert_eq!(amt(&r, "Total Gross Pay", "total"), 778_750);
    // Withholdings are negative; the voided paycheck is nowhere.
    assert_eq!(amt(&r, "Federal Withholding", "e0"), -60_000);
    assert_eq!(amt(&r, "Federal Withholding", "e1"), -14_000);
    assert_eq!(amt(&r, "Social Security Employee", "e1"), -10_928);
    assert_eq!(amt(&r, "CA Withholding", "total"), -18_500);
    assert_eq!(amt(&r, "Total Taxes Withheld", "e0"), -112_200);
    assert_eq!(amt(&r, "Total Taxes Withheld", "e1"), -28_428);
    assert_eq!(amt(&r, "Health Insurance", "e0"), -30_000);
    assert_eq!(amt(&r, "Total Deductions from Net Pay", "total"), -30_000);
    assert_eq!(amt(&r, "Net Pay", "e0"), 460_300);
    assert_eq!(amt(&r, "Net Pay", "e1"), 147_822);
    assert_eq!(amt(&r, "Net Pay", "total"), 608_122);
    assert_eq!(amt(&r, "Social Security Company", "e1"), 10_928);
    assert_eq!(amt(&r, "401k Match", "e0"), 12_000);
    assert_eq!(
        amt(&r, "Total Employer Taxes and Contributions", "total"),
        60_128
    );
    // Sections in QBD's order.
    let labels: Vec<&str> = r.rows.iter().filter_map(|x| x.label()).collect();
    let at = |l: &str| labels.iter().position(|x| *x == l).unwrap();
    assert!(at("Gross Pay") < at("Hourly Rate"));
    assert!(at("Salary") < at("Reimbursement"));
    assert!(at("Federal Withholding") < at("CA Withholding"));
    assert!(at("Total Deductions from Net Pay") < at("Net Pay"));
    assert!(at("Net Pay") < at("Employer Taxes and Contributions"));
    assert!(at("Social Security Company") < at("401k Match"));
    // An employee's amount drills to their paychecks.
    let salary = r.row("Salary").unwrap();
    let Some(Drill::Report { request }) = &salary.cells[r.column_index("e0").unwrap()].drill else {
        panic!("no drill on Dana's salary")
    };
    assert_eq!(request.report, ReportId::PayrollDetail);
    assert_eq!(request.filters.names, vec![p.dana]);

    // Filtered to one employee: their column only, no hours columns without hours.
    let mut only = jan_feb(ReportId::PayrollSummary);
    only.filters.names = vec![p.dana];
    let r = p.co.run(&only);
    let labels: Vec<&str> = r.columns.iter().map(|c| c.label.as_str()).collect();
    assert_eq!(labels, vec!["", "Dana Lee", "TOTAL"]);
    assert_eq!(amt(&r, "Net Pay", "total"), 460_300);
}

#[test]
fn payroll_totals_tie_to_the_ledger() {
    let p = books();
    let r = p.co.run(&jan_feb(ReportId::PayrollSummary));
    // Net pay is what the paychecks took out of the bank.
    let bank: i64 =
        p.co.b
            .read(|c| {
                Ok(c.query_row(
                    "SELECT COALESCE(SUM(p.amount), 0) FROM posting p JOIN txn t ON t.id = p.txn_id
                 WHERE p.account_id = ?1 AND t.txn_type = 'Paycheck' AND t.is_void = 0",
                    [p.co.bank.to_string()],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
    assert_eq!(-bank, amt(&r, "Net Pay", "total"));
    // Gross wages are the wage expense account (the reimbursement went to
    // Supplies).
    let pl = p.co.run(&jan_feb(ReportId::ProfitAndLoss));
    assert_eq!(
        amt(&pl, "Wages", "c0"),
        amt(&r, "Total Gross Pay", "total") - amt(&r, "Reimbursement", "total")
    );
    assert_eq!(amt(&pl, "Wages", "c0"), 776_250);
    let _ = p.wages;
}

#[test]
fn payroll_detail_lists_each_line_by_employee_and_payee() {
    let p = books();
    let r = p.co.run(&jan_feb(ReportId::PayrollDetail));
    let labels: Vec<&str> = r.columns.iter().map(|c| c.label.as_str()).collect();
    assert_eq!(
        labels,
        vec![
            "",
            "Date",
            "Num",
            "Type",
            "Pay Period",
            "Payroll Item",
            "Qty",
            "Rate",
            "Amount"
        ]
    );
    let heads: Vec<&str> = r
        .rows
        .iter()
        .filter(|x| x.kind == RowKind::Header)
        .filter_map(|x| x.label())
        .collect();
    // Employees first, then the payees of liability checks dated in the
    // range (Health Co's is dated in March).
    assert_eq!(heads, vec!["Dana Lee", "Lee Park", "EFTPS"]);
    // Net pay plus the employer's items.
    assert_eq!(amt(&r, "Total Dana Lee", "amount"), 460_300 + 49_200);
    assert_eq!(amt(&r, "Total Lee Park", "amount"), 147_822 + 10_928);
    // Payroll lines only: the penalty is on an expense line.
    assert_eq!(amt(&r, "Total EFTPS", "amount"), 110_000);
    let num = r.column_index("num").unwrap();
    let qty = r.column_index("qty").unwrap();
    let rate = r.column_index("rate").unwrap();
    let data: Vec<_> = r.rows.iter().filter(|x| x.kind == RowKind::Data).collect();
    // 7 + 8 + 7 lines for Dana, 5 + 5 for Lee, 3 on the liability check.
    assert_eq!(data.len(), 22 + 10 + 3);
    assert!(!data.iter().any(|x| x.cells[num].as_text() == Some("1006")));
    let hourly = data
        .iter()
        .find(|x| x.cells[num].as_text() == Some("1005") && x.cells[qty] != lb_reports::Cell::EMPTY)
        .unwrap();
    assert_eq!(hourly.cells[qty].value, Value::Number("30.5".into()));
    assert_eq!(hourly.cells[rate].value, Value::Number("25".into()));
    assert!(
        data.iter()
            .all(|x| matches!(x.drill, Some(Drill::Txn { .. })))
    );
    let period = r.column_index("period").unwrap();
    assert_eq!(hourly.cells[period].as_text(), Some("Feb 1 - 15, 26"));

    // Paychecks only.
    let mut only = jan_feb(ReportId::PayrollDetail);
    only.filters.txn_types = vec![TxnType::Paycheck];
    let r = p.co.run(&only);
    assert!(r.row("EFTPS").is_none());
    assert!(r.row("Dana Lee").is_some());
}

#[test]
fn liability_balances_by_month_agree_with_pay_liabilities() {
    let p = books();
    let r = p.co.run(&jan_feb(ReportId::PayrollLiabilityBalances));
    let labels: Vec<&str> = r.columns.iter().map(|c| c.label.as_str()).collect();
    assert_eq!(labels, vec!["", "Jan 26", "Feb 26", "BALANCE"]);
    // January's federal taxes were paid by the February 10 check for January.
    assert_eq!(amt(&r, "Federal Withholding", "m0"), 0);
    assert_eq!(amt(&r, "Federal Withholding", "m1"), 26_000);
    assert_eq!(amt(&r, "Social Security Company", "m1"), 17_128);
    assert_eq!(amt(&r, "Total Federal Taxes", "balance"), 60_256);
    assert_eq!(amt(&r, "CA Withholding", "m0"), 12_000);
    assert_eq!(amt(&r, "Total State Taxes", "balance"), 18_500);
    // Health Co's March check pays for February, so counts in February.
    assert_eq!(amt(&r, "Health Insurance", "m0"), 20_000);
    assert_eq!(amt(&r, "Health Insurance", "m1"), -10_000);
    assert_eq!(amt(&r, "Total Deductions", "balance"), 10_000);
    assert_eq!(amt(&r, "Total Company Contributions", "balance"), 12_000);
    assert_eq!(amt(&r, "TOTAL", "balance"), 100_756);
    let heads: Vec<&str> = r
        .rows
        .iter()
        .filter(|x| x.kind == RowKind::Header)
        .filter_map(|x| x.label())
        .collect();
    assert_eq!(
        heads,
        vec![
            "Federal Taxes",
            "State Taxes",
            "Deductions",
            "Company Contributions"
        ]
    );
    // Wages owe no one.
    assert!(r.row("Salary").is_none());

    // The same numbers as Pay Payroll Liabilities, whatever the range.
    let items: Vec<PayrollItem> = p.co.b.read(|c| lists::list(c, true)).unwrap();
    let ranges = [
        (Some(d(2026, 1, 1)), Some(d(2026, 2, 28))),
        (Some(d(2026, 1, 1)), Some(d(2026, 1, 31))),
        (Some(d(2026, 2, 1)), Some(d(2026, 3, 31))),
        (None, None),
    ];
    for (from, to) in ranges {
        let mut rq = ReportRequest::new(ReportId::PayrollLiabilityBalances).today(d(2026, 3, 10));
        if from.is_none() && to.is_none() {
            rq.date_macro = Some(DateMacro::All);
        } else {
            rq = rq.range(from, to);
        }
        let rep = p.co.run(&rq);
        let owed = p.co.b.read(|c| payroll::liabilities(c, from, to)).unwrap();
        let mut total = 0;
        for b in &owed {
            let name = &items
                .iter()
                .find(|i| i.id == b.payroll_item_id)
                .unwrap()
                .name;
            assert_eq!(
                amt(&rep, name, "balance"),
                b.balance.0,
                "{name} {from:?}..{to:?}"
            );
            total += b.balance.0;
        }
        let shown = rep.rows.iter().filter(|x| x.kind == RowKind::Data).count();
        assert_eq!(shown, owed.len(), "{from:?}..{to:?}");
        assert_eq!(amt(&rep, "TOTAL", "balance"), total, "{from:?}..{to:?}");
    }
}

#[test]
fn employee_earnings_summary() {
    let p = books();
    let r = p.co.run(&jan_feb(ReportId::EmployeeEarningsSummary));
    let labels: Vec<&str> = r.columns.iter().map(|c| c.label.as_str()).collect();
    assert_eq!(
        labels,
        vec![
            "",
            "Hourly Rate",
            "Salary",
            "Reimbursement",
            "Gross Pay",
            "Federal Withholding",
            "Social Security Employee",
            "CA Withholding",
            "Health Insurance",
            "Net Pay",
            "Social Security Company",
            "401k Match",
        ]
    );
    let rows: Vec<&str> = r.rows.iter().filter_map(|x| x.label()).collect();
    assert_eq!(rows, vec!["Dana Lee", "Lee Park", "TOTAL"]);
    assert_eq!(amt(&r, "Dana Lee", &col(&r, "Salary")), 600_000);
    assert_eq!(amt(&r, "Dana Lee", "gross"), 602_500);
    assert_eq!(
        amt(&r, "Dana Lee", &col(&r, "Federal Withholding")),
        -60_000
    );
    assert_eq!(amt(&r, "Dana Lee", "net"), 460_300);
    assert_eq!(amt(&r, "Dana Lee", &col(&r, "401k Match")), 12_000);
    assert_eq!(amt(&r, "Lee Park", &col(&r, "Hourly Rate")), 176_250);
    assert_eq!(amt(&r, "Lee Park", &col(&r, "Health Insurance")), 0);
    assert_eq!(amt(&r, "Lee Park", "net"), 147_822);
    assert_eq!(amt(&r, "TOTAL", "gross"), 778_750);
    assert_eq!(amt(&r, "TOTAL", "net"), 608_122);
    assert_eq!(
        amt(&r, "TOTAL", &col(&r, "Social Security Company")),
        37_200 + 10_928
    );
    assert!(matches!(
        r.row("Lee Park").unwrap().drill,
        Some(Drill::Name { entity_id }) if entity_id == p.lee
    ));
}

#[test]
fn payroll_reports_default_to_this_calendar_year() {
    let p = books();
    let rq = ReportRequest::new(ReportId::PayrollSummary).today(d(2026, 3, 10));
    let r = p.co.run(&rq);
    assert_eq!(r.subtitle, "January 1 through March 10, 2026");
    assert_eq!(amt(&r, "Net Pay", "total"), 608_122);
    // A fiscal year starting in April changes nothing: payroll is by calendar year.
    let empty = company(4);
    for id in [
        ReportId::PayrollSummary,
        ReportId::PayrollDetail,
        ReportId::PayrollLiabilityBalances,
        ReportId::EmployeeEarningsSummary,
    ] {
        let r = empty.run(&ReportRequest::new(id).today(d(2026, 3, 10)));
        assert_eq!(r.subtitle, "January 1 through March 10, 2026", "{id:?}");
    }
}

#[test]
fn payroll_reports_have_a_consistent_shape_and_export() {
    let p = books();
    for id in [
        ReportId::PayrollSummary,
        ReportId::PayrollDetail,
        ReportId::PayrollLiabilityBalances,
        ReportId::EmployeeEarningsSummary,
    ] {
        for show_zero_rows in [false, true] {
            let mut rq = jan_feb(id);
            rq.show_zero_rows = show_zero_rows;
            let r = p.co.run(&rq);
            for row in &r.rows {
                assert_eq!(row.cells.len(), r.columns.len(), "{id:?} {:?}", row.label());
            }
            let back: Report = serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
            assert_eq!(back, r);
            for format in [ExportFormat::Csv, ExportFormat::Xlsx, ExportFormat::Pdf] {
                let bytes = lb_reports::export(&r, format).unwrap();
                assert!(!bytes.is_empty(), "{id:?} as {format:?}");
            }
        }
    }
}
