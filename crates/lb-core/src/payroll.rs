//! Payroll items: QBD's Payroll Item List.
//!
//! A paycheck is a list of payroll items with amounts: what the employee earned
//! (wages, additions), what was withheld from it (deductions, the employee's
//! taxes), and what the company owes on top (its contributions and taxes). Each
//! item says which accounts it posts to and, for anything owed to someone else,
//! who that is (the agency, a vendor). [`crate::posting`] turns a paycheck's
//! payroll lines into postings from these; liability checks pay the items'
//! liability accounts down.
//!
//! Step one of payroll (`plans/payroll.md`) records amounts entered by hand or
//! imported; nothing here calculates a tax. `default_rate` and `annual_limit`
//! are what QBD keeps on an item, kept so forms can fill amounts in and a later
//! calculation engine has them.

use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::{AccountId, EntityId, PayrollItemId};
use crate::money::Money;

/// QBD's payroll item types.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum PayrollItemKind {
    /// Salary, hourly, overtime, sick, vacation, bonus, commission.
    Wage,
    /// Paid to the employee beyond wages (reimbursements, tips, allowances).
    Addition,
    /// Withheld from the employee's pay and owed to someone (health insurance
    /// premiums, retirement deferrals, garnishments).
    Deduction,
    /// Paid by the company on the employee's behalf (a 401(k) match, health
    /// premiums the company covers).
    CompanyContribution,
    /// Federal withholding, Social Security, Medicare, federal unemployment.
    FederalTax,
    /// State withholding, unemployment, disability.
    StateTax,
    /// Local and other taxes.
    OtherTax,
}

impl PayrollItemKind {
    pub const ALL: [PayrollItemKind; 7] = [
        PayrollItemKind::Wage,
        PayrollItemKind::Addition,
        PayrollItemKind::Deduction,
        PayrollItemKind::CompanyContribution,
        PayrollItemKind::FederalTax,
        PayrollItemKind::StateTax,
        PayrollItemKind::OtherTax,
    ];

    pub const fn is_tax(self) -> bool {
        matches!(
            self,
            PayrollItemKind::FederalTax | PayrollItemKind::StateTax | PayrollItemKind::OtherTax
        )
    }

    /// As QBD's Payroll Item List shows it in its Type column.
    pub const fn label(self) -> &'static str {
        match self {
            PayrollItemKind::Wage => "Wage",
            PayrollItemKind::Addition => "Addition",
            PayrollItemKind::Deduction => "Deduction",
            PayrollItemKind::CompanyContribution => "Company Contribution",
            PayrollItemKind::FederalTax => "Federal Tax",
            PayrollItemKind::StateTax => "State Tax",
            PayrollItemKind::OtherTax => "Other Tax",
        }
    }
}

/// What kind of wage a wage item pays (QBD's `WageType`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum WageType {
    Salary,
    SalarySick,
    SalaryVacation,
    Hourly,
    HourlyOvertime,
    HourlySick,
    HourlyVacation,
    Bonus,
    Commission,
}

impl WageType {
    /// Paid by the hour, so a paycheck line has hours and a rate.
    pub const fn is_hourly(self) -> bool {
        matches!(
            self,
            WageType::Hourly
                | WageType::HourlyOvertime
                | WageType::HourlySick
                | WageType::HourlyVacation
        )
    }
}

/// Which tax a tax item is, for the reports' grouping and a later calculation
/// engine. `Other` for anything not named here.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum TaxType {
    FederalWithholding,
    SocialSecurity,
    Medicare,
    AdditionalMedicare,
    FederalUnemployment,
    StateWithholding,
    StateUnemployment,
    StateDisability,
    LocalIncome,
    Other,
}

/// Who bears a tax (or, for the other kinds, what [`PayrollItemKind`] implies).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum PaidBy {
    /// Withheld from the employee's pay.
    Employee,
    /// An expense of the company, on top of pay.
    Company,
}

/// How a payroll item's amount moves money, derived from its kind and who pays.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum PayrollEffect {
    /// Paid to the employee: debit expense, adds to net pay (wages, additions).
    Earning,
    /// Withheld from pay and owed: credit liability, subtracts from net pay
    /// (deductions, the employee's taxes).
    Withholding,
    /// Owed by the company on top of pay: debit expense, credit liability,
    /// net pay unchanged (company contributions and taxes).
    CompanyExpense,
}

/// An entry in the Payroll Item List.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PayrollItem {
    pub id: PayrollItemId,
    pub name: String,
    pub kind: PayrollItemKind,
    /// Wage items only.
    pub wage_type: Option<WageType>,
    /// Tax items only.
    pub tax_type: Option<TaxType>,
    /// Who bears it. Meaningful for taxes; for the other kinds it follows the
    /// kind (wages, additions and deductions are the employee's, contributions
    /// the company's) and is kept that way by [`PayrollItem::normalised`].
    pub paid_by: PaidBy,
    /// Where an earning or a company expense is debited.
    pub expense_account_id: Option<AccountId>,
    /// Where a withholding or company expense is owed until paid.
    pub liability_account_id: Option<AccountId>,
    /// Who it is paid to: a tax agency, an insurer, a retirement plan (a vendor).
    pub agency_id: Option<EntityId>,
    /// The company's account number with the agency, printed on liability checks.
    pub agency_account_number: Option<String>,
    /// An hourly rate, an amount per paycheck, or a percent of gross pay
    /// (`rate_is_percent`). Fills in the paycheck line; always editable.
    #[ts(type = "string | null")]
    pub default_rate: Option<Decimal>,
    pub rate_is_percent: bool,
    /// The most taken in a calendar year (QBD's "Limit"), not enforced in step one.
    pub annual_limit: Option<Money>,
    /// The tax form line it reports on (W-2 box, 941 line), free text for now.
    pub tax_tracking: Option<String>,
    pub is_active: bool,
    #[ts(type = "number")]
    pub edit_seq: i64,
}

impl PayrollItem {
    /// A new, active item of a kind, with QBD's defaults for it.
    pub fn new(name: &str, kind: PayrollItemKind) -> PayrollItem {
        PayrollItem {
            id: PayrollItemId::new(),
            name: name.to_owned(),
            kind,
            wage_type: (kind == PayrollItemKind::Wage).then_some(WageType::Salary),
            tax_type: kind.is_tax().then_some(TaxType::Other),
            paid_by: match kind {
                PayrollItemKind::CompanyContribution => PaidBy::Company,
                _ => PaidBy::Employee,
            },
            expense_account_id: None,
            liability_account_id: None,
            agency_id: None,
            agency_account_number: None,
            default_rate: None,
            rate_is_percent: false,
            annual_limit: None,
            tax_tracking: None,
            is_active: true,
            edit_seq: 0,
        }
    }

    /// How its amount on a paycheck posts and counts toward net pay.
    pub const fn effect(&self) -> PayrollEffect {
        match self.kind {
            PayrollItemKind::Wage | PayrollItemKind::Addition => PayrollEffect::Earning,
            PayrollItemKind::Deduction => PayrollEffect::Withholding,
            PayrollItemKind::CompanyContribution => PayrollEffect::CompanyExpense,
            PayrollItemKind::FederalTax | PayrollItemKind::StateTax | PayrollItemKind::OtherTax => {
                match self.paid_by {
                    PaidBy::Employee => PayrollEffect::Withholding,
                    PaidBy::Company => PayrollEffect::CompanyExpense,
                }
            }
        }
    }

    /// Whether amounts of this item are owed to someone until a liability check
    /// pays them.
    pub const fn is_liability(&self) -> bool {
        !matches!(self.effect(), PayrollEffect::Earning)
    }

    /// The fields that don't apply to its kind cleared, and `paid_by` made to
    /// agree with a kind that implies it. The store saves items this way.
    #[must_use]
    pub fn normalised(mut self) -> PayrollItem {
        if self.kind != PayrollItemKind::Wage {
            self.wage_type = None;
        } else if self.wage_type.is_none() {
            self.wage_type = Some(WageType::Salary);
        }
        if self.kind.is_tax() {
            self.tax_type.get_or_insert(TaxType::Other);
        } else {
            self.tax_type = None;
        }
        match self.kind {
            PayrollItemKind::Wage | PayrollItemKind::Addition | PayrollItemKind::Deduction => {
                self.paid_by = PaidBy::Employee;
            }
            PayrollItemKind::CompanyContribution => self.paid_by = PaidBy::Company,
            _ => {}
        }
        if self.effect() == PayrollEffect::Earning {
            self.liability_account_id = None;
            self.agency_id = None;
            self.agency_account_number = None;
        }
        if self.effect() == PayrollEffect::Withholding {
            self.expense_account_id = None;
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn effects_follow_kind_and_who_pays() {
        let wage = PayrollItem::new("Salary", PayrollItemKind::Wage);
        assert_eq!(wage.effect(), PayrollEffect::Earning);
        assert!(!wage.is_liability());
        let mut fit = PayrollItem::new("Federal Withholding", PayrollItemKind::FederalTax);
        assert_eq!(fit.effect(), PayrollEffect::Withholding);
        fit.paid_by = PaidBy::Company;
        assert_eq!(fit.effect(), PayrollEffect::CompanyExpense);
        let k = PayrollItem::new("401(k) match", PayrollItemKind::CompanyContribution);
        assert_eq!(k.effect(), PayrollEffect::CompanyExpense);
        assert!(k.is_liability());
        let d = PayrollItem::new("Health", PayrollItemKind::Deduction);
        assert_eq!(d.effect(), PayrollEffect::Withholding);
    }

    #[test]
    fn normalising_clears_what_the_kind_does_not_use() {
        let mut d = PayrollItem::new("Garnish", PayrollItemKind::Deduction);
        d.wage_type = Some(WageType::Hourly);
        d.paid_by = PaidBy::Company;
        d.expense_account_id = Some(AccountId::new());
        let d = d.normalised();
        assert_eq!(d.wage_type, None);
        assert_eq!(d.paid_by, PaidBy::Employee);
        assert_eq!(d.expense_account_id, None);

        let mut w = PayrollItem::new("Bonus", PayrollItemKind::Wage);
        w.wage_type = None;
        w.agency_id = Some(EntityId::new());
        let w = w.normalised();
        assert_eq!(w.wage_type, Some(WageType::Salary));
        assert_eq!(w.agency_id, None);

        let mut t = PayrollItem::new("SUI", PayrollItemKind::StateTax);
        t.paid_by = PaidBy::Company;
        t.tax_type = None;
        let t = t.normalised();
        assert_eq!(t.paid_by, PaidBy::Company);
        assert_eq!(t.tax_type, Some(TaxType::Other));
    }
}
