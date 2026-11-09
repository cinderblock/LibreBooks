// Importing pay runs from a payroll provider's CSV (Gusto's payroll journal,
// ADP's payroll register, and the like) as plain data. Providers name their
// columns differently and change them, so nothing here is one provider's
// layout: the file's columns are mapped to roles (the check date, the
// employee, a payroll item's amount or hours…), guessed from their headers
// and the company's payroll items, then corrected by the person. Each data row
// becomes one paycheck; the whole run is saved together.
//
// Amount conventions: providers print withholdings both as positive numbers
// and as negatives; a withholding or company item's amount is taken as its
// size (a paycheck line is always in the item's own sense). An earnings
// column keeps its sign, so a negative correction stays one.

import { blankLine, blankTxn } from '~/api/blank';
import type { Entity, PayrollItem, Txn, TxnSummary } from '~/api/types';
import { isIsoDate, ymd, type IsoDate } from '~/lib/dates';
import { backSolveRate, parseMoney, sumCents, type Cents } from '~/lib/money';
import { normalizeDecimalText } from '~/lib/decimal';
import { payrollEffect } from '~/lib/payroll';

// ---- CSV ---------------------------------------------------------------------

/** The delimiter a file uses: whichever of comma, semicolon or tab splits its first lines most evenly. */
export function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
  let best = ',';
  let bestScore = -1;
  for (const d of [',', ';', '\t']) {
    const counts = lines.map((l) => splitOutsideQuotes(l, d));
    const max = Math.max(0, ...counts);
    const score = max * counts.filter((c) => c === max).length;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

function splitOutsideQuotes(line: string, d: string): number {
  let n = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === d && !quoted) n++;
  }
  return n;
}

/** RFC 4180: quoted fields (with doubled quotes and line breaks inside), CRLF or LF, a leading BOM dropped. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): string[][] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/**
 * The header row: among the first rows, the one with the most text (not
 * numbers or dates) cells. Exports often open with a title and a date line.
 */
export function detectHeaderRow(rows: readonly string[][]): number {
  let best = 0;
  let bestScore = -1;
  rows.slice(0, 12).forEach((r, i) => {
    const text = r.filter((c) => c.trim() && parseAmount(c) === null && parseCsvDate(c) === null).length;
    if (text > bestScore) {
      best = i;
      bestScore = text;
    }
  });
  return best;
}

/** "$1,234.56", "(12.00)", "-12.00", "1234" → cents; blank → 0; anything else → null. */
export function parseAmount(text: string): Cents | null {
  const t = text.trim().replace(/−/g, '-');
  if (!t || t === '-' || t === '—') return 0;
  const r = parseMoney(t);
  return r.ok ? r.cents : null;
}

/** "2026-10-31", "10/31/2026", "10/31/26", "31.10.2026" → ISO; else null. US month-first for slashes, as the providers' US exports are. */
export function parseCsvDate(text: string): IsoDate | null {
  const t = text.trim();
  if (!t) return null;
  const iso = t.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && isIsoDate(iso)) return iso;
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t);
  if (m) {
    const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const d = ymd(y, Number(m[1]), Number(m[2]));
    return isIsoDate(d) ? d : null;
  }
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
  if (m) {
    const d = ymd(Number(m[3]), Number(m[2]), Number(m[1]));
    return isIsoDate(d) ? d : null;
  }
  return null;
}

// ---- Column roles ----------------------------------------------------------------

export type ColumnRole =
  | { kind: 'ignore' }
  | { kind: 'date' }
  | { kind: 'employee' }
  | { kind: 'firstName' }
  | { kind: 'lastName' }
  | { kind: 'number' }
  | { kind: 'periodStart' }
  | { kind: 'periodEnd' }
  | { kind: 'memo' }
  /** Checked against what the lines add up to, not imported. */
  | { kind: 'netPay' }
  | { kind: 'grossPay' }
  | { kind: 'amount'; itemId: string }
  | { kind: 'hours'; itemId: string };

export type Mapping = ColumnRole[];

export const IGNORE: ColumnRole = { kind: 'ignore' };

/** A role as a string, for selects and storage. */
export function roleKey(r: ColumnRole): string {
  return r.kind === 'amount' || r.kind === 'hours' ? `${r.kind}:${r.itemId}` : r.kind;
}

export function roleFromKey(k: string | null | undefined): ColumnRole {
  if (!k) return IGNORE;
  const [kind, itemId] = k.split(':');
  if ((kind === 'amount' || kind === 'hours') && itemId) return { kind, itemId };
  if (kind && ['date', 'employee', 'firstName', 'lastName', 'number', 'periodStart', 'periodEnd', 'memo', 'netPay', 'grossPay'].includes(kind)) return { kind } as ColumnRole;
  return IGNORE;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();

const FIELD_PATTERNS: Array<[RegExp, ColumnRole['kind']]> = [
  [/^(check|pay|payment|payroll|paycheck) date$|^date$|^check ?date$/, 'date'],
  [/^(employee|employee name|employee full name|name|full name|worker|team member)$/, 'employee'],
  [/^(employee )?first name$/, 'firstName'],
  [/^(employee )?last name$/, 'lastName'],
  [/^(check|cheque) (no|num|number)$|^check$|^check #$|^voucher (no|number)$|^document number$/, 'number'],
  [/^(pay )?period (start|begin|beginning|from)( date)?$|^period start date$|^start date$/, 'periodStart'],
  [/^(pay )?period (end|ending|through|to)( date)?$|^end date$/, 'periodEnd'],
  [/^memo$|^notes?$/, 'memo'],
  [/^net( pay| amount| check)?$|^check amount$|^take home( pay)?$|^net pay amount$/, 'netPay'],
  [/^gross( pay| earnings| wages)?$|^total gross( pay)?$|^gross earnings total$/, 'grossPay'],
];

/** Header words that say "the employer's half" and "the employee's half". */
const EMPLOYER = /\b(employer|company|er|co)\b/;
const EMPLOYEE = /\b(employee|ee|withholding|withheld)\b/;

interface ItemSynonyms {
  test: RegExp;
  match: (i: PayrollItem) => boolean;
}

const company = (i: PayrollItem) => payrollEffect(i) === 'CompanyExpense';
const withheld = (i: PayrollItem) => payrollEffect(i) === 'Withholding';

/** Common provider column names for a payroll item, by what the item is. */
const ITEM_SYNONYMS: ItemSynonyms[] = [
  { test: /federal (income )?(tax|withholding)|^fit$|^fitw$|federal income/, match: (i) => i.tax_type === 'FederalWithholding' },
  { test: /additional medicare/, match: (i) => i.tax_type === 'AdditionalMedicare' },
  { test: /social security|oasdi|^ss\b|fica ss/, match: (i) => i.tax_type === 'SocialSecurity' },
  { test: /medicare|^med\b|fica med/, match: (i) => i.tax_type === 'Medicare' },
  { test: /futa|federal unemployment/, match: (i) => i.tax_type === 'FederalUnemployment' },
  { test: /\bsui\b|\bsuta\b|state unemployment|\bui\b/, match: (i) => i.tax_type === 'StateUnemployment' },
  { test: /\bsdi\b|state disability|\bfli\b|family leave/, match: (i) => i.tax_type === 'StateDisability' },
  { test: /state (income )?(tax|withholding)|^sit$|^sitw$/, match: (i) => i.tax_type === 'StateWithholding' },
  { test: /local|city tax|county tax|school district/, match: (i) => i.tax_type === 'LocalIncome' },
  { test: /overtime|^ot\b/, match: (i) => i.wage_type === 'HourlyOvertime' },
  { test: /\bsick\b/, match: (i) => i.wage_type === 'HourlySick' || i.wage_type === 'SalarySick' },
  { test: /vacation|\bpto\b|holiday/, match: (i) => i.wage_type === 'HourlyVacation' || i.wage_type === 'SalaryVacation' },
  { test: /bonus/, match: (i) => i.wage_type === 'Bonus' },
  { test: /commission/, match: (i) => i.wage_type === 'Commission' },
  { test: /^salary|salary$/, match: (i) => i.wage_type === 'Salary' },
  // "Regular" is hourly pay where the company has an hourly item, else salary.
  { test: /^regular|^reg\b|hourly/, match: (i) => i.wage_type === 'Hourly' },
  { test: /^regular|^reg\b|^wages?$/, match: (i) => i.wage_type === 'Salary' },
];

function isHoursHeader(h: string): boolean {
  return /\b(hours|hrs|hour)\b/.test(h);
}

/** The payroll item a header names: the item's own name first, then the providers' usual words for it. */
export function guessItem(header: string, items: readonly PayrollItem[]): PayrollItem | null {
  const h = norm(header).replace(/\b(hours|hrs|hour|amount|amt|current|this period)\b/g, '').replace(/\s+/g, ' ').trim();
  if (!h) return null;
  const active = items.filter((i) => i.is_active);
  const exact = active.find((i) => norm(i.name) === h);
  if (exact) return exact;
  const employerWords = EMPLOYER.test(h);
  const employeeWords = EMPLOYEE.test(h);
  for (const syn of ITEM_SYNONYMS) {
    if (!syn.test.test(h)) continue;
    let candidates = active.filter(syn.match);
    // Social Security, Medicare and the like come in two halves: the header says which.
    if (candidates.length > 1 && employerWords) candidates = candidates.filter(company);
    else if (candidates.length > 1) candidates = candidates.filter(withheld);
    else if (candidates.length === 1 && employerWords && !company(candidates[0]!) && !employeeWords) continue;
    if (candidates.length) return candidates[0]!;
  }
  // The item's name inside the header, or the header inside the name ("401(k)" in "401(k) Employee Deferral").
  const contains = active.filter((i) => norm(i.name).length >= 3 && (h.includes(norm(i.name)) || norm(i.name).includes(h)));
  return contains.length === 1 ? contains[0]! : null;
}

/** A mapping guessed from the headers: paycheck fields by name, payroll items by name or the providers' usual words. */
export function guessMapping(headers: readonly string[], items: readonly PayrollItem[]): Mapping {
  const used = new Set<string>();
  return headers.map((raw) => {
    const h = norm(raw);
    for (const [re, kind] of FIELD_PATTERNS) {
      if (re.test(h) && !used.has(kind)) {
        used.add(kind);
        return { kind } as ColumnRole;
      }
    }
    // Totals the provider adds up are checks, never items.
    if (/\btotal\b/.test(h)) return IGNORE;
    const item = guessItem(raw, items);
    if (!item) return IGNORE;
    if (isHoursHeader(h)) {
      if (item.kind !== 'Wage') return IGNORE;
      const key = `hours:${item.id}`;
      if (used.has(key)) return IGNORE;
      used.add(key);
      return { kind: 'hours', itemId: item.id };
    }
    const key = `amount:${item.id}`;
    if (used.has(key)) return IGNORE;
    used.add(key);
    return { kind: 'amount', itemId: item.id };
  });
}

/** A stable key for a file's columns, to remember the mapping the person settled on. */
export function headerSignature(headers: readonly string[]): string {
  return headers.map(norm).join('|');
}

/** Problems with a mapping before any row is read. */
export function mappingProblems(m: Mapping): string[] {
  const out: string[] = [];
  const has = (k: ColumnRole['kind']) => m.some((r) => r.kind === k);
  if (!has('date')) out.push('Map a column to the check date.');
  if (!has('employee') && !(has('firstName') && has('lastName'))) out.push('Map a column to the employee (or to their first and last names).');
  if (!m.some((r) => r.kind === 'amount')) out.push('Map at least one column to a payroll item.');
  const seen = new Set<string>();
  for (const r of m) {
    if (r.kind === 'ignore') continue;
    const k = roleKey(r);
    if (seen.has(k)) out.push('Two columns are mapped to the same thing; each can be used once.');
    seen.add(k);
  }
  return [...new Set(out)];
}

// ---- Rows to paychecks --------------------------------------------------------------

export interface ImportRow {
  /** The row's position among the data rows, from 0. */
  index: number;
  employeeName: string;
  employee: Entity | null;
  date: IsoDate | null;
  txn: Txn | null;
  gross: Cents;
  withheld: Cents;
  net: Cents;
  /** What the file says net pay is, when a column is mapped to it. */
  fileNet: Cents | null;
  fileGross: Cents | null;
  problems: string[];
  /** Notes that don't stop the import (net pay differs, possible duplicate). */
  warnings: string[];
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** "Lee, Dana" and "Dana Lee" both find Dana Lee; a middle initial doesn't stop it. */
export function matchEmployee(name: string, employees: readonly Entity[]): Entity | null {
  const n = fold(name);
  if (!n) return null;
  const pool = employees.filter((e) => e.kind === 'Employee');
  const byName = (want: string) => pool.find((e) => fold(e.full_name) === want || fold(e.name) === want);
  const direct = byName(n);
  if (direct) return direct;
  if (name.includes(',')) {
    const [last, first] = name.split(',', 2).map((x) => fold(x ?? ''));
    const flipped = byName(`${first} ${last}`.trim());
    if (flipped) return flipped;
  }
  const words = n.split(' ').filter((w) => w.length > 1);
  if (words.length >= 2) {
    const first = words[0]!;
    const last = words[words.length - 1]!;
    const loose = pool.filter((e) => {
      const ew = fold(e.full_name).split(' ');
      return ew[0] === first && ew[ew.length - 1] === last;
    });
    if (loose.length === 1) return loose[0]!;
  }
  return null;
}

export interface BuildOptions {
  items: ReadonlyMap<string, PayrollItem>;
  employees: readonly Entity[];
  account_id: string | null;
  /** Use the file's check numbers (when mapped) or leave paychecks to be printed. */
  numbers: 'file' | 'print' | 'none';
  /** Paychecks already in the books, to flag a file imported twice. */
  existing?: readonly TxnSummary[];
}

/** Each data row as a paycheck (or why it can't be one). Rows with no employee and no amounts (totals, blank lines) are left out. */
export function buildImport(data: readonly string[][], mapping: Mapping, o: BuildOptions): ImportRow[] {
  const col = (k: ColumnRole['kind']) => mapping.findIndex((r) => r.kind === k);
  const at = (row: readonly string[], i: number) => (i >= 0 ? (row[i] ?? '').trim() : '');
  const iDate = col('date');
  const iEmp = col('employee');
  const iFirst = col('firstName');
  const iLast = col('lastName');
  const iNum = col('number');
  const iStart = col('periodStart');
  const iEnd = col('periodEnd');
  const iMemo = col('memo');
  const iNet = col('netPay');
  const iGross = col('grossPay');
  const out: ImportRow[] = [];
  data.forEach((row, index) => {
    const name = iEmp >= 0 ? at(row, iEmp) : [at(row, iFirst), at(row, iLast)].filter(Boolean).join(' ');
    const problems: string[] = [];
    const warnings: string[] = [];
    // Lines: one per mapped item column with an amount; hours ride on their wage item's line.
    const amounts = new Map<string, Cents>();
    const hours = new Map<string, string>();
    mapping.forEach((r, i) => {
      if (r.kind === 'amount') {
        const a = parseAmount(at(row, i));
        if (a === null) problems.push(`"${at(row, i)}" in column ${i + 1} isn't an amount.`);
        else if (a !== 0) amounts.set(r.itemId, (amounts.get(r.itemId) ?? 0) + a);
      } else if (r.kind === 'hours') {
        const h = normalizeDecimalText(at(row, i));
        if (at(row, i) && h === null) problems.push(`"${at(row, i)}" in column ${i + 1} isn't a number of hours.`);
        else if (h && Number(h) !== 0) hours.set(r.itemId, h);
      }
    });
    if (!name && amounts.size === 0) return;
    // A totals row (the provider's sum at the bottom, or per department).
    const TOTAL = /^(total|totals|grand total|company total|report total)\b/i;
    if (TOTAL.test(name) || TOTAL.test((row.find((c) => c.trim()) ?? '').trim())) return;
    const employee = matchEmployee(name, o.employees);
    if (!name) problems.push('No employee name.');
    else if (!employee) problems.push(`No employee called "${name}": add them in the Employee Center, or fix the name.`);
    const rawDate = at(row, iDate);
    const date = parseCsvDate(rawDate);
    if (!date) problems.push(rawDate ? `"${rawDate}" isn't a date.` : 'No check date.');
    const lines = [...amounts].map(([itemId, raw]) => {
      const item = o.items.get(itemId);
      const amount = item && payrollEffect(item) !== 'Earning' ? Math.abs(raw) : raw;
      const h = hours.get(itemId) ?? null;
      return { ...blankLine('Payroll'), payroll_item_id: itemId, amount, quantity: h, rate: h ? backSolveRate(amount, h, 4) : null };
    });
    for (const [itemId, h] of hours) {
      if (!amounts.has(itemId)) warnings.push(`${h} hours of ${o.items.get(itemId)?.name ?? 'an item'} with no amount were left out.`);
    }
    if (!lines.length) problems.push('No payroll item amounts on this row.');
    const sum = (f: (i: PayrollItem) => boolean) => sumCents(lines.filter((l) => f(o.items.get(l.payroll_item_id!)!)).map((l) => l.amount));
    const gross = sum((i) => payrollEffect(i) === 'Earning');
    const withheldTotal = sum((i) => payrollEffect(i) === 'Withholding');
    const net = gross - withheldTotal;
    if (net < 0) problems.push("Net pay comes to less than zero; check the columns' mapping.");
    const fileNet = iNet >= 0 ? parseAmount(at(row, iNet)) : null;
    const fileGross = iGross >= 0 ? parseAmount(at(row, iGross)) : null;
    if (fileNet !== null && fileNet !== net) warnings.push(`The file's net pay is ${(fileNet / 100).toFixed(2)}, the mapped columns come to ${(net / 100).toFixed(2)}: a column may be unmapped.`);
    if (fileGross !== null && fileGross !== gross) warnings.push(`The file's gross pay is ${(fileGross / 100).toFixed(2)}, the mapped earnings come to ${(gross / 100).toFixed(2)}.`);
    if (employee && date && o.existing?.some((t) => t.entity_id === employee.id && t.date === date && t.amount === net && !t.is_void)) {
      warnings.push('A paycheck for this employee, date and amount is already in the books: imported before?');
    }
    let txn: Txn | null = null;
    if (!problems.length && employee && date) {
      const t = blankTxn('Paycheck', date);
      t.entity_id = employee.id;
      t.account_id = o.account_id;
      const start = parseCsvDate(at(row, iStart));
      const end = parseCsvDate(at(row, iEnd));
      t.period_start = start;
      t.period_end = end;
      const num = at(row, iNum);
      t.number = o.numbers === 'file' && num ? num : null;
      t.is_to_be_printed = o.numbers === 'print';
      t.memo = at(row, iMemo) || null;
      t.lines = lines;
      t.amount = net;
      txn = t;
    }
    out.push({ index, employeeName: name, employee, date, txn, gross, withheld: withheldTotal, net, fileNet, fileGross, problems, warnings });
  });
  return out;
}
