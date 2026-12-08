// TanStack Query keys, all under `['c', companyId, …]` so switching companies or
// a catch-all invalidation is one prefix.

import type { QueryClient } from '@tanstack/react-query';
import type { TxnQuery } from './client';
import type { AttachmentQuery, ChangeEvent, CompanyId, DateRange, FeedQuery, ListName, ListQuery, ReportRequest, SavedKind } from './types';

export const qk = {
  company: (co: CompanyId) => ['c', co] as const,
  info: (co: CompanyId) => ['c', co, 'info'] as const,
  listAll: (co: CompanyId, list: ListName) => ['c', co, 'list', list] as const,
  list: (co: CompanyId, list: ListName, q: ListQuery = {}) => ['c', co, 'list', list, q] as const,
  /** One record (`GET /:list/:id`), under `listAll` so a list change refreshes it. */
  record: (co: CompanyId, list: ListName, id: string) => ['c', co, 'list', list, 'record', id] as const,
  txnsAll: (co: CompanyId) => ['c', co, 'txns'] as const,
  txns: (co: CompanyId, q: TxnQuery = {}) => ['c', co, 'txns', q] as const,
  txn: (co: CompanyId, id: string) => ['c', co, 'txn', id] as const,
  registerAll: (co: CompanyId) => ['c', co, 'register'] as const,
  register: (co: CompanyId, accountId: string, range: Partial<DateRange> = {}) => ['c', co, 'register', accountId, range] as const,
  balancesAll: (co: CompanyId) => ['c', co, 'balances'] as const,
  balances: (co: CompanyId, range: Partial<DateRange> = {}) => ['c', co, 'balances', range] as const,
  /** Under `balancesAll`, so every transaction change refreshes it with the account balances. */
  nameBalances: (co: CompanyId) => ['c', co, 'balances', 'names'] as const,
  open: (co: CompanyId, entityId: string, kind: string) => ['c', co, 'open', entityId, kind] as const,
  openAll: (co: CompanyId) => ['c', co, 'open'] as const,
  /** `GET /txns/:id/fulfilment`; the whole family goes stale on any transaction change (the event names only the changed id, not the order it draws on). */
  fulfilmentAll: (co: CompanyId) => ['c', co, 'fulfilment'] as const,
  fulfilment: (co: CompanyId, id: string) => ['c', co, 'fulfilment', id] as const,
  nextNumber: (co: CompanyId, type: string, accountId: string | null) => ['c', co, 'next-number', type, accountId] as const,
  undeposited: (co: CompanyId) => ['c', co, 'undeposited'] as const,
  /** Payroll's derived reads (last paychecks, liabilities, year-to-date): stale on any transaction change. */
  payrollAll: (co: CompanyId) => ['c', co, 'payroll'] as const,
  lastPaychecks: (co: CompanyId) => ['c', co, 'payroll', 'last'] as const,
  payrollLiabilities: (co: CompanyId, range: Partial<DateRange>) => ['c', co, 'payroll', 'liabilities', range] as const,
  payrollYtd: (co: CompanyId, employeeId: string, asOf: string, exclude: string | null) => ['c', co, 'payroll', 'ytd', employeeId, asOf, exclude] as const,
  reportCatalog: (co: CompanyId) => ['c', co, 'reports'] as const,
  reportsAll: (co: CompanyId) => ['c', co, 'report'] as const,
  report: (co: CompanyId, req: ReportRequest) => ['c', co, 'report', req] as const,
  history: (co: CompanyId, id: string) => ['c', co, 'history', id] as const,
  reconcileAll: (co: CompanyId) => ['c', co, 'reconcile'] as const,
  reconcileOverview: (co: CompanyId, accountId: string) => ['c', co, 'reconcile', 'account', accountId] as const,
  reconciliation: (co: CompanyId, id: string) => ['c', co, 'reconcile', 'id', id] as const,
  feedsAll: (co: CompanyId) => ['c', co, 'feeds'] as const,
  feedsSummary: (co: CompanyId) => ['c', co, 'feeds', 'summary'] as const,
  feedTxns: (co: CompanyId, q: FeedQuery = {}) => ['c', co, 'feeds', 'txns', q] as const,
  feedCandidates: (co: CompanyId, id: string) => ['c', co, 'feeds', 'candidates', id] as const,
  feedConnections: (co: CompanyId) => ['c', co, 'feeds', 'connections'] as const,
  feedRules: (co: CompanyId) => ['c', co, 'feeds', 'rules'] as const,
  savedAll: (co: CompanyId) => ['c', co, 'saved'] as const,
  saved: (co: CompanyId, kind: SavedKind) => ['c', co, 'saved', kind] as const,
  memorizedDue: (co: CompanyId) => ['c', co, 'memorized-due'] as const,
  closingDate: (co: CompanyId) => ['c', co, 'closing-date'] as const,
  backupsAll: (co: CompanyId) => ['c', co, 'backups'] as const,
  backups: (co: CompanyId) => ['c', co, 'backups', 'list'] as const,
  backupsStatus: (co: CompanyId) => ['c', co, 'backups', 'status'] as const,
  attachmentsAll: (co: CompanyId) => ['c', co, 'attachments'] as const,
  attachments: (co: CompanyId, q: AttachmentQuery = {}) => ['c', co, 'attachments', q] as const,
  qbdAll: (co: CompanyId) => ['c', co, 'qbd'] as const,
  /** `ImportStatus`: settings, what's set, the running job and the last reports in one. */
  qbdStatus: (co: CompanyId) => ['c', co, 'qbd', 'status'] as const,
  qbdParity: (co: CompanyId) => ['c', co, 'qbd', 'parity'] as const,
  hoursAll: (co: CompanyId) => ['c', co, 'hours'] as const,
  hoursExchange: (co: CompanyId) => ['c', co, 'hours', 'settings'] as const,
  hoursStatus: (co: CompanyId) => ['c', co, 'hours', 'status'] as const,
  integrationTokens: (co: CompanyId) => ['c', co, 'hours', 'tokens'] as const,
};

/** Server-level keys (no company): who's signed in, users, the server itself. */
export const sk = {
  session: ['session'] as const,
  users: ['users'] as const,
  user: (id: string) => ['users', id] as const,
  enrollments: ['enrollments'] as const,
  me: ['me'] as const,
  passkeys: ['me', 'passkeys'] as const,
  devices: ['me', 'devices'] as const,
  sessions: ['me', 'sessions'] as const,
  /** What I sent as feedback (`GET /feedback/mine`). */
  myFeedback: ['me', 'feedback'] as const,
  server: ['server'] as const,
  /** What reaches QuickBooks before a company exists (New company → From QuickBooks). */
  qbdHost: ['qbd-host'] as const,
  serverView: ['server', 'view'] as const,
  secrets: ['server', 'secrets'] as const,
  update: ['server', 'update'] as const,
  tunnel: ['server', 'tunnel'] as const,
  serverBackups: ['server', 'backups'] as const,
};

/** Everything that depends on transactions' postings. */
export function invalidateTxnDerived(qc: QueryClient, co: CompanyId, txnId?: string) {
  void qc.invalidateQueries({ queryKey: qk.txnsAll(co) });
  void qc.invalidateQueries({ queryKey: qk.registerAll(co) });
  void qc.invalidateQueries({ queryKey: qk.balancesAll(co) });
  void qc.invalidateQueries({ queryKey: qk.openAll(co) });
  void qc.invalidateQueries({ queryKey: qk.fulfilmentAll(co) });
  void qc.invalidateQueries({ queryKey: qk.undeposited(co) });
  void qc.invalidateQueries({ queryKey: qk.payrollAll(co) });
  void qc.invalidateQueries({ queryKey: qk.reconcileAll(co) });
  void qc.invalidateQueries({ queryKey: qk.reportsAll(co) });
  void qc.invalidateQueries({ queryKey: ['c', co, 'next-number'] });
  if (txnId) {
    void qc.invalidateQueries({ queryKey: qk.txn(co, txnId) });
    void qc.invalidateQueries({ queryKey: qk.history(co, txnId) });
  }
}

const LIST_OF_KIND: Record<string, ListName> = {
  account: 'accounts',
  entity: 'entities',
  item: 'items',
  class: 'classes',
  terms: 'terms',
  payment_method: 'payment-methods',
  sales_tax_code: 'sales-tax-codes',
  sales_rep: 'sales-reps',
  type: 'types',
  payroll_item: 'payroll-items',
};

/** The change-event `kind` the server emits for a list's records (`account`, `entity`, `payment_method`…). */
export function eventKindOf(list: ListName): string {
  return Object.entries(LIST_OF_KIND).find(([, l]) => l === list)![0];
}

/**
 * What a server change event makes stale. Kinds we don't recognise invalidate
 * the whole company: correct, if heavy, until the event vocabulary settles.
 */
export function invalidateForEvent(qc: QueryClient, co: CompanyId, e: ChangeEvent) {
  if (e.kind === 'txn') {
    invalidateTxnDerived(qc, co, e.id);
    return;
  }
  const list = LIST_OF_KIND[e.kind];
  if (list) {
    void qc.invalidateQueries({ queryKey: qk.listAll(co, list) });
    // Names and accounts show up inside registers, reports and transaction lists.
    if (list === 'accounts' || list === 'entities' || list === 'items') invalidateTxnDerived(qc, co);
    return;
  }
  if (e.kind === 'company' || e.kind === 'info') {
    void qc.invalidateQueries({ queryKey: qk.info(co) });
    void qc.invalidateQueries({ queryKey: qk.closingDate(co) });
    return;
  }
  if (e.kind === 'attachment') {
    void qc.invalidateQueries({ queryKey: qk.attachmentsAll(co) });
    return;
  }
  if (e.kind === 'backup') {
    void qc.invalidateQueries({ queryKey: qk.backupsAll(co) });
    void qc.invalidateQueries({ queryKey: sk.server });
    return;
  }
  if (e.kind === 'import') {
    // A job (`id` sync | parity) `started`, reported `progress`, `finished` or
    // `failed`. While a job runs the status query long-polls and the server
    // answers it on every progress step, so an event joins the request in
    // flight rather than cancelling it (`cancelRefetch: false`); when nothing
    // is in flight (a job started elsewhere, or by the Web Connector's
    // schedule) it refetches at once.
    void qc.invalidateQueries({ queryKey: qk.qbdAll(co) }, { cancelRefetch: false });
    // A sync that finished, or failed part-way, changed the books (progress
    // ticks don't; a parity check only reads).
    if (e.id === 'sync' && (e.action === 'finished' || e.action === 'failed')) invalidateTxnDerived(qc, co);
    return;
  }
  if (e.kind === 'user' || e.kind === 'enrolment') {
    void qc.invalidateQueries({ queryKey: sk.users });
    void qc.invalidateQueries({ queryKey: sk.enrollments });
    void qc.invalidateQueries({ queryKey: sk.me });
    return;
  }
  if (e.kind === 'server') {
    void qc.invalidateQueries({ queryKey: sk.server });
    return;
  }
  if (e.kind.startsWith('feed')) {
    void qc.invalidateQueries({ queryKey: qk.feedsAll(co) });
    // A match or add marks a register line as downloaded.
    void qc.invalidateQueries({ queryKey: qk.registerAll(co) });
    return;
  }
  if (e.kind === 'saved' || e.kind === 'memorized') {
    void qc.invalidateQueries({ queryKey: qk.savedAll(co) });
    void qc.invalidateQueries({ queryKey: qk.memorizedDue(co) });
    return;
  }
  void qc.invalidateQueries({ queryKey: qk.company(co) });
}
