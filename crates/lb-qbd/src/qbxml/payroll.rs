//! Payroll items: qbXML's `PayrollItemWageRet` and `PayrollItemNonWageRet` into
//! [`lb_core::PayrollItem`].
//!
//! qbXML says less about a payroll item than QuickBooks' own window does:
//!
//! - A wage item has its `WageType` and expense account. That's all LibreBooks
//!   needs from it.
//! - A non-wage item has a `NonWageType` (`Addition`, `CompanyContribution`,
//!   `Deduction`, `DirectDeposit`, `Tax`) and its expense and liability
//!   accounts, but no "paid by", no agency, no tax, and no rate or limit. So a
//!   `Tax` item with an expense account is taken to be the company's (it costs
//!   the company something), and one without to be withheld from the employee.
//!   Which tax it is comes from its name: QuickBooks gives its standard tax
//!   items fixed names ("Federal Withholding", "Social Security Company",
//!   "CA - Unemployment Company"…), which [`tax_from_name`] recognises; any other
//!   name is an Other Tax of an Other type, with a note. A company that renamed
//!   its tax items can correct them in LibreBooks; the import keeps what
//!   QuickBooks doesn't send (agency, rates, limits) across re-imports.
//! - `DirectDeposit` items have no LibreBooks equivalent yet: they are skipped
//!   and reported, never dropped silently.

use lb_core::{PaidBy, PayrollItem, PayrollItemKind, TaxType, WageType};
use serde_json::Value;

use super::lists::{BOOKKEEPING, unmapped};
use super::record::Record;
use super::{ListImport, NormaliseError, Resolver, require};
use crate::entity::QbdEntity;

/// The two-letter codes QuickBooks puts in front of a state's payroll tax items
/// (`CA - Withholding`): the states, DC and Puerto Rico.
const STATE_CODES: [&str; 52] = [
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID", "IL", "IN", "IA",
    "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM",
    "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA",
    "WV", "WI", "WY", "PR",
];

/// What follows a state code and a dash (`CA - Withholding` → `Withholding`).
fn after_state_code(name: &str) -> Option<&str> {
    let name = name.trim_start();
    let code = name.get(..2)?;
    if !STATE_CODES.contains(&code) {
        return None;
    }
    let rest = name[2..].trim_start().strip_prefix('-')?;
    Some(rest.trim())
}

/// Which tax a QuickBooks tax item is, from its name, and whether it was
/// recognised at all. Conservative: only QuickBooks' standard names (federal
/// ones by how they start; state ones by their two-letter prefix); anything
/// else is an Other Tax of type Other.
pub fn tax_from_name(name: &str) -> (PayrollItemKind, TaxType, bool) {
    let lower = name.trim().to_ascii_lowercase();
    let federal = |t| (PayrollItemKind::FederalTax, t, true);
    if lower.starts_with("federal withholding") {
        return federal(TaxType::FederalWithholding);
    }
    if lower.starts_with("federal unemployment") {
        return federal(TaxType::FederalUnemployment);
    }
    if lower.starts_with("social security") {
        return federal(TaxType::SocialSecurity);
    }
    if lower.starts_with("medicare") {
        return federal(if lower.contains("addl") || lower.contains("additional") {
            TaxType::AdditionalMedicare
        } else {
            TaxType::Medicare
        });
    }
    if lower.starts_with("advance earned income credit") {
        return federal(TaxType::Other);
    }
    if let Some(rest) = after_state_code(name) {
        let rest = rest.to_ascii_lowercase();
        let t = if rest.contains("withholding") || rest.contains("income tax") {
            TaxType::StateWithholding
        } else if rest.contains("unemployment") {
            TaxType::StateUnemployment
        } else if rest.contains("disability") {
            TaxType::StateDisability
        } else {
            TaxType::Other
        };
        return (PayrollItemKind::StateTax, t, true);
    }
    (PayrollItemKind::OtherTax, TaxType::Other, false)
}

/// qbXML's `WageType`.
pub fn wage_type(s: &str) -> Option<WageType> {
    Some(match s {
        "Bonus" => WageType::Bonus,
        "Commission" => WageType::Commission,
        "HourlyOvertime" => WageType::HourlyOvertime,
        "HourlyRegular" => WageType::Hourly,
        "HourlySick" => WageType::HourlySick,
        "HourlyVacation" => WageType::HourlyVacation,
        "SalaryRegular" => WageType::Salary,
        "SalarySick" => WageType::SalarySick,
        "SalaryVacation" => WageType::SalaryVacation,
        _ => return None,
    })
}

/// A `PayrollItemWageRet` or `PayrollItemNonWageRet`.
pub fn payroll_item(
    entity: QbdEntity,
    v: &Value,
    res: &mut dyn Resolver,
) -> Result<ListImport<PayrollItem>, NormaliseError> {
    let mut r = Record::new(entity.name(), v)?;
    r.ignore(BOOKKEEPING);
    let name = r.required_text("Name")?;
    let mut notes = Vec::new();
    let mut item = match entity {
        QbdEntity::PayrollItemWage => {
            let mut item = PayrollItem::new(&name, PayrollItemKind::Wage);
            let raw = r.text("WageType");
            item.wage_type = match raw.as_deref().map(|s| (s, wage_type(s))) {
                Some((_, Some(t))) => Some(t),
                Some((s, None)) => {
                    notes.push(format!(
                        "its wage type {s:?} isn't one LibreBooks knows, so it is a salary item"
                    ));
                    Some(WageType::Salary)
                }
                None => Some(WageType::Salary),
            };
            item
        }
        QbdEntity::PayrollItemNonWage => {
            let raw = r.required_text("NonWageType")?;
            match raw.as_str() {
                "Addition" => PayrollItem::new(&name, PayrollItemKind::Addition),
                "CompanyContribution" => {
                    PayrollItem::new(&name, PayrollItemKind::CompanyContribution)
                }
                "Deduction" => PayrollItem::new(&name, PayrollItemKind::Deduction),
                "Tax" => {
                    let (kind, tax, recognised) = tax_from_name(&name);
                    if !recognised {
                        notes.push(
                            "QuickBooks doesn't say which tax a tax item is, and its name isn't one of QuickBooks' standard ones, so it is an Other Tax".into(),
                        );
                    }
                    let mut item = PayrollItem::new(&name, kind);
                    item.tax_type = Some(tax);
                    // qbXML has no "paid by": an item that costs the company
                    // something has an expense account.
                    item.paid_by = if r.has("ExpenseAccountRef") {
                        PaidBy::Company
                    } else {
                        PaidBy::Employee
                    };
                    item
                }
                "DirectDeposit" => {
                    return Err(NormaliseError::Unsupported(
                        "it is a direct deposit item, which LibreBooks has no payroll item for yet"
                            .into(),
                    ));
                }
                other => {
                    return Err(NormaliseError::Unsupported(format!(
                        "its non-wage type {other:?} isn't one LibreBooks knows"
                    )));
                }
            }
        }
        other => {
            return Err(NormaliseError::Unsupported(format!(
                "{} isn't a payroll item list",
                other.name()
            )));
        }
    };
    item.is_active = r.bool("IsActive")?.unwrap_or(true);
    if let Some(a) = r.reference("ExpenseAccountRef") {
        item.expense_account_id = Some(require("expense account", &a, res.account(&a))?);
    }
    if let Some(a) = r.reference("LiabilityAccountRef") {
        item.liability_account_id = Some(require("liability account", &a, res.account(&a))?);
    }
    let had = (item.expense_account_id, item.liability_account_id);
    let item = item.normalised();
    if had.0.is_some() && item.expense_account_id.is_none() {
        notes.push(format!(
            "its expense account was left out: a {} item doesn't post to one",
            item.kind.label().to_lowercase()
        ));
    }
    if had.1.is_some() && item.liability_account_id.is_none() {
        notes.push(format!(
            "its liability account was left out: a {} item doesn't post to one",
            item.kind.label().to_lowercase()
        ));
    }
    let mut out = Vec::new();
    unmapped(&r, &mut out);
    Ok(ListImport {
        record: item,
        unmapped: out,
        notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn quickbooks_standard_tax_names() {
        use PayrollItemKind::{FederalTax as F, OtherTax as O, StateTax as S};
        for (name, kind, tax, known) in [
            ("Federal Withholding", F, TaxType::FederalWithholding, true),
            ("Social Security Company", F, TaxType::SocialSecurity, true),
            ("Social Security Employee", F, TaxType::SocialSecurity, true),
            ("Medicare Company", F, TaxType::Medicare, true),
            ("Medicare Employee", F, TaxType::Medicare, true),
            (
                "Medicare Employee Addl Tax",
                F,
                TaxType::AdditionalMedicare,
                true,
            ),
            (
                "Federal Unemployment",
                F,
                TaxType::FederalUnemployment,
                true,
            ),
            ("Advance Earned Income Credit", F, TaxType::Other, true),
            ("CA - Withholding", S, TaxType::StateWithholding, true),
            (
                "CA - Unemployment Company",
                S,
                TaxType::StateUnemployment,
                true,
            ),
            (
                "CA - Disability Employee",
                S,
                TaxType::StateDisability,
                true,
            ),
            ("CA - Employment Training Tax", S, TaxType::Other, true),
            ("NY-Income Tax", S, TaxType::StateWithholding, true),
            // Not a state code, not a standard name.
            ("ZZ - Withholding", O, TaxType::Other, false),
            ("Local Income Tax", O, TaxType::Other, false),
            ("Yonkers City Tax", O, TaxType::Other, false),
            ("Withholding", O, TaxType::Other, false),
        ] {
            assert_eq!(tax_from_name(name), (kind, tax, known), "{name}");
        }
    }

    #[test]
    fn wage_types_map() {
        assert_eq!(wage_type("HourlyRegular"), Some(WageType::Hourly));
        assert_eq!(wage_type("SalaryRegular"), Some(WageType::Salary));
        assert_eq!(wage_type("HourlyOvertime"), Some(WageType::HourlyOvertime));
        assert_eq!(wage_type("Bonus"), Some(WageType::Bonus));
        assert_eq!(wage_type("Piecework"), None);
    }
}
