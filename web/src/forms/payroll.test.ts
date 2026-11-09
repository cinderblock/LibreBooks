import { describe, expect, test } from 'bun:test';
import { blankEntity, blankLine, blankTxn } from '~/api/blank';
import type { Entity, LiabilityBalance, PayrollItem, Txn } from '~/api/types';
import { FIXTURE_COMPANY_ID, FixtureApiClient } from '~/api/fixtures/client';
import { blankPayrollItem, payrollItemToRecord } from './records/PayrollItemEditor';
import { buildLiabilityChecks, liabilityRows, liabilityTotals, selectPayee, setLiabilityAmount, validateLiabilityPayment } from './liabilityDraft';
import {
  choosePayItem,
  fromLastPaycheck,
  isBlankPayRow,
  newPaycheckDraft,
  nextPeriod,
  paycheckDraftFromTxn,
  paycheckDraftToTxn,
  paycheckTotals,
  recalc,
  sectionOf,
  setPayAmount,
  setPayHours,
  validatePaycheck,
} from './paycheckDraft';
import { buildPaychecks, buildRun, defaultPeriod, nextCheckNumber, runTotals, setRunHours, type RunHeader } from './payRunDraft';
import { buildImport, detectDelimiter, detectHeaderRow, guessMapping, mappingProblems, matchEmployee, parseAmount, parseCsv, parseCsvDate, roleFromKey, roleKey } from './payrollCsv';

const today = '2026-10-31';

function item(name: string, kind: PayrollItem['kind'], extra: Partial<PayrollItem> = {}): PayrollItem {
  return { ...blankPayrollItem(name, kind), id: name.toLowerCase().replace(/\W+/g, '-'), edit_seq: 1, ...extra };
}

const salary = item('Salary', 'Wage');
const hourly = item('Hourly Rate', 'Wage', { wage_type: 'Hourly', default_rate: '25.00' });
const overtime = item('Overtime Rate', 'Wage', { wage_type: 'HourlyOvertime', default_rate: '37.50' });
const fit = item('Federal Withholding', 'FederalTax', { tax_type: 'FederalWithholding', agency_id: 'irs' });
const ssEe = item('Social Security Employee', 'FederalTax', { tax_type: 'SocialSecurity', default_rate: '6.2', rate_is_percent: true, agency_id: 'irs' });
const ssEr = item('Social Security Company', 'FederalTax', { tax_type: 'SocialSecurity', paid_by: 'Company', default_rate: '6.2', rate_is_percent: true, agency_id: 'irs' });
const medEe = item('Medicare Employee', 'FederalTax', { tax_type: 'Medicare', default_rate: '1.45', rate_is_percent: true });
const medEr = item('Medicare Company', 'FederalTax', { tax_type: 'Medicare', paid_by: 'Company', default_rate: '1.45', rate_is_percent: true });
const sit = item('CA - Withholding', 'StateTax', { tax_type: 'StateWithholding', agency_id: 'edd' });
const sui = item('CA - Unemployment', 'StateTax', { tax_type: 'StateUnemployment', paid_by: 'Company' });
const health = item('Health Insurance', 'Deduction', { default_rate: '50.00', agency_id: 'insurer' });
const reimb = item('Mileage', 'Addition');
const match = item('401(k) Match', 'CompanyContribution');
const ALL = [salary, hourly, overtime, fit, ssEe, ssEr, medEe, medEr, sit, sui, health, reimb, match];
const items = new Map(ALL.map((i) => [i.id, i]));

function employee(name: string, id: string): Entity {
  return { ...blankEntity(name, 'Employee'), id, full_name: name };
}

function lastCheck(emp: string, lines: Array<[PayrollItem, number, Partial<Txn['lines'][number]>?]>, date = '2026-10-15'): Txn {
  const t = blankTxn('Paycheck', date);
  t.entity_id = emp;
  t.account_id = 'bank';
  t.number = '1001';
  t.period_start = '2026-10-02';
  t.period_end = '2026-10-15';
  t.lines = lines.map(([i, amount, extra]) => ({ ...blankLine('Payroll'), payroll_item_id: i.id, amount, ...(extra ?? {}) }));
  return t;
}

describe('paycheck draft', () => {
  test('items sort into QuickBooks grids by kind and who pays', () => {
    expect(sectionOf(salary)).toBe('earnings');
    expect(sectionOf(health)).toBe('other');
    expect(sectionOf(match)).toBe('other');
    expect(sectionOf(fit)).toBe('employeeTaxes');
    expect(sectionOf(ssEr)).toBe('companyTaxes');
  });

  test('net pay is earnings and additions less taxes and deductions; company items cost but are not withheld', () => {
    const t = lastCheck('e1', [
      [salary, 200_000],
      [reimb, 5_000],
      [fit, 20_000],
      [ssEe, 12_400],
      [ssEr, 12_400],
      [health, 5_000],
      [match, 6_000],
    ]);
    const d = paycheckDraftFromTxn(t, items);
    expect(d.earnings.filter((r) => !isBlankPayRow(r))).toHaveLength(1);
    expect(d.other.filter((r) => !isBlankPayRow(r))).toHaveLength(3);
    const tot = paycheckTotals(d, items);
    expect(tot).toEqual({ gross: 205_000, wages: 200_000, employeeTaxes: 32_400, deductions: 5_000, net: 167_600, companyTaxes: 12_400, contributions: 6_000, cost: 223_400 });
    // And back: the same lines, every one a payroll line with its item, amount = net.
    const back = paycheckDraftToTxn(d, items);
    expect(back.amount).toBe(167_600);
    const pairs = (x: Txn) => x.lines.map((l) => `${l.payroll_item_id}=${l.amount}`).sort();
    expect(pairs(back)).toEqual(pairs(t));
    // In QuickBooks' order: earnings, other items, employee taxes, company taxes.
    expect(back.lines.map((l) => l.payroll_item_id)).toEqual([salary.id, reimb.id, health.id, match.id, fit.id, ssEe.id, ssEr.id]);
    expect(back.period_end).toBe('2026-10-15');
  });

  test('percent lines follow the wages until an amount is typed over them', () => {
    let d = newPaycheckDraft(today);
    d = { ...d, earnings: [choosePayItem(d.earnings[0]!, hourly)], employeeTaxes: [choosePayItem(d.employeeTaxes[0]!, ssEe)] };
    d = recalc({ ...d, earnings: [setPayHours(d.earnings[0]!, '80')] }, items);
    expect(d.earnings[0]!.amount).toBe(200_000);
    expect(d.employeeTaxes[0]!.amount).toBe(12_400);
    d = recalc({ ...d, earnings: [setPayHours(d.earnings[0]!, '40')] }, items);
    expect(d.employeeTaxes[0]!.amount).toBe(6_200);
    // Typed over: it stays.
    d = recalc({ ...d, employeeTaxes: [setPayAmount(d.employeeTaxes[0]!, 7_000)] }, items);
    d = recalc({ ...d, earnings: [setPayHours(d.earnings[0]!, '80')] }, items);
    expect(d.employeeTaxes[0]!.amount).toBe(7_000);
  });

  test('a new paycheck starts from the last: same lines, the next pay period', () => {
    const last = lastCheck('e1', [
      [hourly, 200_000, { quantity: '80', rate: '25.00' }],
      [ssEe, 12_400, { rate: '6.2', rate_is_percent: true }],
      [fit, 18_000],
    ]);
    const d = fromLastPaycheck({ ...newPaycheckDraft(today), entity_id: 'e1' }, last, items);
    expect(d.account_id).toBe('bank');
    expect(d.period_start).toBe('2026-10-16');
    expect(d.period_end).toBe('2026-10-29');
    expect(d.earnings[0]!.lineId).toBeNull();
    expect(d.earnings[0]!.quantity).toBe('80');
    expect(d.employeeTaxes.map((r) => r.amount).filter(Boolean)).toEqual([12_400, 18_000]);
    // Hours change: Social Security follows, the fixed withholding doesn't.
    const fewer = recalc({ ...d, earnings: [setPayHours(d.earnings[0]!, '72'), ...d.earnings.slice(1)] }, items);
    expect(fewer.earnings[0]!.amount).toBe(180_000);
    expect(fewer.employeeTaxes[0]!.amount).toBe(11_160);
    expect(fewer.employeeTaxes[1]!.amount).toBe(18_000);
    expect(nextPeriod(null, '2026-10-15')).toBeNull();
    expect(nextPeriod('2026-10-01', '2026-10-31')).toEqual({ start: '2026-11-01', end: '2026-12-01' });
  });

  test('validation: bank, employee, an item and an amount on every line, net not below zero', () => {
    const d = newPaycheckDraft(today);
    const e = validatePaycheck(d, items);
    expect(e.header.account).toBeTruthy();
    expect(e.header.entity).toBeTruthy();
    expect(e.form).toContain('Enter at least one payroll item.');
    const neg = paycheckDraftFromTxn(lastCheck('e1', [[salary, 10_000], [fit, 20_000]]), items);
    expect(validatePaycheck(neg, items).form[0]).toContain("Net pay can't be less than zero");
    const noItem = { ...paycheckDraftFromTxn(lastCheck('e1', [[salary, 10_000]]), items) };
    noItem.earnings = [{ ...noItem.earnings[0]!, payroll_item_id: null }];
    expect(validatePaycheck(noItem, items).grids.earnings?.[0]?.item).toBe('Choose a payroll item');
  });
});

describe('payroll item record', () => {
  test('fields its kind does not use are cleared, as the server does', () => {
    const w = payrollItemToRecord({ ...blankPayrollItem('Bonus', 'Wage'), liability_account_id: 'x', agency_id: 'y', default_rate: ' 1,000.50 ' });
    expect(w.liability_account_id).toBeNull();
    expect(w.agency_id).toBeNull();
    expect(w.default_rate).toBe('1000.50');
    const d = payrollItemToRecord({ ...blankPayrollItem('Garnish', 'Deduction'), expense_account_id: 'x', paid_by: 'Company' });
    expect(d.expense_account_id).toBeNull();
    expect(d.paid_by).toBe('Employee');
    const t = payrollItemToRecord({ ...blankPayrollItem('SUI', 'StateTax'), paid_by: 'Company', expense_account_id: 'x' });
    expect(t.expense_account_id).toBe('x');
    expect(t.tax_type).toBe('Other');
  });
});

describe('pay run', () => {
  const dana = employee('Dana Lee', 'e1');
  const lee = employee('Lee Park', 'e2');
  const newHire = employee('Ari New', 'e3');
  const gone = { ...employee('Old Hand', 'e4'), is_active: false };
  const last = new Map([
    ['e1', lastCheck('e1', [[salary, 200_000], [fit, 20_000]])],
    ['e2', lastCheck('e2', [[hourly, 200_000, { quantity: '80', rate: '25.00' }], [ssEe, 12_400, { rate: '6.2', rate_is_percent: true }]])],
  ]);
  const header: RunHeader = { account_id: 'bank', date: today, period_start: '2026-10-16', period_end: '2026-10-29', method: 'assign', first_number: '1041' };

  test('one row per active employee; those paid before start selected and filled in', () => {
    const rows = buildRun([lee, gone, newHire, dana], last, items, header);
    expect(rows.map((r) => r.employee.full_name)).toEqual(['Ari New', 'Dana Lee', 'Lee Park']);
    expect(rows.map((r) => r.selected)).toEqual([false, true, true]);
    const t = runTotals(rows, items);
    expect(t.count).toBe(2);
    expect(t.net).toBe(180_000 + 187_600);
  });

  test("an hourly employee's hours are typed in the row and the percents follow", () => {
    const rows = buildRun([lee], last, items, header);
    const r = setRunHours(rows[0]!, '60', items);
    expect(r.draft.earnings[0]!.amount).toBe(150_000);
    expect(r.draft.employeeTaxes[0]!.amount).toBe(9_300);
  });

  test('paychecks take the run header and consecutive check numbers', () => {
    const rows = buildRun([dana, lee], last, items, header);
    const { txns, problems } = buildPaychecks(rows, header, items);
    expect(problems.header).toEqual([]);
    expect(problems.rows.size).toBe(0);
    expect(txns.map((t) => [t.entity_id, t.number, t.date, t.period_end, t.account_id])).toEqual([
      ['e1', '1041', today, '2026-10-29', 'bank'],
      ['e2', '1042', today, '2026-10-29', 'bank'],
    ]);
    const print = buildPaychecks(rows, { ...header, method: 'print' }, items).txns;
    expect(print.every((t) => t.is_to_be_printed && t.number === null)).toBe(true);
    expect(nextCheckNumber('A-0099')).toBe('A-0100');
    expect(nextCheckNumber('EFT')).toBeNull();
  });

  test('problems are reported per employee and for the header', () => {
    const rows = buildRun([dana, newHire], last, items, header).map((r) => ({ ...r, selected: true }));
    const { problems } = buildPaychecks(rows, { ...header, account_id: null }, items);
    expect(problems.header).toContain('Choose the bank account to pay from.');
    expect(problems.rows.has('e3')).toBe(true);
    expect(problems.rows.has('e1')).toBe(false);
  });

  test('the default period follows the latest one paid', () => {
    expect(defaultPeriod([...last.values()], today)).toEqual({ start: '2026-10-16', end: '2026-10-29' });
    expect(defaultPeriod([], today)).toEqual({ start: '2026-10-18', end: today });
  });
});

describe('pay liabilities', () => {
  const owed: LiabilityBalance[] = [
    { payroll_item_id: fit.id, agency_id: 'irs', liability_account_id: null, accrued: 40_000, paid: 0, balance: 40_000 },
    { payroll_item_id: ssEe.id, agency_id: 'irs', liability_account_id: null, accrued: 24_800, paid: 12_400, balance: 12_400 },
    { payroll_item_id: sit.id, agency_id: 'edd', liability_account_id: null, accrued: 9_000, paid: 0, balance: 9_000 },
    { payroll_item_id: match.id, agency_id: null, liability_account_id: null, accrued: 6_000, paid: 0, balance: 6_000 },
  ];
  const pay = { account_id: 'bank', date: today, period_start: '2026-10-01', period_end: '2026-10-31', method: 'assign' as const, first_number: '2001', memo: '' };

  test('one liability check per payee, with the items as lines and the period', () => {
    let rows = liabilityRows(owed);
    rows = selectPayee(rows, 'irs', true);
    rows = setLiabilityAmount(rows, sit.id, 4_000);
    const t = liabilityTotals(rows);
    expect(t).toEqual({ balance: 67_400, selected: 3, toPay: 56_400, payees: 2 });
    expect(validateLiabilityPayment(rows, pay)).toBeNull();
    const checks = buildLiabilityChecks(rows, pay);
    expect(checks.map((c) => [c.entity_id, c.number, c.amount, c.lines.length, c.period_end])).toEqual([
      ['irs', '2001', 52_400, 2, '2026-10-31'],
      ['edd', '2002', 4_000, 1, '2026-10-31'],
    ]);
    expect(checks[0]!.lines.every((l) => l.kind === 'Payroll')).toBe(true);
  });

  test('a liability with no agency needs a payee chosen', () => {
    const rows = setLiabilityAmount(liabilityRows(owed), match.id, 6_000);
    expect(validateLiabilityPayment(rows, pay)).toContain('needs a payee');
    // Choices survive a refresh of the balances.
    const again = liabilityRows(owed, selectPayee(rows, 'irs', true));
    expect(again.filter((r) => r.selected)).toHaveLength(3);
  });
});

describe('payroll CSV', () => {
  test('parses quotes, doubled quotes, CRLF, a BOM and semicolons', () => {
    expect(parseCsv('﻿a,"b, c","say ""hi"""\r\n1,2,3\r\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(parseCsv('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseCsv('"multi\nline",x\n')).toEqual([['multi\nline', 'x']]);
  });

  test('amounts and dates as providers print them', () => {
    expect(parseAmount('$1,234.56')).toBe(123_456);
    expect(parseAmount('(12.00)')).toBe(-1_200);
    expect(parseAmount('-12')).toBe(-1_200);
    expect(parseAmount('')).toBe(0);
    expect(parseAmount('n/a')).toBeNull();
    expect(parseCsvDate('10/31/2026')).toBe('2026-10-31');
    expect(parseCsvDate('10/31/26')).toBe('2026-10-31');
    expect(parseCsvDate('2026-10-31T00:00:00')).toBe('2026-10-31');
    expect(parseCsvDate('31.10.2026')).toBe('2026-10-31');
    expect(parseCsvDate('Total')).toBeNull();
  });

  test('the header row is found below a title', () => {
    const rows = parseCsv('Payroll Journal\nOct 1 - Oct 31 2026\nCheck Date,Employee,Gross Pay,Federal Income Tax\n10/31/2026,Dana Lee,2000.00,200.00');
    expect(detectHeaderRow(rows)).toBe(2);
  });

  test("Gusto-style headers map to the company's items, employee and employer halves apart", () => {
    const headers = ['Check Date', 'Employee First Name', 'Employee Last Name', 'Pay Period Start', 'Pay Period End', 'Regular Hours', 'Regular', 'Overtime Hours', 'Overtime', 'Gross Earnings', 'Federal Income Tax', 'Social Security', 'Medicare', 'State Income Tax', 'Employer Social Security', 'Employer Medicare', 'Health Insurance', 'Net Pay', 'Employer Taxes Total'];
    const m = guessMapping(headers, ALL);
    const by = (h: string) => roleKey(m[headers.indexOf(h)]!);
    expect(by('Check Date')).toBe('date');
    expect(by('Employee First Name')).toBe('firstName');
    expect(by('Employee Last Name')).toBe('lastName');
    expect(by('Pay Period Start')).toBe('periodStart');
    expect(by('Pay Period End')).toBe('periodEnd');
    expect(by('Overtime Hours')).toBe(`hours:${overtime.id}`);
    expect(by('Overtime')).toBe(`amount:${overtime.id}`);
    expect(by('Gross Earnings')).toBe('grossPay');
    expect(by('Federal Income Tax')).toBe(`amount:${fit.id}`);
    expect(by('Social Security')).toBe(`amount:${ssEe.id}`);
    expect(by('Employer Social Security')).toBe(`amount:${ssEr.id}`);
    expect(by('Medicare')).toBe(`amount:${medEe.id}`);
    expect(by('Employer Medicare')).toBe(`amount:${medEr.id}`);
    expect(by('State Income Tax')).toBe(`amount:${sit.id}`);
    expect(by('Health Insurance')).toBe(`amount:${health.id}`);
    expect(by('Net Pay')).toBe('netPay');
    expect(by('Employer Taxes Total')).toBe('ignore');
    expect(mappingProblems(m)).toEqual([]);
    expect(roleFromKey(roleKey({ kind: 'hours', itemId: 'x' }))).toEqual({ kind: 'hours', itemId: 'x' });
  });

  test('ADP-style "Last, First" names and negative withholdings import as paychecks', () => {
    const csv = [
      'Pay Date,Name,Check Number,Salary,Federal Withholding,Social Security Employee,Medicare Employee,Social Security Company,Net Pay',
      '10/31/2026,"Lee, Dana",1077,"2,000.00",(200.00),-124.00,-29.00,124.00,"1,647.00"',
      '10/31/2026,Unknown Person,1078,500.00,-10.00,0,0,0,490.00',
      '10/31/2026,"Lee, Dana",1079,100.00,0,0,0,0,99.00',
      'Total,,,"2,600.00",(210.00),-124.00,-29.00,124.00,"2,236.00"',
    ].join('\n');
    const rows = parseCsv(csv);
    const headers = rows[0]!;
    const m = guessMapping(headers, ALL);
    expect(roleKey(m[2]!)).toBe('number');
    const dana = employee('Dana Lee', 'e1');
    const out = buildImport(rows.slice(1), m, { items, employees: [dana], account_id: 'bank', numbers: 'file', existing: [] });
    expect(out).toHaveLength(3); // the totals row is left out
    const [a, b, c] = out;
    expect(a!.employee?.id).toBe('e1');
    expect(a!.net).toBe(164_700);
    expect(a!.problems).toEqual([]);
    expect(a!.warnings).toEqual([]);
    expect(a!.txn!.number).toBe('1077');
    expect(a!.txn!.lines.map((l) => [l.payroll_item_id, l.amount])).toEqual([
      [salary.id, 200_000],
      [fit.id, 20_000],
      [ssEe.id, 12_400],
      [medEe.id, 2_900],
      [ssEr.id, 12_400],
    ]);
    expect(b!.problems[0]).toContain('No employee called "Unknown Person"');
    expect(b!.txn).toBeNull();
    expect(c!.warnings[0]).toContain("file's net pay is 99.00");
  });

  test('hours ride on their wage line with the rate back-solved; duplicates are flagged', () => {
    const headers = ['Date', 'Employee', 'Hourly Rate Hours', 'Hourly Rate'];
    const m = guessMapping(headers, ALL);
    expect(m.map(roleKey)).toEqual(['date', 'employee', `hours:${hourly.id}`, `amount:${hourly.id}`]);
    const out = buildImport([['2026-10-31', 'Lee Park', '40', '1000.00']], m, {
      items,
      employees: [employee('Lee Park', 'e2')],
      account_id: 'bank',
      numbers: 'print',
      existing: [{ id: 'x', txn_type: 'Paycheck', date: '2026-10-31', number: null, entity_id: 'e2', entity_name: null, account_id: 'bank', account_name: null, amount: 100_000, open_balance: null, due_date: null, memo: null, is_void: false, is_pending: false, edit_seq: 1 }],
    });
    expect(out[0]!.txn!.lines[0]).toMatchObject({ quantity: '40', rate: '25.00', amount: 100_000 });
    expect(out[0]!.txn!.is_to_be_printed).toBe(true);
    expect(out[0]!.warnings[0]).toContain('already in the books');
  });

  test('employee names match loosely but not ambiguously', () => {
    const people = [employee('Dana M. Lee', 'e1'), employee('Sam Rivera', 'e2'), employee('Sam Rivers', 'e3')];
    expect(matchEmployee('dana lee', people)?.id).toBe('e1');
    expect(matchEmployee('Rivera, Sam', people)?.id).toBe('e2');
    expect(matchEmployee('Sam R', people)).toBeNull();
  });
});

describe('payroll in fixture mode', () => {
  const co = FIXTURE_COMPANY_ID;
  const make = () => new FixtureApiClient({ latencyMs: 0, today: '2026-10-19' });

  test('the seed pays two employees every other week and the liabilities tie to the ledger', async () => {
    const api = make();
    const checks = await api.txns(co, { types: ['Paycheck'] });
    expect(checks.length).toBeGreaterThanOrEqual(14);
    const last = await api.lastPaychecks(co);
    expect(last).toHaveLength(2);
    const owed = await api.payrollLiabilities(co, { to: '2026-10-19' });
    expect(owed.length).toBeGreaterThan(3);
    // The Payroll Liabilities account holds exactly what's owed.
    const accounts = await api.list(co, 'accounts');
    const liab = accounts.find((a) => a.role === 'PayrollLiabilities')!;
    const balances = await api.balances(co);
    const held = -(balances.find((b) => b.account_id === liab.id)?.debit_positive ?? 0);
    expect(held).toBe(owed.reduce((s, o) => s + o.balance, 0));
    // September's federal deposit was made: nothing owed for September.
    const sept = await api.payrollLiabilities(co, { from: '2026-09-01', to: '2026-09-30' });
    const fitId = (await api.list(co, 'payroll-items')).find((i) => i.name === 'Federal Withholding')!.id;
    expect(sept.find((o) => o.payroll_item_id === fitId)?.balance).toBe(0);
  });

  test('a pay run saves whole or not at all', async () => {
    const api = make();
    const [jordan] = await api.lastPaychecks(co);
    const ok = { ...jordan!, id: crypto.randomUUID(), edit_seq: 0, date: '2026-10-19', lines: jordan!.lines.map((l) => ({ ...l, id: crypto.randomUUID() })) };
    const bad = { ...ok, id: crypto.randomUUID(), lines: [...ok.lines.map((l) => ({ ...l, id: crypto.randomUUID() })), { ...blankLine('Payroll'), payroll_item_id: ok.lines.find((l) => l.amount > 100_000)!.payroll_item_id, amount: -10_000_000 }] };
    const before = (await api.txns(co, { types: ['Paycheck'] })).length;
    await expect(api.savePayRun(co, [ok, bad])).rejects.toThrow('paycheck 2');
    expect((await api.txns(co, { types: ['Paycheck'] })).length).toBe(before);
    const saved = await api.savePayRun(co, [ok]);
    expect(saved[0]!.total).toBe(jordan!.amount);
    const ytd = await api.payrollYtd(co, ok.entity_id!, '2026-12-31', null);
    expect(ytd.length).toBeGreaterThan(3);
  });

  test('payroll items are a list with unique names; one in use cannot be deleted', async () => {
    const api = make();
    const list = await api.list(co, 'payroll-items');
    const fitItem = list.find((i) => i.name === 'Federal Withholding')!;
    await expect(api.createRecord(co, 'payroll-items', { ...blankPayrollItem('federal withholding', 'FederalTax'), id: crypto.randomUUID() })).rejects.toThrow();
    await expect(api.deleteRecord(co, 'payroll-items', fitItem.id, fitItem.edit_seq)).rejects.toThrow();
    const unused = list.find((i) => i.name === 'Bonus')!;
    await api.deleteRecord(co, 'payroll-items', unused.id, unused.edit_seq);
  });
});
