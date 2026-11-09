// Payroll item vocabulary shared by the list, the editor and the forms. The
// rules mirror lb-core's `payroll.rs` (`PayrollItem::effect`); the server's are
// the truth.

import type { PayrollEffect, PayrollItem, PayrollItemKind, TaxType, WageType } from '~/api/types';

export const PAYROLL_KIND_LABEL: Record<PayrollItemKind, string> = {
  Wage: 'Wage',
  Addition: 'Addition',
  Deduction: 'Deduction',
  CompanyContribution: 'Company Contribution',
  FederalTax: 'Federal Tax',
  StateTax: 'State Tax',
  OtherTax: 'Other Tax',
};

export const WAGE_TYPE_LABEL: Record<WageType, string> = {
  Salary: 'Salary',
  SalarySick: 'Salary (sick)',
  SalaryVacation: 'Salary (vacation)',
  Hourly: 'Hourly',
  HourlyOvertime: 'Hourly overtime',
  HourlySick: 'Hourly (sick)',
  HourlyVacation: 'Hourly (vacation)',
  Bonus: 'Bonus',
  Commission: 'Commission',
};

export const TAX_TYPE_LABEL: Record<TaxType, string> = {
  FederalWithholding: 'Federal income tax withholding',
  SocialSecurity: 'Social Security',
  Medicare: 'Medicare',
  AdditionalMedicare: 'Additional Medicare',
  FederalUnemployment: 'Federal unemployment (FUTA)',
  StateWithholding: 'State income tax withholding',
  StateUnemployment: 'State unemployment (SUI)',
  StateDisability: 'State disability (SDI)',
  LocalIncome: 'Local income tax',
  Other: 'Other',
};

export function isTaxKind(k: PayrollItemKind): boolean {
  return k === 'FederalTax' || k === 'StateTax' || k === 'OtherTax';
}

/** How an item's amount posts and counts toward net pay (lb-core's `effect`). */
export function payrollEffect(item: Pick<PayrollItem, 'kind' | 'paid_by'>): PayrollEffect {
  switch (item.kind) {
    case 'Wage':
    case 'Addition':
      return 'Earning';
    case 'Deduction':
      return 'Withholding';
    case 'CompanyContribution':
      return 'CompanyExpense';
    default:
      return item.paid_by === 'Company' ? 'CompanyExpense' : 'Withholding';
  }
}

/** Owed to someone until a liability check pays it. */
export function isLiabilityItem(item: Pick<PayrollItem, 'kind' | 'paid_by'>): boolean {
  return payrollEffect(item) !== 'Earning';
}

/** The Payroll Item List's Type column: "State Tax (company)", "Wage (hourly)". */
export function payrollTypeLabel(item: PayrollItem): string {
  if (item.kind === 'Wage' && item.wage_type) return `Wage · ${WAGE_TYPE_LABEL[item.wage_type]}`;
  if (isTaxKind(item.kind)) return `${PAYROLL_KIND_LABEL[item.kind]} · ${item.paid_by === 'Company' ? 'company' : 'employee'}`;
  return PAYROLL_KIND_LABEL[item.kind];
}

export function isHourly(item: PayrollItem | undefined | null): boolean {
  return !!item?.wage_type?.startsWith('Hourly');
}
