//! A month of payroll for the fixture company, as QuickBooks holds it: payroll
//! items (wage and non-wage, QuickBooks' standard tax items among them), two
//! employees (salaried and hourly), two paychecks and a voided one, and two
//! liability checks (one with a late-deposit penalty). The paychecks and
//! liability checks are kept as the Journal report's rows, which is all qbXML
//! can say about them; [`super::FakeQuickBooks`] serves them as that report.
//!
//! The figures were worked out by hand:
//!
//! | | Dana Smith (salary) | Alex Rivera (hourly) |
//! | --- | --- | --- |
//! | Gross | 3,000.00 | 2,000.00 + 187.50 overtime |
//! | Federal withholding | 300.00 | 150.00 |
//! | Social Security (each half) | 186.00 | 135.63 |
//! | Medicare (each half) | 43.50 | 31.72 |
//! | CA withholding / disability | 120.00 / 33.00 | 60.00 / 24.06 |
//! | CA unemployment (company) | 102.00 | |
//! | Health insurance (deduction) | 150.00 | |
//! | 401(k) match (company) | 90.00 | |
//! | **Net pay** | **2,167.50** | **1,786.09** |
//!
//! The federal liability check pays 1,243.70 of taxes plus a 25.00 penalty
//! (1,268.70); the state one pays 339.06. Payroll Liabilities ends at zero;
//! 150.00 health insurance and 90.00 401(k) are still owed; Checking is down
//! 5,561.35. The overtime was posted to `Payroll Expenses:Overtime`, which isn't
//! the overtime item's account (`Payroll Expenses:Wages`): the import keeps it as
//! the line's override.

use serde_json::{Value, json};

use super::FixtureSource;
use crate::entity::QbdEntity;

pub const CHECKING: &str = "80000010-1700000000";
pub const PAYROLL_EXPENSES: &str = "80000024-1700000000";
pub const PAYROLL_LIABILITIES: &str = "800000A0-1700000400";
pub const HEALTH_LIABILITY: &str = "800000A1-1700000400";
pub const K401_LIABILITY: &str = "800000A2-1700000400";
pub const WAGES: &str = "800000A3-1700000400";
pub const OVERTIME: &str = "800000A4-1700000400";
pub const TAXES: &str = "800000A5-1700000400";
pub const BENEFITS: &str = "800000A6-1700000400";
pub const PENALTIES: &str = "800000A7-1700000400";
pub const DIRECT_DEPOSIT_LIABILITY: &str = "800000A8-1700000400";

pub const DANA: &str = "80000050-1700000000";
pub const ALEX: &str = "80000051-1700000400";
pub const TREASURY: &str = "80000043-1700000400";
pub const EDD: &str = "80000044-1700000400";

/// Paychecks and liability checks, by `TxnID`.
pub const PAYCHECK_DANA: &str = "PC-1-1700000500";
pub const PAYCHECK_ALEX: &str = "PC-2-1700000500";
pub const PAYCHECK_VOID: &str = "PC-3-1700000500";
pub const LIABILITY_FEDERAL: &str = "LC-1-1700000500";
pub const LIABILITY_STATE: &str = "LC-2-1700000500";

const MODIFIED: &str = "2026-03-31T12:00:00-08:00";

fn list_record(list_id: &str, name: &str, fields: &Value) -> Value {
    let mut r = json!({
        "ListID": list_id,
        "TimeCreated": "2026-01-02T09:00:00-08:00",
        "TimeModified": MODIFIED,
        "EditSequence": "1700000400",
        "Name": name,
        "IsActive": "true",
    });
    if let (Value::Object(m), Value::Object(f)) = (&mut r, fields) {
        m.extend(f.clone());
    }
    r
}

fn reference(list_id: &str, full_name: &str) -> Value {
    json!({ "ListID": list_id, "FullName": full_name })
}

fn account(list_id: &str, name: &str, parent: Option<(&str, &str)>, fields: &Value) -> Value {
    let full = parent.map_or_else(|| name.to_owned(), |(_, p)| format!("{p}:{name}"));
    let mut extra =
        json!({ "FullName": full, "Sublevel": if parent.is_some() { "1" } else { "0" } });
    if let Some((id, p)) = parent {
        extra["ParentRef"] = reference(id, p);
    }
    if let (Value::Object(m), Value::Object(f)) = (&mut extra, fields) {
        m.extend(f.clone());
    }
    list_record(list_id, name, &extra)
}

fn row(account: &str, item: Option<&str>, debit: Option<&str>, credit: Option<&str>) -> Value {
    let mut r = json!({ "Account": account });
    if let Some(i) = item {
        r["PayrollItem"] = json!(i);
    }
    if let Some(d) = debit {
        r["Debit"] = json!(d);
    }
    if let Some(c) = credit {
        r["Credit"] = json!(c);
    }
    r
}

fn debit(account: &str, item: &str, amount: &str) -> Value {
    row(account, Some(item), Some(amount), None)
}

fn credit(account: &str, item: &str, amount: &str) -> Value {
    row(account, Some(item), None, Some(amount))
}

/// A paycheck or liability check as the Journal report holds it: the header
/// the report shows on the first row, the name and memo every row repeats,
/// and its rows.
fn journal_txn(
    txn_id: &str,
    date: &str,
    number: &str,
    name: &str,
    memo: &str,
    rows: Vec<Value>,
) -> Value {
    json!({
        "TxnID": txn_id,
        "TxnDate": date,
        "RefNumber": number,
        "Name": name,
        "Memo": memo,
        "JournalRow": Value::Array(rows),
    })
}

/// Add the payroll month to `src` (the Larkspur fixtures).
#[allow(clippy::too_many_lines)]
pub fn add_payroll(src: &FixtureSource) {
    let pe = Some((PAYROLL_EXPENSES, "Payroll Expenses"));
    let pl = Some((PAYROLL_LIABILITIES, "Payroll Liabilities"));
    let liability =
        json!({"AccountType": "OtherCurrentLiability", "CashFlowClassification": "Operating"});
    let expense = json!({"AccountType": "Expense", "CashFlowClassification": "None"});
    for a in [
        account(
            PAYROLL_LIABILITIES,
            "Payroll Liabilities",
            None,
            &json!({"AccountType": "OtherCurrentLiability", "SpecialAccountType": "PayrollLiabilities", "CashFlowClassification": "Operating"}),
        ),
        account(HEALTH_LIABILITY, "Health Insurance", pl, &liability),
        account(K401_LIABILITY, "401k", pl, &liability),
        account(WAGES, "Wages", pe, &expense),
        account(OVERTIME, "Overtime", pe, &expense),
        account(TAXES, "Taxes", pe, &expense),
        account(BENEFITS, "Benefits", pe, &expense),
        account(PENALTIES, "Penalties", None, &expense),
        account(
            DIRECT_DEPOSIT_LIABILITY,
            "Direct Deposit Liabilities",
            None,
            &liability,
        ),
    ] {
        src.put(QbdEntity::Account, a);
    }
    src.put(
        QbdEntity::Employee,
        list_record(
            ALEX,
            "Alex Rivera",
            &json!({"FirstName": "Alex", "LastName": "Rivera", "PrintAs": "Alex Rivera", "HiredDate": "2025-06-01"}),
        ),
    );
    src.put(
        QbdEntity::Vendor,
        list_record(
            TREASURY,
            "United States Treasury",
            &json!({"IsTaxAgency": "true"}),
        ),
    );
    src.put(
        QbdEntity::Vendor,
        list_record(
            EDD,
            "Employment Development Department",
            &json!({"IsTaxAgency": "true"}),
        ),
    );

    let wages = reference(WAGES, "Payroll Expenses:Wages");
    for (n, name, wage_type, active) in [
        (1, "Salary", "SalaryRegular", true),
        (2, "Hourly Rate", "HourlyRegular", true),
        (3, "Overtime Rate", "HourlyOvertime", true),
        (4, "Holiday Bonus", "Bonus", false),
    ] {
        let mut r = list_record(
            &format!("8000000{n}-1700000500"),
            name,
            &json!({"WageType": wage_type, "ExpenseAccountRef": wages}),
        );
        r["IsActive"] = json!(if active { "true" } else { "false" });
        src.put(QbdEntity::PayrollItemWage, r);
    }
    let pl_ref = reference(PAYROLL_LIABILITIES, "Payroll Liabilities");
    let taxes = reference(TAXES, "Payroll Expenses:Taxes");
    let employee_tax = json!({"NonWageType": "Tax", "LiabilityAccountRef": pl_ref});
    let company_tax =
        json!({"NonWageType": "Tax", "ExpenseAccountRef": taxes, "LiabilityAccountRef": pl_ref});
    // QuickBooks numbers each list from its own counter, so these ids repeat
    // the wage items'.
    for (n, name, fields) in [
        (1, "Federal Withholding", &employee_tax),
        (2, "Social Security Employee", &employee_tax),
        (3, "Social Security Company", &company_tax),
        (4, "Medicare Employee", &employee_tax),
        (5, "Medicare Company", &company_tax),
        (6, "Medicare Employee Addl Tax", &employee_tax),
        (7, "Federal Unemployment", &company_tax),
        (8, "Advance Earned Income Credit", &employee_tax),
        (9, "CA - Withholding", &employee_tax),
        (10, "CA - Disability Employee", &employee_tax),
        (11, "CA - Unemployment Company", &company_tax),
        (12, "CA - Employment Training Tax", &company_tax),
        (13, "Local Income Tax", &employee_tax),
        (
            14,
            "Health Insurance",
            &json!({"NonWageType": "Deduction", "LiabilityAccountRef": reference(HEALTH_LIABILITY, "Payroll Liabilities:Health Insurance")}),
        ),
        (
            15,
            "401k Match",
            &json!({"NonWageType": "CompanyContribution",
                "ExpenseAccountRef": reference(BENEFITS, "Payroll Expenses:Benefits"),
                "LiabilityAccountRef": reference(K401_LIABILITY, "Payroll Liabilities:401k")}),
        ),
        (
            16,
            "Direct Deposit",
            &json!({"NonWageType": "DirectDeposit", "LiabilityAccountRef": reference(DIRECT_DEPOSIT_LIABILITY, "Direct Deposit Liabilities")}),
        ),
    ] {
        src.put(
            QbdEntity::PayrollItemNonWage,
            list_record(
                &format!("{:08X}-1700000500", 0x8000_0000_u32 + n),
                name,
                fields,
            ),
        );
    }

    let (w, l, t) = (
        "Payroll Expenses:Wages",
        "Payroll Liabilities",
        "Payroll Expenses:Taxes",
    );
    src.put(
        QbdEntity::Paycheck,
        journal_txn(
            PAYCHECK_DANA,
            "2026-03-13",
            "5001",
            "Dana Smith",
            "Pay period 2026-03-01 to 2026-03-14",
            vec![
                row("Checking", None, None, Some("2167.50")),
                debit(w, "Salary", "3000.00"),
                credit(l, "Federal Withholding", "300.00"),
                credit(l, "Social Security Employee", "186.00"),
                debit(t, "Social Security Company", "186.00"),
                credit(l, "Social Security Company", "186.00"),
                credit(l, "Medicare Employee", "43.50"),
                debit(t, "Medicare Company", "43.50"),
                credit(l, "Medicare Company", "43.50"),
                credit(l, "CA - Withholding", "120.00"),
                credit(l, "CA - Disability Employee", "33.00"),
                debit(t, "CA - Unemployment Company", "102.00"),
                credit(l, "CA - Unemployment Company", "102.00"),
                credit(
                    "Payroll Liabilities:Health Insurance",
                    "Health Insurance",
                    "150.00",
                ),
                debit("Payroll Expenses:Benefits", "401k Match", "90.00"),
                credit("Payroll Liabilities:401k", "401k Match", "90.00"),
            ],
        ),
    );
    let mut hourly = debit(w, "Hourly Rate", "2000.00");
    hourly["Quantity"] = json!("80");
    hourly["Class"] = json!("Lab");
    let mut overtime = debit("Payroll Expenses:Overtime", "Overtime Rate", "187.50");
    overtime["Quantity"] = json!("5");
    overtime["Class"] = json!("Lab");
    src.put(
        QbdEntity::Paycheck,
        journal_txn(
            PAYCHECK_ALEX,
            "2026-03-13",
            "5002",
            "Alex Rivera",
            "Pay period 2026-03-01 to 2026-03-14",
            vec![
                row("Checking", None, None, Some("1786.09")),
                hourly,
                overtime,
                credit(l, "Federal Withholding", "150.00"),
                credit(l, "Social Security Employee", "135.63"),
                debit(t, "Social Security Company", "135.63"),
                credit(l, "Social Security Company", "135.63"),
                credit(l, "Medicare Employee", "31.72"),
                debit(t, "Medicare Company", "31.72"),
                credit(l, "Medicare Company", "31.72"),
                credit(l, "CA - Withholding", "60.00"),
                credit(l, "CA - Disability Employee", "24.06"),
            ],
        ),
    );
    src.put(
        QbdEntity::Paycheck,
        journal_txn(
            PAYCHECK_VOID,
            "2026-03-27",
            "5003",
            "Alex Rivera",
            "VOID: printer jam",
            vec![
                row("Checking", None, None, Some("0.00")),
                debit(w, "Hourly Rate", "0.00"),
                credit(l, "Federal Withholding", "0.00"),
            ],
        ),
    );
    let mut penalty = row("Penalties", None, Some("25.00"), None);
    penalty["Memo"] = json!("Late deposit penalty");
    src.put(
        QbdEntity::PayrollLiabilityCheck,
        journal_txn(
            LIABILITY_FEDERAL,
            "2026-03-31",
            "5004",
            "United States Treasury",
            "EIN 00-0000042, Form 941",
            vec![
                row("Checking", None, None, Some("1268.70")),
                debit(l, "Federal Withholding", "450.00"),
                debit(l, "Social Security Employee", "321.63"),
                debit(l, "Social Security Company", "321.63"),
                debit(l, "Medicare Employee", "75.22"),
                debit(l, "Medicare Company", "75.22"),
                penalty,
            ],
        ),
    );
    src.put(
        QbdEntity::PayrollLiabilityCheck,
        journal_txn(
            LIABILITY_STATE,
            "2026-03-31",
            "5005",
            "Employment Development Department",
            "CA EDD, March",
            vec![
                row("Checking", None, None, Some("339.06")),
                debit(l, "CA - Withholding", "180.00"),
                debit(l, "CA - Disability Employee", "57.06"),
                debit(l, "CA - Unemployment Company", "102.00"),
            ],
        ),
    );
}
