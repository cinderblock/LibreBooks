// A paycheck as plain data (QBD's Preview Paycheck, step one of payroll: no
// calculation engine, so every amount is the person's or the last paycheck's).
//
// Four grids, as QBD lays the paycheck out: Earnings (wage items: rate, hours,
// amount), Other Payroll Items (additions, deductions, company contributions),
// Employee Taxes and Company Taxes. Every amount is positive in its item's own
// sense; net pay is earnings and additions less taxes withheld and deductions.
//
// Entering it fast: a line whose rate is a percent (an item's default, say
// 6.2 for Social Security) follows the gross until its amount is typed over;
// an hourly line follows rate × hours. A new paycheck for an employee starts
// from that employee's last one (QBD does the same), its pay period moved on
// by the same length.

import { blankLine, blankTxn } from '~/api/blank';
import { describeError, type ApiError } from '~/api/errors';
import type { PayrollItem, Txn, TxnLine } from '~/api/types';
import { addDays, daysBetween, type IsoDate } from '~/lib/dates';
import { extend, percentOf, sumCents, type Cents } from '~/lib/money';
import { normalizeDecimalText } from '~/lib/decimal';
import { withTrailingBlank } from '~/inputs/gridRows';
import { noErrors, putGridError, type FormErrors } from './model';

export type PaySection = 'earnings' | 'other' | 'employeeTaxes' | 'companyTaxes';

export const PAY_SECTIONS: readonly PaySection[] = ['earnings', 'other', 'employeeTaxes', 'companyTaxes'];

export const PAY_SECTION_LABEL: Record<PaySection, string> = {
  earnings: 'Earnings',
  other: 'Other Payroll Items',
  employeeTaxes: 'Employee Taxes',
  companyTaxes: 'Company Taxes',
};

export interface PayRow {
  key: string;
  lineId: string | null;
  payroll_item_id: string | null;
  /** An hourly rate, an amount, or a percent of gross (`percent`). */
  rate: string;
  percent: boolean;
  /** Hours on an earnings line. */
  quantity: string;
  amount: Cents | null;
  /** The amount follows the rate (× hours, or % of gross) until typed over. */
  auto: boolean;
  class_id: string | null;
  /** An account override an import kept (posts there instead of the item's). */
  account_id: string | null;
  description: string | null;
}

export interface PaycheckDraft {
  id: string;
  edit_seq: number;
  account_id: string | null;
  entity_id: string | null;
  date: IsoDate;
  number: string;
  numberIsAuto: boolean;
  to_be_printed: boolean;
  period_start: IsoDate | null;
  period_end: IsoDate | null;
  memo: string;
  earnings: PayRow[];
  other: PayRow[];
  employeeTaxes: PayRow[];
  companyTaxes: PayRow[];
  /** The saved paycheck (or hand-off) this was read from, for fields the form doesn't show. */
  base: Txn | null;
}

export type ItemIndex = ReadonlyMap<string, PayrollItem>;

export const blankPayRow = (): PayRow => ({ key: crypto.randomUUID(), lineId: null, payroll_item_id: null, rate: '', percent: false, quantity: '', amount: null, auto: true, class_id: null, account_id: null, description: null });

export const isBlankPayRow = (r: PayRow) => !r.payroll_item_id && !r.rate.trim() && !r.quantity.trim() && !r.amount;

/** Which grid an item's lines go in. */
export function sectionOf(item: PayrollItem): PaySection {
  switch (item.kind) {
    case 'Wage':
      return 'earnings';
    case 'Addition':
    case 'Deduction':
    case 'CompanyContribution':
      return 'other';
    default:
      return item.paid_by === 'Company' ? 'companyTaxes' : 'employeeTaxes';
  }
}

/** The items a section's item picker offers. */
export function itemsFor(section: PaySection, items: readonly PayrollItem[]): PayrollItem[] {
  return items.filter((i) => sectionOf(i) === section);
}

export function newPaycheckDraft(date: IsoDate, autoNumber = true): PaycheckDraft {
  return {
    id: crypto.randomUUID(),
    edit_seq: 0,
    account_id: null,
    entity_id: null,
    date,
    number: '',
    numberIsAuto: autoNumber,
    to_be_printed: false,
    period_start: null,
    period_end: null,
    memo: '',
    earnings: [blankPayRow()],
    other: [blankPayRow()],
    employeeTaxes: [blankPayRow()],
    companyTaxes: [blankPayRow()],
    base: null,
  };
}

function rowFromLine(l: TxnLine, keepIds: boolean): PayRow {
  const rate = l.rate ?? '';
  const amount = l.amount;
  let auto = false;
  if (l.rate_is_percent) auto = false; // decided against the gross once the draft is built
  else if (l.quantity && l.rate) auto = extend(l.quantity, l.rate) === amount;
  return {
    key: keepIds ? l.id : crypto.randomUUID(),
    lineId: keepIds ? l.id : null,
    payroll_item_id: l.payroll_item_id ?? null,
    rate,
    percent: l.rate_is_percent,
    quantity: l.quantity ?? '',
    amount,
    auto,
    class_id: l.class_id,
    account_id: keepIds ? l.account_id : null,
    description: l.description,
  };
}

function sectioned(txn: Txn, items: ItemIndex, keepIds: boolean): Pick<PaycheckDraft, PaySection> {
  const out: Record<PaySection, PayRow[]> = { earnings: [], other: [], employeeTaxes: [], companyTaxes: [] };
  for (const l of txn.lines) {
    if (l.kind !== 'Payroll') continue;
    const item = l.payroll_item_id ? items.get(l.payroll_item_id) : undefined;
    out[item ? sectionOf(item) : 'other'].push(rowFromLine(l, keepIds));
  }
  // A percent line is "auto" when it still equals its rate of the gross.
  const g = grossOf(out.earnings, out.other, items);
  for (const s of PAY_SECTIONS) {
    out[s] = withTrailingBlank(
      out[s].map((r) => (r.percent && r.rate ? { ...r, auto: percentOf(g, r.rate) === r.amount } : r)),
      isBlankPayRow,
      blankPayRow,
    );
  }
  return out;
}

export function paycheckDraftFromTxn(txn: Txn, items: ItemIndex): PaycheckDraft {
  return {
    id: txn.id,
    edit_seq: txn.edit_seq,
    account_id: txn.account_id,
    entity_id: txn.entity_id,
    date: txn.date,
    number: txn.number ?? '',
    numberIsAuto: false,
    to_be_printed: txn.is_to_be_printed,
    period_start: txn.period_start ?? null,
    period_end: txn.period_end ?? null,
    memo: txn.memo ?? '',
    ...sectioned(txn, items, true),
    base: txn,
  };
}

/**
 * The next pay period after `[start, end]`, the same length, starting the day
 * after it ended. Null when the last paycheck had no period.
 */
export function nextPeriod(start: IsoDate | null, end: IsoDate | null): { start: IsoDate; end: IsoDate } | null {
  if (!start || !end) return null;
  const length = daysBetween(start, end);
  if (length < 0) return null;
  const s = addDays(end, 1);
  return { start: s, end: addDays(s, length) };
}

/**
 * A new paycheck for `last`'s employee, filled in from it: the bank account,
 * every payroll line (rates, hours and amounts), and the next pay period. The
 * date, number and print flag stay the draft's own.
 */
export function fromLastPaycheck(d: PaycheckDraft, last: Txn, items: ItemIndex): PaycheckDraft {
  const period = nextPeriod(last.period_start ?? null, last.period_end ?? null);
  const lines = sectioned(last, items, false);
  return recalc(
    {
      ...d,
      entity_id: last.entity_id,
      account_id: d.account_id ?? last.account_id,
      period_start: period?.start ?? d.period_start,
      period_end: period?.end ?? d.period_end,
      ...lines,
    },
    items,
  );
}

/** Nothing typed into any grid yet (choosing an employee may fill them). */
export function hasNoLines(d: PaycheckDraft): boolean {
  return PAY_SECTIONS.every((s) => d[s].every(isBlankPayRow));
}

function itemKind(r: PayRow, items: ItemIndex) {
  return r.payroll_item_id ? items.get(r.payroll_item_id)?.kind : undefined;
}

function grossOf(earnings: readonly PayRow[], other: readonly PayRow[], items: ItemIndex): Cents {
  return sumCents([...earnings.map((r) => r.amount ?? 0), ...other.filter((r) => itemKind(r, items) === 'Addition').map((r) => r.amount ?? 0)]);
}

export interface PayTotals {
  /** Wages and additions. */
  gross: Cents;
  /** Wages only: what percent rates apply to. */
  wages: Cents;
  employeeTaxes: Cents;
  deductions: Cents;
  net: Cents;
  companyTaxes: Cents;
  contributions: Cents;
  /** Gross plus the company's taxes and contributions: what the paycheck costs. */
  cost: Cents;
}

export function paycheckTotals(d: Pick<PaycheckDraft, PaySection>, items: ItemIndex): PayTotals {
  const sum = (rows: readonly PayRow[]) => sumCents(rows.map((r) => r.amount ?? 0));
  const wages = sum(d.earnings);
  const additions = sum(d.other.filter((r) => itemKind(r, items) === 'Addition'));
  const deductions = sum(d.other.filter((r) => itemKind(r, items) === 'Deduction'));
  const contributions = sum(d.other.filter((r) => itemKind(r, items) === 'CompanyContribution'));
  const employeeTaxes = sum(d.employeeTaxes);
  const companyTaxes = sum(d.companyTaxes);
  const gross = wages + additions;
  return { gross, wages, employeeTaxes, deductions, net: gross - employeeTaxes - deductions, companyTaxes, contributions, cost: gross + companyTaxes + contributions };
}

function autoAmount(r: PayRow, wages: Cents): Cents | null {
  if (!r.auto || !r.rate.trim()) return r.amount;
  if (r.percent) return percentOf(wages, r.rate);
  if (r.quantity.trim()) return extend(r.quantity, r.rate);
  return r.amount;
}

/** Every "auto" amount brought up to date: hourly lines first, then percents of the new wages. */
export function recalc(d: PaycheckDraft, _items: ItemIndex): PaycheckDraft {
  const earnings = d.earnings.map((r) => (r.percent ? r : { ...r, amount: autoAmount(r, 0) }));
  const wages = sumCents(earnings.map((r) => r.amount ?? 0));
  const apply = (rows: PayRow[]) => rows.map((r) => (r.auto && r.rate.trim() ? { ...r, amount: autoAmount(r, wages) } : r));
  return { ...d, earnings: apply(earnings), other: apply(d.other), employeeTaxes: apply(d.employeeTaxes), companyTaxes: apply(d.companyTaxes) };
}

/** A row's item chosen: its default rate (and whether it's a percent) come with it. */
export function choosePayItem(r: PayRow, item: PayrollItem | null): PayRow {
  if (!item) return { ...r, payroll_item_id: null };
  const rate = item.default_rate ?? '';
  return { ...r, payroll_item_id: item.id, rate: rate || r.rate, percent: rate ? item.rate_is_percent : r.percent, auto: rate ? true : r.auto };
}

export function setPayRate(r: PayRow, rate: string): PayRow {
  return { ...r, rate, auto: true };
}

export function setPayHours(r: PayRow, quantity: string): PayRow {
  return { ...r, quantity, auto: true };
}

/** Typing an amount takes it off the rate. */
export function setPayAmount(r: PayRow, amount: Cents | null): PayRow {
  return { ...r, amount, auto: false };
}

export function validatePaycheck(d: PaycheckDraft, items: ItemIndex): FormErrors {
  const e = noErrors();
  if (!d.account_id) e.header.account = 'Choose the bank account';
  if (!d.entity_id) e.header.entity = 'Choose the employee';
  if (!d.date) e.header.date = 'Enter the check date';
  if (d.period_start && d.period_end && d.period_start > d.period_end) e.header.period_end = 'The pay period ends before it starts';
  let lines = 0;
  for (const s of PAY_SECTIONS) {
    d[s].forEach((r, i) => {
      if (isBlankPayRow(r)) return;
      lines++;
      if (!r.payroll_item_id) putGridError(e, s, i, 'item', 'Choose a payroll item');
      else if (!items.has(r.payroll_item_id)) putGridError(e, s, i, 'item', "That payroll item doesn't exist");
      if (r.amount === null) putGridError(e, s, i, 'amount', 'Enter an amount');
      if (r.rate.trim() && normalizeDecimalText(r.rate) === null) putGridError(e, s, i, 'rate', 'Not a number');
      if (r.quantity.trim() && normalizeDecimalText(r.quantity) === null) putGridError(e, s, i, 'hours', 'Not a number');
    });
  }
  if (lines === 0) e.form.push('Enter at least one payroll item.');
  const t = paycheckTotals(d, items);
  if (lines > 0 && t.net < 0) e.form.push(`Net pay can't be less than zero (it comes to ${(t.net / 100).toFixed(2)}).`);
  return e;
}

export function paycheckDraftToTxn(d: PaycheckDraft, items: ItemIndex): Txn {
  const base = d.base ?? blankTxn('Paycheck', d.date);
  const lines: TxnLine[] = PAY_SECTIONS.flatMap((s) =>
    d[s]
      .filter((r) => !isBlankPayRow(r))
      .map((r) => ({
        ...blankLine('Payroll'),
        id: r.lineId ?? r.key,
        payroll_item_id: r.payroll_item_id,
        rate: normalizeDecimalText(r.rate),
        rate_is_percent: r.percent && !!r.rate.trim(),
        quantity: normalizeDecimalText(r.quantity),
        amount: r.amount ?? 0,
        class_id: r.class_id,
        account_id: r.account_id,
        description: r.description,
      })),
  );
  return {
    ...base,
    id: d.id,
    txn_type: 'Paycheck',
    edit_seq: d.edit_seq,
    date: d.date,
    number: d.to_be_printed ? null : d.number.trim() || null,
    entity_id: d.entity_id,
    account_id: d.account_id,
    is_to_be_printed: d.to_be_printed,
    period_start: d.period_start,
    period_end: d.period_end,
    memo: d.memo.trim() || null,
    amount: paycheckTotals(d, items).net,
    lines,
  };
}

export function paycheckFingerprint(d: PaycheckDraft, items: ItemIndex): string {
  const t = paycheckDraftToTxn(d, items);
  return JSON.stringify({ ...t, lines: t.lines.map((l) => ({ ...l, id: null })) });
}

export function isPaycheckEmpty(d: PaycheckDraft): boolean {
  return !d.entity_id && hasNoLines(d) && !d.memo.trim();
}

/** Save & New keeps the bank account, date and pay period (the next employee is paid alike). */
export function nextPaycheckDraft(d: PaycheckDraft): PaycheckDraft {
  return { ...newPaycheckDraft(d.date, true), account_id: d.account_id, to_be_printed: d.to_be_printed, period_start: d.period_start, period_end: d.period_end };
}

export function paycheckServerErrors(_d: PaycheckDraft, _sent: Txn, err: ApiError): FormErrors {
  const e = noErrors();
  const msg = describeError(err);
  const pe = err.postingError;
  if (err.code === 'closed_period') e.header.date = msg;
  else if (pe?.code === 'MissingAccount' || pe?.code === 'WrongAccountType') e.header.account = msg;
  else if (pe?.code === 'MissingEntity' || pe?.code === 'WrongEntityKind' || pe?.code === 'UnknownEntity') e.header.entity = msg;
  else if (err.isDuplicate) e.header.number = msg;
  else e.form.push(msg);
  return e;
}
