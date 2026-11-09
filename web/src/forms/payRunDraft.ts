// A pay run as plain data (Employees › Pay Employees): one paycheck per active
// employee, each filled in from that employee's last paycheck, with the run's
// check date, pay period and bank account over all of them. Reviewed together
// and saved together (`POST /payroll/pay-run`, all or nothing).

import type { Entity, Txn } from '~/api/types';
import { addDays, type IsoDate } from '~/lib/dates';
import { isHourly } from '~/lib/payroll';
import { formatMoney, type Cents } from '~/lib/money';
import {
  fromLastPaycheck,
  hasNoLines,
  newPaycheckDraft,
  nextPeriod,
  paycheckDraftToTxn,
  paycheckTotals,
  recalc,
  setPayHours,
  validatePaycheck,
  type ItemIndex,
  type PayTotals,
  type PaycheckDraft,
} from './paycheckDraft';
import { hasErrors, type FormErrors } from './model';

export interface RunRow {
  employee: Entity;
  selected: boolean;
  draft: PaycheckDraft;
  /** The paycheck it was filled from, if the employee was paid before. */
  last: Txn | null;
}

export interface RunHeader {
  account_id: string | null;
  date: IsoDate;
  period_start: IsoDate | null;
  period_end: IsoDate | null;
  /** Assign check numbers from `first_number` up, or leave them to be printed. */
  method: 'assign' | 'print';
  first_number: string;
}

/**
 * The run's default pay period: the next period after the latest one any
 * employee was last paid for, else the two weeks ending on the check date.
 */
export function defaultPeriod(last: readonly Txn[], date: IsoDate): { start: IsoDate; end: IsoDate } {
  const ends = last.filter((t) => t.period_start && t.period_end).sort((a, b) => (a.period_end! < b.period_end! ? 1 : -1));
  const latest = ends[0];
  const p = latest ? nextPeriod(latest.period_start ?? null, latest.period_end ?? null) : null;
  return p ?? { start: addDays(date, -13), end: date };
}

/** One row per active employee, by name; those paid before start selected and filled in. */
export function buildRun(employees: readonly Entity[], last: ReadonlyMap<string, Txn>, items: ItemIndex, header: RunHeader): RunRow[] {
  return employees
    .filter((e) => e.kind === 'Employee' && e.is_active)
    .sort((a, b) => a.full_name.localeCompare(b.full_name))
    .map((employee) => {
      const prev = last.get(employee.id) ?? null;
      const blank = { ...newPaycheckDraft(header.date, false), entity_id: employee.id };
      const draft = prev ? fromLastPaycheck(blank, prev, items) : blank;
      return { employee, selected: !!prev && !hasNoLines(draft), draft, last: prev };
    });
}

/** The first hourly earnings line's hours: what the run's Hours column edits. */
export function runHours(r: RunRow, items: ItemIndex): string | null {
  const row = r.draft.earnings.find((x) => x.payroll_item_id && isHourly(items.get(x.payroll_item_id)));
  return row ? row.quantity : null;
}

export function setRunHours(r: RunRow, hours: string, items: ItemIndex): RunRow {
  let done = false;
  const earnings = r.draft.earnings.map((x) => {
    if (done || !x.payroll_item_id || !isHourly(items.get(x.payroll_item_id))) return x;
    done = true;
    return setPayHours(x, hours);
  });
  return { ...r, draft: recalc({ ...r.draft, earnings }, items) };
}

export function rowTotals(r: RunRow, items: ItemIndex): PayTotals {
  return paycheckTotals(r.draft, items);
}

export interface RunTotals {
  count: number;
  gross: Cents;
  taxes: Cents;
  deductions: Cents;
  net: Cents;
  companyCost: Cents;
}

export function runTotals(rows: readonly RunRow[], items: ItemIndex): RunTotals {
  const out: RunTotals = { count: 0, gross: 0, taxes: 0, deductions: 0, net: 0, companyCost: 0 };
  for (const r of rows) {
    if (!r.selected) continue;
    const t = rowTotals(r, items);
    out.count++;
    out.gross += t.gross;
    out.taxes += t.employeeTaxes;
    out.deductions += t.deductions;
    out.net += t.net;
    out.companyCost += t.companyTaxes + t.contributions;
  }
  return out;
}

/** "1042" → "1043", keeping leading zeros; null when it isn't a number. */
export function nextCheckNumber(n: string): string | null {
  const m = /^(.*?)(\d+)$/.exec(n.trim());
  if (!m) return null;
  const digits = m[2]!;
  const next = (BigInt(digits) + 1n).toString().padStart(digits.length, '0');
  return `${m[1]}${next}`;
}

/** The run header applied to one row's draft. */
export function withHeader(d: PaycheckDraft, h: RunHeader, number: string): PaycheckDraft {
  return { ...d, account_id: h.account_id, date: h.date, period_start: h.period_start, period_end: h.period_end, to_be_printed: h.method === 'print', number: h.method === 'print' ? '' : number, numberIsAuto: false };
}

export interface RunProblems {
  /** Header problems (no bank account, no date). */
  header: string[];
  /** Per employee id: that paycheck's errors. */
  rows: Map<string, FormErrors>;
}

/** The paychecks to save, in row order, numbered from the first check number; or what's wrong. */
export function buildPaychecks(rows: readonly RunRow[], h: RunHeader, items: ItemIndex): { txns: Txn[]; problems: RunProblems } {
  const problems: RunProblems = { header: [], rows: new Map() };
  if (!h.account_id) problems.header.push('Choose the bank account to pay from.');
  if (!h.date) problems.header.push('Enter the check date.');
  if (h.period_start && h.period_end && h.period_start > h.period_end) problems.header.push('The pay period ends before it starts.');
  if (h.method === 'assign' && h.first_number.trim() && nextCheckNumber(h.first_number) === null) problems.header.push('The first check number must end in digits.');
  const selected = rows.filter((r) => r.selected);
  if (!selected.length) problems.header.push('Select at least one employee to pay.');
  let number = h.first_number.trim();
  const txns: Txn[] = [];
  for (const r of selected) {
    const d = withHeader(r.draft, h, number);
    const e = validatePaycheck(d, items);
    // The header's own problems are reported once, above.
    delete e.header.account;
    delete e.header.date;
    delete e.header.period_end;
    if (hasErrors(e)) problems.rows.set(r.employee.id, e);
    txns.push(paycheckDraftToTxn(d, items));
    if (number) number = nextCheckNumber(number) ?? number;
  }
  return { txns, problems };
}

export function describeRow(r: RunRow, items: ItemIndex): string {
  const t = rowTotals(r, items);
  return `${r.employee.full_name}: ${formatMoney(t.net)} net`;
}
