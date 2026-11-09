// Payroll liabilities as plain data: Pay Payroll Liabilities' rows (what each
// liability item owes for a period, from `GET /payroll/liabilities`) turned
// into one liability check per payee, and the liability check form's draft
// (payroll item lines, and expense lines for penalties and interest).

import { blankLine, blankTxn } from '~/api/blank';
import { describeError, type ApiError } from '~/api/errors';
import type { LiabilityBalance, PayrollItem, Txn } from '~/api/types';
import type { IsoDate } from '~/lib/dates';
import { sumCents, type Cents } from '~/lib/money';
import { withTrailingBlank } from '~/inputs/gridRows';
import { noErrors, putGridError, type FormErrors } from './model';

// ---- Pay Payroll Liabilities ---------------------------------------------------

export interface LiabilityRow {
  balance: LiabilityBalance;
  /** Who the check goes to: the item's agency, or one chosen here. */
  payee_id: string | null;
  selected: boolean;
  /** Amount to pay; starts at the balance. */
  amount: Cents;
}

/** Rows for what is owed, keeping choices already made for the same item. */
export function liabilityRows(balances: readonly LiabilityBalance[], prev: readonly LiabilityRow[] = []): LiabilityRow[] {
  return balances
    .filter((b) => b.balance !== 0 || b.accrued !== 0)
    .map((b) => {
      const old = prev.find((r) => r.balance.payroll_item_id === b.payroll_item_id);
      const amount = old && old.balance.balance === b.balance ? old.amount : b.balance;
      return { balance: b, payee_id: old?.payee_id ?? b.agency_id, selected: old?.selected ?? false, amount };
    });
}

export function selectLiability(rows: readonly LiabilityRow[], itemId: string, selected: boolean): LiabilityRow[] {
  return rows.map((r) => (r.balance.payroll_item_id === itemId ? { ...r, selected } : r));
}

/** Select every row a payee is owed (QBD selects by payee too). */
export function selectPayee(rows: readonly LiabilityRow[], payeeId: string | null, selected: boolean): LiabilityRow[] {
  return rows.map((r) => (r.payee_id === payeeId ? { ...r, selected } : r));
}

export function setLiabilityAmount(rows: readonly LiabilityRow[], itemId: string, amount: Cents): LiabilityRow[] {
  return rows.map((r) => (r.balance.payroll_item_id === itemId ? { ...r, amount, selected: amount !== 0 ? true : r.selected } : r));
}

export function setLiabilityPayee(rows: readonly LiabilityRow[], itemId: string, payee_id: string | null): LiabilityRow[] {
  return rows.map((r) => (r.balance.payroll_item_id === itemId ? { ...r, payee_id } : r));
}

export interface LiabilityTotals {
  balance: Cents;
  selected: number;
  toPay: Cents;
  payees: number;
}

export function liabilityTotals(rows: readonly LiabilityRow[]): LiabilityTotals {
  const sel = rows.filter((r) => r.selected);
  return {
    balance: sumCents(rows.map((r) => r.balance.balance)),
    selected: sel.length,
    toPay: sumCents(sel.map((r) => r.amount)),
    payees: new Set(sel.map((r) => r.payee_id)).size,
  };
}

export interface LiabilityPayment {
  account_id: string | null;
  date: IsoDate;
  period_start: IsoDate | null;
  period_end: IsoDate | null;
  method: 'assign' | 'print';
  first_number: string;
  memo: string;
}

/** What's wrong before checks can be written, or null. */
export function validateLiabilityPayment(rows: readonly LiabilityRow[], p: LiabilityPayment): string | null {
  const sel = rows.filter((r) => r.selected);
  if (!sel.length) return 'Select the liabilities to pay.';
  if (!p.account_id) return 'Choose the bank account to pay from.';
  if (sel.some((r) => !r.payee_id)) return 'Every selected liability needs a payee: choose one, or set the agency on its payroll item.';
  if (sel.some((r) => r.amount <= 0)) return 'Amounts to pay must be more than zero.';
  return null;
}

function bump(n: string): string {
  const m = /^(.*?)(\d+)$/.exec(n);
  if (!m) return n;
  return `${m[1]}${(BigInt(m[2]!) + 1n).toString().padStart(m[2]!.length, '0')}`;
}

/** One liability check per payee, lines in the rows' order, numbered from the first check number. */
export function buildLiabilityChecks(rows: readonly LiabilityRow[], p: LiabilityPayment): Txn[] {
  const byPayee = new Map<string, LiabilityRow[]>();
  for (const r of rows) {
    if (!r.selected || !r.payee_id) continue;
    byPayee.set(r.payee_id, [...(byPayee.get(r.payee_id) ?? []), r]);
  }
  let number = p.first_number.trim();
  const out: Txn[] = [];
  for (const [payee, rs] of byPayee) {
    const t = blankTxn('LiabilityCheck', p.date);
    t.account_id = p.account_id;
    t.entity_id = payee;
    t.period_start = p.period_start;
    t.period_end = p.period_end;
    t.is_to_be_printed = p.method === 'print';
    t.number = p.method === 'print' ? null : number || null;
    t.memo = p.memo.trim() || null;
    t.lines = rs.map((r) => ({ ...blankLine('Payroll'), payroll_item_id: r.balance.payroll_item_id, amount: r.amount }));
    t.amount = sumCents(rs.map((r) => r.amount));
    out.push(t);
    if (number && p.method === 'assign') number = bump(number);
  }
  return out;
}

// ---- The liability check form ----------------------------------------------------

export interface LiabilityLineRow {
  key: string;
  lineId: string | null;
  payroll_item_id: string | null;
  amount: Cents | null;
  memo: string;
}

export interface ExpenseLineRow {
  key: string;
  lineId: string | null;
  account_id: string | null;
  amount: Cents | null;
  memo: string;
}

export interface LiabilityCheckDraft {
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
  items: LiabilityLineRow[];
  expenses: ExpenseLineRow[];
  base: Txn | null;
}

export const blankLiabilityLine = (): LiabilityLineRow => ({ key: crypto.randomUUID(), lineId: null, payroll_item_id: null, amount: null, memo: '' });
export const blankExpenseLine = (): ExpenseLineRow => ({ key: crypto.randomUUID(), lineId: null, account_id: null, amount: null, memo: '' });
export const isBlankLiabilityLine = (r: LiabilityLineRow) => !r.payroll_item_id && !r.amount && !r.memo.trim();
export const isBlankExpenseLine = (r: ExpenseLineRow) => !r.account_id && !r.amount && !r.memo.trim();

export function newLiabilityCheckDraft(date: IsoDate): LiabilityCheckDraft {
  return { id: crypto.randomUUID(), edit_seq: 0, account_id: null, entity_id: null, date, number: '', numberIsAuto: true, to_be_printed: false, period_start: null, period_end: null, memo: '', items: [blankLiabilityLine()], expenses: [blankExpenseLine()], base: null };
}

export function liabilityCheckFromTxn(t: Txn): LiabilityCheckDraft {
  const items = t.lines.filter((l) => l.kind === 'Payroll').map<LiabilityLineRow>((l) => ({ key: l.id, lineId: l.id, payroll_item_id: l.payroll_item_id ?? null, amount: l.amount, memo: l.description ?? '' }));
  const expenses = t.lines.filter((l) => l.kind === 'Account').map<ExpenseLineRow>((l) => ({ key: l.id, lineId: l.id, account_id: l.account_id, amount: l.amount, memo: l.description ?? '' }));
  return {
    id: t.id,
    edit_seq: t.edit_seq,
    account_id: t.account_id,
    entity_id: t.entity_id,
    date: t.date,
    number: t.number ?? '',
    numberIsAuto: false,
    to_be_printed: t.is_to_be_printed,
    period_start: t.period_start ?? null,
    period_end: t.period_end ?? null,
    memo: t.memo ?? '',
    items: withTrailingBlank(items, isBlankLiabilityLine, blankLiabilityLine),
    expenses: withTrailingBlank(expenses, isBlankExpenseLine, blankExpenseLine),
    base: t,
  };
}

export function liabilityCheckTotal(d: Pick<LiabilityCheckDraft, 'items' | 'expenses'>): Cents {
  return sumCents([...d.items.map((r) => r.amount ?? 0), ...d.expenses.map((r) => r.amount ?? 0)]);
}

export function liabilityCheckToTxn(d: LiabilityCheckDraft): Txn {
  const base = d.base ?? blankTxn('LiabilityCheck', d.date);
  const lines = [
    ...d.items.filter((r) => !isBlankLiabilityLine(r)).map((r) => ({ ...blankLine('Payroll'), id: r.lineId ?? r.key, payroll_item_id: r.payroll_item_id, amount: r.amount ?? 0, description: r.memo.trim() || null })),
    ...d.expenses.filter((r) => !isBlankExpenseLine(r)).map((r) => ({ ...blankLine('Account'), id: r.lineId ?? r.key, account_id: r.account_id, amount: r.amount ?? 0, description: r.memo.trim() || null })),
  ];
  return {
    ...base,
    id: d.id,
    txn_type: 'LiabilityCheck',
    edit_seq: d.edit_seq,
    date: d.date,
    number: d.to_be_printed ? null : d.number.trim() || null,
    account_id: d.account_id,
    entity_id: d.entity_id,
    is_to_be_printed: d.to_be_printed,
    period_start: d.period_start,
    period_end: d.period_end,
    memo: d.memo.trim() || null,
    amount: liabilityCheckTotal(d),
    lines,
  };
}

export function validateLiabilityCheck(d: LiabilityCheckDraft, items: ReadonlyMap<string, PayrollItem>, isLiability: (i: PayrollItem) => boolean): FormErrors {
  const e = noErrors();
  if (!d.account_id) e.header.account = 'Choose the bank account';
  if (!d.entity_id) e.header.entity = 'Choose who is paid';
  if (!d.date) e.header.date = 'Enter a date';
  if (d.period_start && d.period_end && d.period_start > d.period_end) e.header.period_end = 'The period ends before it starts';
  let n = 0;
  d.items.forEach((r, i) => {
    if (isBlankLiabilityLine(r)) return;
    n++;
    const item = r.payroll_item_id ? items.get(r.payroll_item_id) : undefined;
    if (!item) putGridError(e, 'items', i, 'item', 'Choose a payroll item');
    else if (!isLiability(item)) putGridError(e, 'items', i, 'item', `${item.name} isn't owed to anyone`);
    if (!r.amount) putGridError(e, 'items', i, 'amount', 'Enter an amount');
  });
  d.expenses.forEach((r, i) => {
    if (isBlankExpenseLine(r)) return;
    n++;
    if (!r.account_id) putGridError(e, 'expenses', i, 'account', 'Choose an account');
    if (!r.amount) putGridError(e, 'expenses', i, 'amount', 'Enter an amount');
  });
  if (!n) e.form.push('Enter at least one line.');
  return e;
}

export function liabilityCheckServerErrors(_d: LiabilityCheckDraft, _sent: Txn, err: ApiError): FormErrors {
  const e = noErrors();
  const msg = describeError(err);
  const pe = err.postingError;
  if (err.code === 'closed_period') e.header.date = msg;
  else if (pe?.code === 'MissingAccount' || pe?.code === 'WrongAccountType') e.header.account = msg;
  else if (pe?.code === 'MissingEntity' || pe?.code === 'WrongEntityKind' || pe?.code === 'UnknownEntity') e.header.entity = msg;
  else e.form.push(msg);
  return e;
}
