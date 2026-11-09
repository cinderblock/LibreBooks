// The fixture mirrors of the payroll reports, on books built here: two
// employees across January and February, a voided paycheck and two liability
// checks (the same scenario as lb-reports' `tests/payroll.rs`, trimmed).

import { describe, expect, test } from 'bun:test';
import { defaultRequest } from '~/reports/request';
import { blankCompanyInfo, blankEntity, blankLine, blankTxn, newId } from '../blank';
import type { PayrollItem } from '../generated/PayrollItem';
import type { Cell, Report, ReportId, ReportRequest, TxnLine, TxnType } from '../types';
import type { StoredTxn } from './client';
import { fixtureCatalog, runFixtureReport, type ReportBooks } from './reports';

function item(name: string, kind: PayrollItem['kind'], paid_by: PayrollItem['paid_by'] = kind === 'CompanyContribution' ? 'Company' : 'Employee'): PayrollItem {
  return {
    id: newId(),
    name,
    kind,
    wage_type: kind === 'Wage' ? 'Salary' : null,
    tax_type: null,
    paid_by,
    expense_account_id: null,
    liability_account_id: null,
    agency_id: null,
    agency_account_number: null,
    default_rate: null,
    rate_is_percent: false,
    annual_limit: null,
    tax_tracking: null,
    is_active: true,
    edit_seq: 1,
  };
}

const salary = item('Salary', 'Wage');
const hourly = { ...item('Hourly Rate', 'Wage'), wage_type: 'Hourly' as const };
const fwh = item('Federal Withholding', 'FederalTax');
const ssc = item('Social Security Company', 'FederalTax', 'Company');
const ca = item('CA Withholding', 'StateTax');
const health = item('Health Insurance', 'Deduction');
const match = item('401k Match', 'CompanyContribution');
const dana = blankEntity('Dana Lee', 'Employee');
const lee = blankEntity('Lee Park', 'Employee');
const eftps = blankEntity('EFTPS', 'Vendor');
const insurer = blankEntity('Health Co', 'Vendor');

function pay(it: PayrollItem, cents: number, hours?: string): TxnLine {
  return { ...blankLine('Payroll'), payroll_item_id: it.id, amount: cents, quantity: hours ?? null, rate: hours ? '25' : null };
}

let seq = 0;
function txn(type: TxnType, date: string, who: string, num: string, lines: TxnLine[], periodEnd = date, isVoid = false): StoredTxn {
  const t = { ...blankTxn(type, date), entity_id: who, number: num, lines, is_void: isVoid, period_start: `${periodEnd.slice(0, 8)}01`, period_end: periodEnd };
  return { txn: t, postings: [], total: 0, seq: ++seq };
}

const danaLines = (extra: TxnLine[] = []) => [pay(salary, 200_000), pay(fwh, 20_000), pay(ssc, 12_400), pay(ca, 5_000), pay(health, 10_000), pay(match, 4_000), ...extra];

function books(): ReportBooks {
  return {
    info: blankCompanyInfo('Payroll Co'),
    accounts: [],
    entities: [dana, lee, eftps, insurer],
    items: [],
    classes: [],
    audit: [],
    today: '2026-03-10',
    payrollItems: [salary, hourly, fwh, ssc, ca, health, match],
    txns: [
      txn('Paycheck', '2026-01-15', dana.id, '1001', danaLines()),
      txn('Paycheck', '2026-01-31', dana.id, '1002', danaLines()),
      txn('Paycheck', '2026-02-15', dana.id, '1003', danaLines()),
      txn('Paycheck', '2026-01-31', lee.id, '1004', [pay(hourly, 100_000, '40'), pay(fwh, 8_000), pay(ssc, 6_200), pay(ca, 2_000)]),
      txn('Paycheck', '2026-02-15', lee.id, '1005', [pay(hourly, 76_250, '30.5'), pay(fwh, 6_000), pay(ssc, 4_728), pay(ca, 1_500)]),
      txn('Paycheck', '2026-02-20', lee.id, '1006', [pay(hourly, 25_000, '10'), pay(fwh, 2_000)], '2026-02-20', true),
      txn('LiabilityCheck', '2026-02-10', eftps.id, '2001', [pay(fwh, 48_000), pay(ssc, 31_000), { ...blankLine('Account'), amount: 1_500 }], '2026-01-31'),
      txn('LiabilityCheck', '2026-03-05', insurer.id, '2002', [pay(health, 20_000)], '2026-02-28'),
    ],
  };
}

const run = (id: ReportId, patch: Partial<ReportRequest> = {}): Report =>
  runFixtureReport(books(), { ...defaultRequest(id), date_macro: null, from: '2026-01-01', to: '2026-02-28', ...patch });

function amount(r: Report, label: string, colId: string): number {
  const i = r.columns.findIndex((c) => c.id === colId);
  if (i < 0) throw new Error(`no column ${colId}`);
  const row = r.rows.find((x) => x.cells[0]?.value.type === 'Text' && x.cells[0].value.value === label && x.cells[i]?.value.type === 'Money');
  const cell: Cell | undefined = row?.cells[i];
  return cell?.value.type === 'Money' ? cell.value.value : 0;
}

const labels = (r: Report) => r.rows.map((x) => (x.cells[0]?.value.type === 'Text' ? x.cells[0].value.value : null)).filter((x): x is string => x !== null);

describe('fixture payroll reports', () => {
  test('the catalog files them under Employees & Payroll, calendar year to date, no basis', () => {
    const payroll = fixtureCatalog().filter((e) => e.category === 'EmployeesAndPayroll');
    expect(payroll.map((e) => e.id)).toEqual(['PayrollSummary', 'PayrollDetail', 'PayrollLiabilityBalances', 'EmployeeEarningsSummary']);
    for (const e of payroll) {
      expect(e.category_label).toBe('Employees & Payroll');
      expect(e.params.basis).toBe(false);
      expect(e.params.default_dates).toBe('ThisCalendarYearToDate');
    }
    const r = runFixtureReport(books(), defaultRequest('PayrollSummary'));
    expect(r.subtitle).toBe('January 1 through March 10, 2026');
    expect(r.basis).toBeNull();
  });

  test('payroll summary: a column per employee, withholdings negative, the void left out', () => {
    const r = run('PayrollSummary');
    expect(r.columns.map((c) => [c.group ?? null, c.label])).toEqual([
      [null, ''],
      ['Dana Lee', 'Hours'],
      ['Dana Lee', 'Amount'],
      ['Lee Park', 'Hours'],
      ['Lee Park', 'Amount'],
      ['TOTAL', 'Hours'],
      ['TOTAL', 'Amount'],
    ]);
    expect(amount(r, 'Salary', 'e0')).toBe(600_000);
    expect(amount(r, 'Hourly Rate', 'e1')).toBe(176_250);
    const hours = r.columns.findIndex((c) => c.id === 'h1');
    expect(r.rows.find((x) => labels({ ...r, rows: [x] })[0] === 'Hourly Rate')!.cells[hours]!.value).toEqual({ type: 'Number', value: '70.5' });
    expect(amount(r, 'Total Gross Pay', 'total')).toBe(776_250);
    expect(amount(r, 'Federal Withholding', 'e1')).toBe(-14_000);
    expect(amount(r, 'Total Taxes Withheld', 'e0')).toBe(-75_000);
    expect(amount(r, 'Health Insurance', 'e0')).toBe(-30_000);
    // Dana 3 × 1,650; Lee 900 + 687.50.
    expect(amount(r, 'Net Pay', 'e0')).toBe(495_000);
    expect(amount(r, 'Net Pay', 'e1')).toBe(90_000 + 68_750);
    expect(amount(r, 'Total Employer Taxes and Contributions', 'total')).toBe(37_200 + 10_928 + 12_000);
    const drill = r.rows.find((x) => labels({ ...r, rows: [x] })[0] === 'Salary')!.cells[2]!.drill;
    expect(drill?.kind === 'Report' && drill.request.report).toBe('PayrollDetail');
    expect(drill?.kind === 'Report' && drill.request.filters.names).toEqual([dana.id]);

    const one = run('PayrollSummary', { filters: { ...defaultRequest('PayrollSummary').filters, names: [dana.id] } });
    expect(one.columns.map((c) => c.label)).toEqual(['', 'Dana Lee', 'TOTAL']);
  });

  test('payroll detail: lines grouped by employee, then payee, drilling to the transaction', () => {
    const r = run('PayrollDetail');
    expect(r.rows.filter((x) => x.kind === 'Header').map((x) => labels({ ...r, rows: [x] })[0])).toEqual(['Dana Lee', 'Lee Park', 'EFTPS']);
    expect(amount(r, 'Total Dana Lee', 'amount')).toBe(495_000 + 37_200 + 12_000);
    expect(amount(r, 'Total EFTPS', 'amount')).toBe(79_000);
    const data = r.rows.filter((x) => x.kind === 'Data');
    expect(data.length).toBe(18 + 8 + 2);
    expect(data.every((x) => x.drill?.kind === 'Txn')).toBe(true);
    const paychecksOnly = run('PayrollDetail', { filters: { ...defaultRequest('PayrollDetail').filters, txn_types: ['Paycheck'] } });
    expect(labels(paychecksOnly)).not.toContain('EFTPS');
  });

  test('liability balances by month, liability checks counted by the period they pay', () => {
    const r = run('PayrollLiabilityBalances');
    expect(r.columns.map((c) => c.label)).toEqual(['', 'Jan 26', 'Feb 26', 'BALANCE']);
    expect(amount(r, 'Federal Withholding', 'm0')).toBe(0);
    expect(amount(r, 'Federal Withholding', 'm1')).toBe(26_000);
    expect(amount(r, 'Health Insurance', 'm1')).toBe(-10_000);
    expect(amount(r, 'Total State Taxes', 'balance')).toBe(18_500);
    expect(amount(r, 'TOTAL', 'balance')).toBe(26_000 + 17_128 + 18_500 + 10_000 + 12_000);
    expect(labels(r)).not.toContain('Salary');
  });

  test('employee earnings summary: items as columns with gross and net pay', () => {
    const r = run('EmployeeEarningsSummary');
    expect(r.columns.map((c) => c.label)).toEqual(['', 'Hourly Rate', 'Salary', 'Gross Pay', 'Federal Withholding', 'CA Withholding', 'Health Insurance', 'Net Pay', 'Social Security Company', '401k Match']);
    expect(labels(r)).toEqual(['Dana Lee', 'Lee Park', 'TOTAL']);
    expect(amount(r, 'Dana Lee', 'gross')).toBe(600_000);
    expect(amount(r, 'Dana Lee', 'net')).toBe(495_000);
    expect(amount(r, 'TOTAL', 'net')).toBe(495_000 + 158_750);
    expect(r.rows[0]!.drill).toEqual({ kind: 'Name', entity_id: dana.id });
  });

  test('every payroll report has a cell per column, and runs with no payroll items at all', () => {
    for (const id of ['PayrollSummary', 'PayrollDetail', 'PayrollLiabilityBalances', 'EmployeeEarningsSummary'] as const) {
      for (const show_zero_rows of [false, true]) {
        const r = run(id, { show_zero_rows });
        for (const row of r.rows) expect(row.cells.length).toBe(r.columns.length);
      }
      const bare = runFixtureReport({ ...books(), payrollItems: undefined }, defaultRequest(id));
      for (const row of bare.rows) expect(row.cells.length).toBe(bare.columns.length);
    }
  });
});
