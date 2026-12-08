// FIXTURE ONLY: an in-memory implementation of the whole `ApiClient` interface,
// seeded with the synthetic company in ./seed.ts. It behaves like the server
// where the UI can tell: optimistic concurrency (stale `edit_seq` → 409), posting
// errors (422 with a `PostingError`), `in_use` deletes, duplicate names, change
// events after every write, and a little latency so loading states are real.
// State lives only in memory: a reload starts over.

import { blankCompanyInfo, blankLine, blankTxn } from '../blank';
import { ApiError, postingErrorMessage } from '../errors';
import type { ApiClient, EventHandlers, EventSubscription, ExportPaper, FileDownload, OrderKind, TxnQuery } from '../client';
import { clone } from '../json';
import type {
  Account,
  AccountBalance,
  AccountOpening,
  AddRequest,
  AmazonPreview,
  AttachmentQuery,
  AttachmentRecord,
  AuditEntry,
  HoursExchangeSettings,
  ImportSettings,
  Item,
  ItemOpening,
  MergeRequest,
  NameBalance,
  NewEnrolment,
  NewIntegrationToken,
  ParityBody,
  RestoreRequest,
  Role,
  ServerSettings,
  FeedbackItem,
  NewFeedback,
  SyncBody,
  TunnelUpdate,
  UserUpdate,
  CatalogEntry,
  ChangeEvent,
  ClearedStatus,
  CompanyId,
  CompanyInfo,
  NewCompanyImport,
  QbdHost,
  QbdPreview,
  QbdPreviewBody,
  CompanySummary,
  DateRange,
  Entity,
  FeedConnection,
  FeedImportRequest,
  FeedQuery,
  FeedRule,
  Health,
  ImportedCompany,
  ListName,
  ListQuery,
  ListRecords,
  Memorized,
  MemorizedDue,
  OpeningFor,
  Posting,
  PreviewOutcome,
  ReconcileLine,
  ReconcileOverview,
  ReconcileStatus,
  Reconciliation,
  ReconciliationView,
  RegisterLine,
  RegisterResponse,
  ExportFormat,
  Report,
  ReportRequest,
  Saved,
  SavedKind,
  SaveOutcome,
  Session,
  StartReconcile,
  StatementCharge,
  Txn,
  TxnSummary,
  TxnType,
  TxnWithPostings,
  Fulfilment,
  NoticeAcceptance,
  LiabilityBalance,
  PayrollItem,
  TxnLine,
  YtdAmount,
} from '../types';
import { accountTypeOrder, isDebitNormal, naturalBalance } from '~/lib/accountTypes';
import { addDays, addMonths, todayIso } from '~/lib/dates';
import { div, isZero, parseDecimal, toApiString } from '~/lib/decimal';
import { centsToDec } from '~/lib/money';
import { hierarchicalCompare } from '~/lib/tree';
import { payrollEffect } from '~/lib/payroll';
import { EXPORT_FORMAT_INFO, exportFileName, isExportFormat, isExportPaper } from '~/reports/export';
import { reportToCsv } from '~/reports/rows';
import { FixtureAdmin } from './admin';
import { placeholderPdf, placeholderXlsx } from './exportFiles';
import { FixtureFeeds } from './feeds';
import { FixtureHours } from './hours';
import { checkLinks, computeFulfilment, isOrder, type FulfilmentBooks, type LinkBooks } from './orders';
import { fixturePost, type PostingBooks } from './post';
import { FIXTURE_COMPANY_ID, buildSeed, stressNames } from './seed';
import { fixtureCatalog, runFixtureReport } from './reports';

export interface StoredTxn {
  txn: Txn;
  postings: Posting[];
  total: number;
  /** Creation order, the tie-breaker within a day. */
  seq: number;
}

export interface FixtureOptions {
  /** Simulated round-trip time in ms (default 90). */
  latencyMs?: number;
  /** Add thousands of names and a 100k-line register (`?fixtures=stress`). */
  stress?: boolean;
  today?: string;
  /** The demo user's alpha-notice acceptance to start with; `onAlphaNotice` hears each new one (to remember it). */
  alphaNotice?: NoticeAcceptance | null;
  onAlphaNotice?(accepted: NoticeAcceptance): void;
}

type Lists = { [L in ListName]: ListRecords[L][] };

const STRESS_ACCOUNT_ID = '00000000-0000-4000-9fff-000000000001';
const AR_TYPES: TxnType[] = ['Invoice', 'CreditMemo', 'StatementCharge'];
const AP_TYPES: TxnType[] = ['Bill', 'VendorCredit'];
const PAYMENT_TYPES: TxnType[] = ['ReceivePayment', 'BillPaymentCheck', 'BillPaymentCreditCard'];
/** Open items that count *against* a name's balance (what the server's `name_balances` treats as credits). */
const CREDIT_TYPES: TxnType[] = ['CreditMemo', 'ReceivePayment', 'VendorCredit', 'BillPaymentCheck', 'BillPaymentCreditCard'];

export class FixtureApiClient implements ApiClient {
  readonly mode = 'fixtures' as const;
  readonly today: string;
  private readonly latency: number;
  private info: CompanyInfo;
  private lists: Lists;
  private txnStore = new Map<string, StoredTxn>();
  private seq = 0;
  private listeners = new Set<EventHandlers>();
  private audit: AuditEntry[] = [];
  private stressLines: RegisterLine[] | null = null;
  /** Memorized transactions and reports (`/saved/:kind`). */
  private savedDocs: Saved[] = [];
  /** Reconciliations, in progress (finished_at null) and finished. */
  private reconciliations: Reconciliation[] = [];
  /** Register lines a bank feed matched or added (txn id → accounts). */
  private downloaded = new Map<string, Set<string>>();
  private feeds: FixtureFeeds;
  private readonly onAlphaNotice: FixtureOptions['onAlphaNotice'];
  private admin: FixtureAdmin;
  private hours: FixtureHours;
  /** Transactions dated on or before this are locked (`closed_period`). */
  private closing: string | null = null;
  /**
   * Companies made here (`POST /companies`, `POST /companies/import`, a
   * restored backup). The fixture has one set of books; these share it and
   * differ only in their information, so the picker can open them.
   */
  private extraCompanies = new Map<CompanyId, CompanyInfo>();

  constructor(opts: FixtureOptions = {}) {
    this.latency = opts.latencyMs ?? 90;
    this.today = opts.today ?? todayIso();
    const seed = buildSeed(this.today);
    this.info = seed.info;
    this.lists = {
      accounts: seed.accounts,
      entities: seed.entities,
      items: seed.items,
      classes: seed.classes,
      terms: seed.terms,
      'payment-methods': seed.paymentMethods,
      'sales-tax-codes': seed.salesTaxCodes,
      'sales-reps': seed.salesReps,
      types: seed.types,
      'payroll-items': seed.payrollItems,
    };
    if (opts.stress) {
      this.lists.entities.push(...stressNames(5000));
      this.lists.accounts.push({
        ...seed.accounts[0]!,
        id: STRESS_ACCOUNT_ID,
        name: 'Stress Test Checking',
        full_name: 'Stress Test Checking',
        number: '1099',
        role: null,
        description: '100,000 synthetic register lines',
      });
    }
    for (const t of seed.txns) this.loadSeedTxn(t);
    this.feeds = new FixtureFeeds({
      today: this.today,
      accounts: () => this.lists.accounts,
      entities: () => this.lists.entities,
      roleAccount: (role) => this.lists.accounts.find((a) => a.role === role),
      txns: () => [...this.txnStore.values()],
      txn: (id) => this.txnStore.get(id),
      createTxn: (txn) => {
        this.validate(txn);
        const posted = this.post(txn);
        const now = new Date().toISOString();
        const saved: Txn = { ...clone(txn), amount: posted.total, edit_seq: 1, created_at: now, modified_at: now, created_by: 'fixture-user', modified_by: 'fixture-user' };
        const stored = { txn: saved, postings: posted.postings, total: posted.total, seq: this.seq++ };
        this.txnStore.set(saved.id, stored);
        this.record('created', null, saved);
        this.emit('txn', saved.id, 'created');
        return stored;
      },
      deleteTxn: (id) => {
        const s = this.txnStore.get(id);
        if (!s) return;
        this.txnStore.delete(id);
        this.record('deleted', s.txn, null);
        this.emit('txn', id, 'deleted');
      },
      setDownloaded: (txnId, accountId, on) => {
        const set = this.downloaded.get(txnId) ?? new Set<string>();
        if (on) set.add(accountId);
        else set.delete(accountId);
        this.downloaded.set(txnId, set);
        this.emit('txn', txnId, 'updated');
      },
      emit: (kind, id, action) => this.emit(kind, id, action),
    });
    this.admin = new FixtureAdmin({
      today: this.today,
      companyId: FIXTURE_COMPANY_ID,
      companyName: () => this.info.name,
      accounts: () => this.lists.accounts,
      balances: () => this.balanceRows(),
      emit: (kind, id, action) => this.emit(kind, id, action),
      alphaNotice: opts.alphaNotice ?? null,
    });
    this.hours = new FixtureHours(FIXTURE_COMPANY_ID, 'fixture-user');
    this.onAlphaNotice = opts.onAlphaNotice;
  }

  /** The books' closing date lock, as the server applies it to every write: 423 `closed_period` with the date. */
  acceptAlphaNotice(version: number): Promise<NoticeAcceptance> {
    try {
      const accepted = this.admin.acceptAlphaNotice(version);
      this.onAlphaNotice?.(clone(accepted));
      return this.delay(() => accepted);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  private checkClosed(date: string) {
    if (this.closing && date <= this.closing) {
      throw new ApiError(423, 'closed_period', `The books are closed through ${this.closing}; this transaction is dated inside the closed period.`, { closing_date: this.closing });
    }
  }

  // ---- plumbing -------------------------------------------------------------

  private async delay<T>(value: () => T): Promise<T> {
    const ms = this.latency ? this.latency * (0.6 + Math.random() * 0.8) : 0;
    if (ms) await new Promise((r) => setTimeout(r, ms));
    return clone(value());
  }

  private emit(kind: string, id: string, action: string) {
    const ev: ChangeEvent = { kind, id, action };
    setTimeout(() => this.listeners.forEach((h) => h.onChange(ev)), 20);
  }

  private checkCompany(co: CompanyId) {
    if (co !== FIXTURE_COMPANY_ID && !this.extraCompanies.has(co)) throw new ApiError(404, 'not_found', 'No such company');
  }

  private postingBooks(): PostingBooks {
    const accounts = new Map(this.lists.accounts.map((a) => [a.id, a]));
    const items = new Map(this.lists.items.map((i) => [i.id, i]));
    const entities = new Map(this.lists.entities.map((e) => [e.id, e]));
    return {
      account: (id) => accounts.get(id),
      roleAccount: (role) => this.lists.accounts.find((a) => a.role === role),
      item: (id) => items.get(id),
      entity: (id) => entities.get(id),
      txnExists: (id) => this.txnStore.has(id),
      payrollItem: (id) => this.lists['payroll-items'].find((p) => p.id === id),
    };
  }

  private post(txn: Txn): { postings: Posting[]; total: number; sales_tax: number } {
    const r = fixturePost(txn, this.postingBooks());
    if ('code' in r) throw new ApiError(422, 'posting', 'Posting rules refused it', r);
    return r;
  }

  /** Seed transactions carry placeholders the books fill in (payment amounts, deposits). */
  private loadSeedTxn(t: Txn) {
    if (t.txn_type === 'ReceivePayment' && t.amount < 0) {
      const target = this.txnStore.get(t.applications[0]!.target_txn_id);
      t.amount = target?.total ?? 0;
      t.applications[0]!.amount = t.amount;
    }
    if (t.extra && (t.extra as { fixture_sweep_undeposited?: boolean }).fixture_sweep_undeposited) {
      t.extra = null;
      const uf = this.lists.accounts.find((a) => a.role === 'UndepositedFunds')!;
      const deposited = new Set(
        [...this.txnStore.values()].flatMap((s) => s.txn.lines.map((l) => l.linked_txn_id).filter(Boolean)),
      );
      t.lines = [...this.txnStore.values()]
        .filter((s) => s.txn.txn_type === 'ReceivePayment' && s.txn.date <= t.date && !deposited.has(s.txn.id))
        .map((s) => ({
          ...blankLine('DepositLine'),
          account_id: uf.id,
          entity_id: s.txn.entity_id,
          amount: s.total,
          linked_txn_id: s.txn.id,
          payment_method_id: s.txn.payment_method_id,
          check_number: s.txn.number,
        }));
      if (t.lines.length === 0) return;
    }
    const posted = this.post(t);
    t.amount = posted.total;
    t.edit_seq = 1;
    t.created_at = `${t.date}T16:00:00Z`;
    t.modified_at = t.created_at;
    // Bank lines older than a month have cleared (gives the register some ✓s).
    const cutoff = addDays(this.today, -30);
    const postings = posted.postings.map((p) => ({ ...p, cleared: t.date < cutoff ? ('Cleared' as const) : p.cleared }));
    this.txnStore.set(t.id, { txn: t, postings, total: posted.total, seq: this.seq++ });
  }

  // ---- server level ---------------------------------------------------------

  // Fixture mode is always signed in as the demo user; there's nothing to sign in to.
  private noAuth(): Promise<never> {
    return Promise.reject(new ApiError(400, 'invalid', 'Sign-in is not available in fixture mode; you are already the demo user.'));
  }
  loginStart() {
    return this.noAuth();
  }
  loginFinish() {
    return this.noAuth();
  }
  enrolStart() {
    return this.noAuth();
  }
  enrolFinish() {
    return this.noAuth();
  }
  logout(): Promise<void> {
    return this.delay(() => undefined);
  }

  health(): Promise<Health> {
    return this.delay(() => ({ ok: true as const, version: 'fixtures', mode: 'server' as const }));
  }
  session(): Promise<Session> {
    return this.delay(() => ({
      user: { id: 'fixture-user', display_name: 'Demo User', role: 'admin' as const, kind: 'local' as const, alpha_notice: this.admin.alphaNotice() },
      companies: this.summaries(),
      sign_in: false,
      feedback: true,
    }));
  }
  private summaries(): CompanySummary[] {
    return [
      { id: FIXTURE_COMPANY_ID, name: this.info.name, role: 'admin' as const, color: this.info.theme_color },
      ...[...this.extraCompanies].map(([id, info]) => ({ id, name: info.name, role: 'admin' as const, color: info.theme_color })),
    ];
  }
  companies(): Promise<CompanySummary[]> {
    return this.delay(() => this.summaries());
  }
  private infoOf(co: CompanyId): CompanyInfo {
    return co === FIXTURE_COMPANY_ID ? this.info : this.extraCompanies.get(co)!;
  }
  companyInfo(co: CompanyId): Promise<CompanyInfo> {
    this.checkCompany(co);
    return this.delay(() => this.infoOf(co));
  }

  /** The server's checks on a company's information (`POST /companies`, `PUT /info`). */
  private checkInfo(info: CompanyInfo) {
    if (!info.name.trim()) throw new ApiError(400, 'invalid', 'The company needs a name', { field: 'name' });
    if (info.fiscal_year_start_month < 1 || info.fiscal_year_start_month > 12) throw new ApiError(400, 'invalid', 'Month is 1–12', { field: 'fiscal_year_start_month' });
  }

  /** A new company; its books are this fixture's (see `extraCompanies`). */
  private addCompany(info: CompanyInfo): CompanyId {
    const id = crypto.randomUUID();
    this.extraCompanies.set(id, clone(info));
    return id;
  }

  createCompany(info: CompanyInfo, qbd?: NewCompanyImport | null): Promise<CompanySummary> {
    try {
      this.checkInfo(info);
      // Checked before the company is made, as the server does. The fixture
      // has one set of import settings, shared by every company it shows.
      if (qbd) this.admin.putQbdSettings(qbd.settings, qbd.bridge_key);
    } catch (e) {
      return Promise.reject(e);
    }
    const name = info.name.trim();
    const id = this.addCompany({ ...clone(info), name });
    // What `GET /companies` lists for it: the creator is its admin.
    return this.delay(() => ({ id, name, role: 'admin' as const, color: info.theme_color }));
  }

  qbdHost(): Promise<QbdHost> {
    return this.delay(() => ({ sdk_available: false, quickbooks: [] }));
  }

  /** A made-up QuickBooks company behind any bridge with a URL and a key. */
  qbdPreview(body: QbdPreviewBody): Promise<QbdPreview> {
    return this.delay(() => this.admin.qbdPreview(body, this.summaries()));
  }

  /**
   * Any file passes for a `.lbk` here (the server checks the archive and
   * answers 422 `damaged`); the company is named by `name`, else the file.
   */
  async importCompany(file: File, name?: string | null): Promise<ImportedCompany> {
    if (file.size === 0) throw new ApiError(400, 'invalid', 'no file was sent');
    const companyName = name?.trim() || file.name.replace(/\.lbk$/i, '').trim() || 'Imported company';
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    const sha = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const id = this.addCompany(blankCompanyInfo(companyName));
    const from = { kind: 'librebooks-company', format: 1, app_version: 'fixtures', company_name: companyName, schema_version: 1, created_at: new Date().toISOString(), database_size: file.size, database_sha256: sha };
    return this.delay(() => ({ id, name: companyName, from }));
  }

  // ---- lists ----------------------------------------------------------------

  private sorted<L extends ListName>(list: L): ListRecords[L][] {
    const rows = this.lists[list] as ListRecords[L][];
    if (list === 'accounts') {
      return [...(rows as Account[])].sort(
        (a, b) => accountTypeOrder(a.account_type) - accountTypeOrder(b.account_type) || hierarchicalCompare(a.full_name, b.full_name),
      ) as ListRecords[L][];
    }
    if (rows.length && 'full_name' in (rows[0] as object)) {
      return [...rows].sort((a, b) =>
        hierarchicalCompare((a as { full_name: string }).full_name, (b as { full_name: string }).full_name),
      );
    }
    return [...rows];
  }

  list<L extends ListName>(co: CompanyId, list: L, query: ListQuery = {}): Promise<ListRecords[L][]> {
    this.checkCompany(co);
    return this.delay(() =>
      this.sorted(list).filter((r) => {
        const rec = r as { is_active?: boolean; kind?: string; item_type?: string };
        if (!query.include_inactive && rec.is_active === false) return false;
        if (query.kind && rec.kind !== query.kind) return false;
        if (query.type && rec.item_type !== query.type) return false;
        return true;
      }),
    );
  }

  getRecord<L extends ListName>(co: CompanyId, list: L, id: string): Promise<ListRecords[L]> {
    this.checkCompany(co);
    const rec = (this.lists[list] as ListRecords[L][]).find((r) => r.id === id);
    if (!rec) return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
    return this.delay(() => rec);
  }

  /** Recompute `full_name`/`sublevel` from the parent chain, check uniqueness. */
  private normalize<L extends ListName>(list: L, record: ListRecords[L]): ListRecords[L] {
    const r = { ...record } as ListRecords[L] & { name?: string; full_name?: string; parent_id?: string | null; sublevel?: number };
    if ('full_name' in r && typeof r.name === 'string') {
      const all = this.lists[list] as Array<{ id: string; full_name: string; sublevel?: number }>;
      const parent = r.parent_id ? all.find((p) => p.id === r.parent_id) : undefined;
      if (r.parent_id && !parent) throw new ApiError(400, 'invalid', 'The parent does not exist', { field: 'parent_id' });
      r.full_name = parent ? `${parent.full_name}:${r.name}` : r.name;
      if ('sublevel' in r) r.sublevel = parent ? (parent.sublevel ?? 0) + 1 : 0;
      if (!r.name.trim()) throw new ApiError(400, 'invalid', 'A name is required', { field: 'name' });
      const dup = all.find((o) => o.id !== r.id && o.full_name.toLowerCase() === r.full_name!.toLowerCase());
      if (dup) throw new ApiError(409, 'duplicate', `"${r.full_name}" is already in use`, { kind: 'duplicate' });
    }
    if (list === 'payroll-items') {
      // lists::save for a PayrollItem: a unique name of at most 31 characters, normalised to its kind.
      const item = normalisePayrollItem(r as unknown as PayrollItem);
      if (!item.name.trim()) throw new ApiError(400, 'invalid', 'A payroll item needs a name', { field: 'name' });
      if (item.name.trim().length > 31) throw new ApiError(400, 'invalid', "A payroll item's name is at most 31 characters", { field: 'name' });
      const dup = this.lists['payroll-items'].find((o) => o.id !== item.id && o.name.toLowerCase() === item.name.trim().toLowerCase());
      if (dup) throw new ApiError(409, 'duplicate', `"${item.name}" is already used by another payroll item`, { kind: 'duplicate' });
      return { ...item, name: item.name.trim() } as unknown as ListRecords[L];
    }
    if (list === 'sales-tax-codes' && typeof r.name === 'string') {
      // The server's rule: a code is one to three characters (Tax, Non, Out…).
      const len = r.name.trim().length;
      if (len < 1 || len > 3) throw new ApiError(422, 'invalid', 'A sales tax code is one to three characters', { field: 'name' });
    }
    return r;
  }

  createRecord<L extends ListName>(co: CompanyId, list: L, record: ListRecords[L], opening?: OpeningFor<L> | null): Promise<ListRecords[L]> {
    this.checkCompany(co);
    try {
      const r = this.normalize(list, record);
      r.edit_seq = 1;
      const rows = this.lists[list] as ListRecords[L][];
      rows.push(r);
      if (opening) {
        // One write: the record lands with its opening entry or not at all.
        try {
          if (list === 'accounts') this.openAccount(r as Account, opening as AccountOpening);
          else if (list === 'items') this.openItem(r as Item, opening as ItemOpening);
        } catch (e) {
          rows.splice(rows.indexOf(r), 1);
          throw e;
        }
      }
      this.emit(kindOfList(list), r.id, 'created');
      return this.delay(() => r);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  private openingBalanceEquity(field: string): Account {
    const equity = this.lists.accounts.find((a) => a.role === 'OpeningBalanceEquity');
    if (!equity) throw new ApiError(422, 'invalid', 'The company has no Opening Balance Equity account', { field });
    return equity;
  }

  /**
   * `POST /accounts` with `opening_balance`: QBD's "Enter Opening Balance", a
   * journal entry against Opening Balance Equity dated `as_of` (default today).
   */
  private openAccount(account: Account, opening: AccountOpening) {
    if (!opening.opening_balance) return;
    if (!Number.isSafeInteger(opening.opening_balance)) throw new ApiError(400, 'invalid', 'Amounts must be whole cents', { field: 'opening_balance' });
    const equity = this.openingBalanceEquity('opening_balance');
    // Natural sign in, debit-positive out: a bank balance debits the account, a loan balance credits it.
    const debit = isDebitNormal(account.account_type) ? opening.opening_balance : -opening.opening_balance;
    const je = blankTxn('JournalEntry', opening.as_of ?? this.today);
    je.memo = 'Opening Balance';
    je.lines = [
      { ...blankLine('Journal'), account_id: account.id, amount: debit, description: 'Opening Balance' },
      { ...blankLine('Journal'), account_id: equity.id, amount: -debit, description: 'Opening Balance' },
    ];
    this.write(je);
  }

  /**
   * `POST /items` with `opening_quantity` + `opening_value`: an inventory
   * adjustment against Opening Balance Equity dated `as_of`; the item's on-hand
   * quantity and average cost follow from it (the store maintains both).
   */
  private openItem(item: Item, opening: ItemOpening) {
    if (item.item_type !== 'Inventory') throw new ApiError(422, 'invalid', 'Only an inventory part has a quantity on hand', { field: 'opening_quantity' });
    const quantity = parseDecimal(opening.opening_quantity);
    if (!quantity) throw new ApiError(422, 'invalid', 'The opening quantity is not a number', { field: 'opening_quantity' });
    if (!Number.isSafeInteger(opening.opening_value)) throw new ApiError(400, 'invalid', 'Amounts must be whole cents', { field: 'opening_value' });
    if (isZero(quantity) && !opening.opening_value) return;
    const equity = this.openingBalanceEquity('opening_value');
    const adj = blankTxn('InventoryAdjustment', opening.as_of ?? this.today);
    adj.account_id = equity.id;
    adj.memo = 'Opening Balance';
    adj.lines = [{ ...blankLine('Item'), item_id: item.id, quantity_change: toApiString(quantity), amount: opening.opening_value, description: 'Opening Balance' }];
    this.write(adj);
    item.quantity_on_hand = toApiString(quantity);
    const average = isZero(quantity) ? null : div(centsToDec(opening.opening_value), quantity, 5);
    item.average_cost = average ? toApiString(average) : '0';
  }

  updateRecord<L extends ListName>(co: CompanyId, list: L, record: ListRecords[L]): Promise<ListRecords[L]> {
    this.checkCompany(co);
    const rows = this.lists[list] as ListRecords[L][];
    const i = rows.findIndex((r) => r.id === record.id);
    if (i < 0) return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
    const current = rows[i]!;
    if (current.edit_seq !== record.edit_seq) {
      return Promise.reject(
        new ApiError(409, 'conflict', 'Someone else changed this record', { expected: Number(record.edit_seq), actual: Number(current.edit_seq) }),
      );
    }
    try {
      const r = this.normalize(list, record);
      r.edit_seq = current.edit_seq + 1;
      rows[i] = r;
      // Renaming a parent renames its children's full names.
      if ('full_name' in r) {
        for (const child of rows) {
          const c = child as { parent_id?: string | null; id: string };
          if (c.parent_id === r.id) rows[rows.indexOf(child)] = this.normalize(list, child);
        }
      }
      this.emit(kindOfList(list), r.id, 'updated');
      return this.delay(() => r);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  deleteRecord(co: CompanyId, list: ListName, id: string, editSeq: number): Promise<void> {
    this.checkCompany(co);
    const rows = this.lists[list] as Array<{ id: string; edit_seq: number; parent_id?: string | null }>;
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
    if (rows[i]!.edit_seq !== editSeq) {
      return Promise.reject(new ApiError(409, 'conflict', 'Someone else changed this record', { expected: Number(editSeq), actual: Number(rows[i]!.edit_seq) }));
    }
    const used =
      rows.some((r) => r.parent_id === id) ||
      // A payroll item's accounts and agency, a sales rep's name.
      this.lists['payroll-items'].some((p) => p.id !== id && [p.agency_id, p.expense_account_id, p.liability_account_id].includes(id)) ||
      this.lists['sales-reps'].some((r) => r.entity_id === id) ||
      [...this.txnStore.values()].some(
        (s) =>
          s.txn.entity_id === id ||
          s.txn.account_id === id ||
          s.txn.to_account_id === id ||
          s.postings.some((p) => p.account_id === id || p.entity_id === id || p.item_id === id) ||
          s.txn.lines.some((l) => l.account_id === id || l.item_id === id || l.entity_id === id || l.payroll_item_id === id),
      );
    if (used) {
      return Promise.reject(new ApiError(409, 'in_use', 'It is used in transactions or has subitems; make it inactive instead.'));
    }
    rows.splice(i, 1);
    this.emit(kindOfList(list), id, 'deleted');
    return this.delay(() => undefined);
  }

  // ---- transactions ---------------------------------------------------------

  /** Cash or credit applied to each open transaction. */
  private appliedTo(): Map<string, number> {
    const m = new Map<string, number>();
    for (const s of this.txnStore.values()) {
      if (s.txn.is_void) continue;
      for (const a of s.txn.applications) {
        m.set(a.target_txn_id, (m.get(a.target_txn_id) ?? 0) + a.amount + a.discount + a.credit_amount);
        // A credit used against the target is used up by that much.
        if (a.credit_txn_id && a.credit_amount) m.set(a.credit_txn_id, (m.get(a.credit_txn_id) ?? 0) + a.credit_amount);
      }
    }
    return m;
  }

  private openBalance(s: StoredTxn, applied: Map<string, number>): number | null {
    if (s.txn.is_void) return 0;
    // A payment's open balance is what it hasn't applied yet (an unapplied credit).
    if (PAYMENT_TYPES.includes(s.txn.txn_type)) return s.txn.amount - s.txn.applications.reduce((t, a) => t + a.amount + a.discount, 0);
    // An order (sales order, purchase order, estimate): what remains on it, 0
    // once closed, as the server keeps it (`orders::remaining`), so `open_only`
    // and `/open?kind=…` list open orders.
    if (isOrder(s.txn.txn_type)) return computeFulfilment(s.txn, this.fulfilmentBooks()).remaining_amount;
    if (![...AR_TYPES, ...AP_TYPES].includes(s.txn.txn_type)) return null;
    return s.total - (applied.get(s.txn.id) ?? 0);
  }

  /** The transactions with a line linked to another (the server's `txn_link` table, `?linked_to=`). */
  private linkedDocs(txnId: string): Txn[] {
    const out: Txn[] = [];
    for (const s of this.txnStore.values()) if (s.txn.lines.some((l) => l.linked_txn_id === txnId)) out.push(s.txn);
    return out;
  }

  private fulfilmentBooks(): FulfilmentBooks {
    const items = new Map(this.lists.items.map((i) => [i.id, i.item_type]));
    return {
      linkedTo: (id) => this.linkedDocs(id),
      isSubtotalOrGroup: (id) => {
        const t = items.get(id);
        return t === 'Subtotal' || t === 'Group';
      },
    };
  }

  /** The customer or vendor a job rolls up to (`entities::root_of`). */
  private rootOf(entityId: string): string {
    let id = entityId;
    for (let i = 0; i < 20; i++) {
      const e = this.lists.entities.find((x) => x.id === id);
      if (!e?.parent_id) break;
      id = e.parent_id;
    }
    return id;
  }

  private linkBooks(): LinkBooks {
    return {
      find: (id) => this.txnStore.get(id)?.txn,
      rootOf: (id) => this.rootOf(id),
      isCustomerForm: (t) => t === 'SalesOrder' || t === 'Estimate' || t === 'Invoice' || t === 'SalesReceipt' || t === 'CreditMemo' || t === 'StatementCharge' || t === 'ReceivePayment',
    };
  }

  /** `GET /txns/:id/fulfilment`: 404 for anything but a purchase order, sales order or estimate. */
  fulfilment(co: CompanyId, txnId: string): Promise<Fulfilment> {
    this.checkCompany(co);
    const s = this.txnStore.get(txnId);
    if (!s || !isOrder(s.txn.txn_type)) return Promise.reject(new ApiError(404, 'not_found', 'No such order.'));
    return this.delay(() => computeFulfilment(s.txn, this.fulfilmentBooks()));
  }

  /** `GET /open?kind=purchase_orders|sales_orders|estimates`: a name's open orders, `open_balance` what remains. */
  openOrders(co: CompanyId, kind: OrderKind, entityId?: string | null): Promise<TxnSummary[]> {
    this.checkCompany(co);
    const type: TxnType = kind === 'purchase_orders' ? 'PurchaseOrder' : kind === 'sales_orders' ? 'SalesOrder' : 'Estimate';
    const family = entityId ? this.entityFamily(entityId) : null;
    const applied = this.appliedTo();
    return this.delay(() =>
      [...this.txnStore.values()]
        .filter((s) => s.txn.txn_type === type && !s.txn.is_void && (!family || (s.txn.entity_id && family.has(s.txn.entity_id))))
        .sort((a, b) => (a.txn.date < b.txn.date ? -1 : a.txn.date > b.txn.date ? 1 : a.seq - b.seq))
        .map((s) => this.summaryOf(s, applied))
        .filter((t) => (t.open_balance ?? 0) > 0),
    );
  }

  private summaryOf(s: StoredTxn, applied: Map<string, number>): TxnSummary {
    const t = s.txn;
    const names = new Map(this.lists.entities.map((e) => [e.id, e.full_name]));
    const accounts = new Map(this.lists.accounts.map((a) => [a.id, a.full_name]));
    const roleId = AR_TYPES.includes(t.txn_type)
      ? this.lists.accounts.find((a) => a.role === 'AccountsReceivable')?.id
      : AP_TYPES.includes(t.txn_type)
        ? this.lists.accounts.find((a) => a.role === 'AccountsPayable')?.id
        : undefined;
    const account_id = t.account_id ?? t.ar_ap_account_id ?? roleId ?? null;
    return {
      id: t.id,
      txn_type: t.txn_type,
      date: t.date,
      number: t.number,
      entity_id: t.entity_id,
      entity_name: t.entity_id ? (names.get(t.entity_id) ?? null) : null,
      account_id,
      account_name: account_id ? (accounts.get(account_id) ?? null) : null,
      amount: s.total,
      open_balance: this.openBalance(s, applied),
      due_date: t.due_date,
      memo: t.memo,
      is_void: t.is_void,
      is_pending: t.is_pending,
      edit_seq: t.edit_seq,
    };
  }

  /** The name and, with `include_jobs`, every job under it. */
  private entityFamily(id: string): Set<string> {
    const out = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of this.lists.entities) {
        if (e.parent_id && out.has(e.parent_id) && !out.has(e.id)) {
          out.add(e.id);
          grew = true;
        }
      }
    }
    return out;
  }

  private filterTxns(q: TxnQuery): StoredTxn[] {
    const applied = this.appliedTo();
    const family = q.entity_id ? (q.include_jobs ? this.entityFamily(q.entity_id) : new Set([q.entity_id])) : null;
    const names = new Map(this.lists.entities.map((e) => [e.id, e.full_name.toLowerCase()]));
    const text = q.text?.toLowerCase();
    let out = [...this.txnStore.values()].filter((s) => {
      const t = s.txn;
      if (q.types?.length && !q.types.includes(t.txn_type)) return false;
      if (q.from && t.date < q.from) return false;
      if (q.to && t.date > q.to) return false;
      if (family && !(t.entity_id && family.has(t.entity_id)) && !t.lines.some((l) => l.entity_id && family.has(l.entity_id))) return false;
      if (q.account_id && !s.postings.some((p) => p.account_id === q.account_id) && t.account_id !== q.account_id) return false;
      if (q.number && t.number !== q.number) return false;
      if (q.amount != null && Math.abs(s.total) !== Math.abs(q.amount)) return false;
      if (q.open_only && !((this.openBalance(s, applied) ?? 0) > 0)) return false;
      if (q.linked_to && !t.lines.some((l) => l.linked_txn_id === q.linked_to)) return false;
      if (!q.include_void && t.is_void) return false;
      if (text) {
        const hay = [t.memo, t.number, t.entity_id ? names.get(t.entity_id) : null, ...t.lines.map((l) => l.description)]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(text)) return false;
      }
      return true;
    });
    out.sort((a, b) => (a.txn.date < b.txn.date ? -1 : a.txn.date > b.txn.date ? 1 : a.seq - b.seq));
    if (q.descending) out.reverse();
    const offset = q.offset ?? 0;
    out = out.slice(offset, q.limit != null ? offset + q.limit : undefined);
    return out;
  }

  txns(co: CompanyId, query: TxnQuery = {}): Promise<TxnSummary[]> {
    this.checkCompany(co);
    const applied = this.appliedTo();
    return this.delay(() => this.filterTxns(query).map((s) => this.summaryOf(s, applied)));
  }

  txn(co: CompanyId, id: string): Promise<TxnWithPostings> {
    this.checkCompany(co);
    const s = this.txnStore.get(id);
    if (!s) return Promise.reject(new ApiError(404, 'not_found', 'That transaction no longer exists.'));
    return this.delay(() => ({ txn: s.txn, postings: s.postings }));
  }

  private validate(txn: Txn) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(txn.date)) throw new ApiError(400, 'invalid', 'Enter a valid date', { field: 'date' });
    for (const [i, l] of txn.lines.entries()) {
      if (!Number.isSafeInteger(l.amount)) throw new ApiError(400, 'invalid', 'Amounts must be whole cents', { field: `lines[${i}].amount` });
    }
  }

  private record(action: string, before: Txn | null, after: Txn | null) {
    const t = (after ?? before)!;
    this.audit.push({
      id: String(this.audit.length + 1),
      at: new Date().toISOString(),
      user: 'Demo User',
      action,
      record_kind: 'txn',
      record_id: t.id,
      before,
      after,
    });
  }

  createTxn(co: CompanyId, txn: Txn): Promise<SaveOutcome> {
    this.checkCompany(co);
    try {
      return this.delay(this.write(txn));
    } catch (e) {
      return Promise.reject(e);
    }
  }

  /** The one way a new transaction enters the books: checked, posted, stored, audited, announced. */
  private write(txn: Txn): () => SaveOutcome {
    this.validate(txn);
    this.checkClosed(txn.date);
    checkLinks(txn, null, this.linkBooks());
    if (this.txnStore.has(txn.id)) throw new ApiError(409, 'conflict', 'That transaction already exists', { expected: 0, actual: 1 });
    const posted = this.post(txn);
    const now = new Date().toISOString();
    const saved: Txn = { ...clone(txn), amount: posted.total, edit_seq: 1, created_at: now, modified_at: now, created_by: 'fixture-user', modified_by: 'fixture-user' };
    this.txnStore.set(saved.id, { txn: saved, postings: posted.postings, total: posted.total, seq: this.seq++ });
    this.record('created', null, saved);
    this.emit('txn', saved.id, 'created');
    return () => ({ txn: saved, postings: posted.postings, total: posted.total, sales_tax: posted.sales_tax, warnings: [] });
  }

  updateTxn(co: CompanyId, txn: Txn): Promise<SaveOutcome> {
    this.checkCompany(co);
    const current = this.txnStore.get(txn.id);
    if (!current) return Promise.reject(new ApiError(404, 'not_found', 'That transaction no longer exists.'));
    if (current.txn.edit_seq !== txn.edit_seq) {
      return Promise.reject(
        new ApiError(409, 'conflict', 'Someone else changed this transaction', { expected: Number(txn.edit_seq), actual: Number(current.txn.edit_seq) }),
      );
    }
    try {
      this.validate(txn);
      // Moving a transaction into or out of the closed period is both locked.
      this.checkClosed(current.txn.date);
      this.checkClosed(txn.date);
      checkLinks(txn, current.txn, this.linkBooks());
      const posted = this.post(txn);
      // Keep cleared marks on the accounts that still have a posting.
      const cleared = new Map(current.postings.map((p) => [p.account_id, p.cleared]));
      const postings = posted.postings.map((p) => ({ ...p, cleared: cleared.get(p.account_id) ?? p.cleared }));
      const saved: Txn = { ...clone(txn), amount: posted.total, edit_seq: current.txn.edit_seq + 1, modified_at: new Date().toISOString(), modified_by: 'fixture-user' };
      this.txnStore.set(saved.id, { txn: saved, postings, total: posted.total, seq: current.seq });
      this.record('updated', current.txn, saved);
      this.emit('txn', saved.id, 'updated');
      return this.delay(() => ({ txn: saved, postings, total: posted.total, sales_tax: posted.sales_tax, warnings: [] }));
    } catch (e) {
      return Promise.reject(e);
    }
  }

  previewTxn(co: CompanyId, txn: Txn): Promise<PreviewOutcome> {
    this.checkCompany(co);
    try {
      const posted = this.post(txn);
      return this.delay(() => ({ postings: posted.postings, total: posted.total, sales_tax: posted.sales_tax, warnings: [] }));
    } catch (e) {
      return Promise.reject(e);
    }
  }

  voidTxn(co: CompanyId, id: string, editSeq: number): Promise<SaveOutcome> {
    const s = this.txnStore.get(id);
    if (!s) return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
    return this.updateTxn(co, { ...clone(s.txn), edit_seq: editSeq, is_void: true, memo: `VOID: ${s.txn.memo ?? ''}`.trim() });
  }

  deleteTxn(co: CompanyId, id: string, editSeq: number): Promise<void> {
    this.checkCompany(co);
    const s = this.txnStore.get(id);
    if (!s) return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
    if (s.txn.edit_seq !== editSeq) {
      return Promise.reject(new ApiError(409, 'conflict', 'Someone else changed this transaction', { expected: Number(editSeq), actual: Number(s.txn.edit_seq) }));
    }
    if ([...this.txnStore.values()].some((o) => o.txn.applications.some((a) => a.target_txn_id === id) || o.txn.lines.some((l) => l.linked_txn_id === id))) {
      return Promise.reject(new ApiError(409, 'in_use', isOrder(s.txn.txn_type) || s.txn.txn_type === 'ItemReceipt' ? 'Something was entered against it; void it instead, or delete those first.' : 'Payments are applied to it; delete those first.'));
    }
    try {
      this.checkClosed(s.txn.date);
    } catch (e) {
      return Promise.reject(e);
    }
    this.txnStore.delete(id);
    this.record('deleted', s.txn, null);
    this.emit('txn', id, 'deleted');
    return this.delay(() => undefined);
  }

  nextNumber(co: CompanyId, type: TxnType, accountId?: string | null): Promise<string | null> {
    this.checkCompany(co);
    return this.delay(() => {
      let max = 0;
      for (const s of this.txnStore.values()) {
        const t = s.txn;
        const sameSeries =
          type === 'Check' || type === 'BillPaymentCheck'
            ? (t.txn_type === 'Check' || t.txn_type === 'BillPaymentCheck') && (!accountId || t.account_id === accountId)
            : t.txn_type === type;
        if (sameSeries && t.number && /^\d+$/.test(t.number)) max = Math.max(max, Number(t.number));
      }
      return max ? String(max + 1) : type === 'Check' ? '1001' : null;
    });
  }

  history(co: CompanyId, id: string): Promise<AuditEntry[]> {
    this.checkCompany(co);
    return this.delay(() => this.audit.filter((a) => a.record_id === id));
  }

  // ---- registers and balances ----------------------------------------------

  register(co: CompanyId, accountId: string, range: Partial<DateRange> = {}): Promise<RegisterResponse> {
    this.checkCompany(co);
    if (accountId === STRESS_ACCOUNT_ID) return this.delay(() => ({ opening: 0, lines: this.stressRegister() }));
    if (!this.lists.accounts.some((a) => a.id === accountId)) return Promise.reject(new ApiError(404, 'not_found', 'No such account'));
    return this.delay(() => this.buildRegister(accountId, range));
  }

  private buildRegister(accountId: string, range: Partial<DateRange>): RegisterResponse {
    const applied = this.appliedTo();
    const names = new Map(this.lists.entities.map((e) => [e.id, e.full_name]));
    const accounts = new Map(this.lists.accounts.map((a) => [a.id, a.full_name]));
    const rows = [...this.txnStore.values()]
      .filter((s) => s.postings.some((p) => p.account_id === accountId) || (s.txn.is_void && s.txn.account_id === accountId))
      .sort((a, b) => (a.txn.date < b.txn.date ? -1 : a.txn.date > b.txn.date ? 1 : a.seq - b.seq));
    let opening = 0;
    let balance = 0;
    const lines: RegisterLine[] = [];
    for (const s of rows) {
      const mine = s.postings.filter((p) => p.account_id === accountId);
      const amount = mine.reduce((sum, p) => sum + p.amount, 0);
      if (range.from && s.txn.date < range.from) {
        opening += amount;
        balance += amount;
        continue;
      }
      if (range.to && s.txn.date > range.to) continue;
      balance += amount;
      const others = [...new Set(s.postings.filter((p) => p.account_id !== accountId).map((p) => p.account_id))];
      const cleared: ClearedStatus = mine.length && mine.every((p) => p.cleared === 'Cleared') ? 'Cleared' : mine.some((p) => p.cleared === 'Pending') ? 'Pending' : 'Uncleared';
      lines.push({
        txn_id: s.txn.id,
        txn_type: s.txn.txn_type,
        date: s.txn.date,
        number: s.txn.number,
        payee_id: s.txn.entity_id,
        payee: s.txn.entity_id ? (names.get(s.txn.entity_id) ?? null) : null,
        other_account_id: others.length === 1 ? others[0]! : null,
        other_account: others.length === 1 ? (accounts.get(others[0]!) ?? null) : others.length > 1 ? '-split-' : null,
        is_split: others.length > 1,
        memo: s.txn.memo ?? mine[0]?.memo ?? null,
        amount,
        cleared,
        // QBD's lightning bolt: a bank feed matched or added this line.
        downloaded: this.downloaded.get(s.txn.id)?.has(accountId) ?? false,
        balance,
        is_void: s.txn.is_void,
        edit_seq: s.txn.edit_seq,
        due_date: s.txn.due_date,
        open_balance: this.openBalance(s, applied),
      });
    }
    return { opening, lines };
  }

  /** 100k synthetic lines, built once, for scrolling performance. */
  private stressRegister(): RegisterLine[] {
    if (this.stressLines) return this.stressLines;
    const payees = this.lists.entities.filter((e) => e.kind === 'Vendor');
    const expenseAccounts = this.lists.accounts.filter((a) => a.account_type === 'Expense');
    let balance = 0;
    const start = addDays(this.today, -3650);
    this.stressLines = Array.from({ length: 100_000 }, (_, i) => {
      const deposit = i % 7 === 0;
      const amount = deposit ? 250_000 + (i % 13) * 1_000 : -((i * 7919) % 90_000) - 500;
      balance += amount;
      const payee = payees[i % payees.length]!;
      const other = expenseAccounts[i % expenseAccounts.length]!;
      return {
        txn_id: `stress-${i}`,
        txn_type: deposit ? 'Deposit' : 'Check',
        date: addDays(start, Math.floor((i * 3650) / 100_000)),
        number: deposit ? null : String(10_000 + i),
        payee_id: payee.id,
        payee: payee.full_name,
        other_account_id: other.id,
        other_account: other.full_name,
        is_split: false,
        memo: deposit ? 'Deposit' : null,
        amount,
        cleared: i < 99_000 ? 'Cleared' : 'Uncleared',
        downloaded: i % 7 === 0,
        balance,
        is_void: false,
        edit_seq: 1,
        due_date: null,
        open_balance: null,
      } satisfies RegisterLine;
    });
    return this.stressLines;
  }

  setCleared(co: CompanyId, accountId: string, txnId: string, status: ClearedStatus): Promise<void> {
    this.checkCompany(co);
    const s = this.txnStore.get(txnId);
    if (!s) return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
    s.postings = s.postings.map((p) => (p.account_id === accountId ? { ...p, cleared: status } : p));
    this.emit('txn', txnId, 'cleared');
    return this.delay(() => undefined);
  }

  private balanceRows(range: Partial<DateRange> = {}): AccountBalance[] {
    const sums = new Map<string, number>();
    for (const s of this.txnStore.values()) {
      if (range.from && s.txn.date < range.from) continue;
      if (range.to && s.txn.date > range.to) continue;
      for (const p of s.postings) sums.set(p.account_id, (sums.get(p.account_id) ?? 0) + p.amount);
    }
    if (this.stressLines || this.lists.accounts.some((a) => a.id === STRESS_ACCOUNT_ID)) {
      const lines = this.stressRegister();
      sums.set(STRESS_ACCOUNT_ID, lines[lines.length - 1]?.balance ?? 0);
    }
    return [...sums].map(([account_id, debit_positive]) => ({ account_id, debit_positive }));
  }

  balances(co: CompanyId, range: Partial<DateRange> = {}): Promise<AccountBalance[]> {
    this.checkCompany(co);
    return this.delay(() => this.balanceRows(range));
  }

  /**
   * `GET /balances/names`, built from open balances as the server's
   * `name_balances` is: a charge counts what is still owed on it, a credit
   * (credit memo, unapplied payment, vendor credit, unapplied bill payment)
   * counts against; a name's `*_total` adds its jobs. Names with nothing open
   * are absent, parents appear for their jobs' totals.
   */
  private nameBalanceRows(): NameBalance[] {
    const applied = this.appliedTo();
    const own = new Map<string, { receivable: number; payable: number }>();
    for (const s of this.txnStore.values()) {
      const t = s.txn;
      if (t.is_void || !t.entity_id) continue;
      const open = this.openBalance(s, applied);
      if (!open) continue;
      const receivable = AR_TYPES.includes(t.txn_type) || t.txn_type === 'ReceivePayment';
      const payable = AP_TYPES.includes(t.txn_type) || t.txn_type === 'BillPaymentCheck' || t.txn_type === 'BillPaymentCreditCard';
      if (!receivable && !payable) continue;
      const amount = CREDIT_TYPES.includes(t.txn_type) ? -open : open;
      const b = own.get(t.entity_id) ?? { receivable: 0, payable: 0 };
      if (receivable) b.receivable += amount;
      else b.payable += amount;
      own.set(t.entity_id, b);
    }
    for (const [id, b] of own) if (b.receivable === 0 && b.payable === 0) own.delete(id);
    // Roll each balance up to the name's parents.
    const parents = new Map(this.lists.entities.map((e) => [e.id, e.parent_id]));
    const totals = new Map<string, { receivable: number; payable: number }>();
    for (const [id, b] of own) {
      let at: string | null | undefined = id;
      for (let hops = 0; at && hops < 16; hops++) {
        const t = totals.get(at) ?? { receivable: 0, payable: 0 };
        t.receivable += b.receivable;
        t.payable += b.payable;
        totals.set(at, t);
        at = parents.get(at);
      }
    }
    return [...totals]
      .map(([entity_id, t]) => {
        const o = own.get(entity_id);
        return { entity_id, receivable: o?.receivable ?? 0, payable: o?.payable ?? 0, receivable_total: t.receivable, payable_total: t.payable };
      })
      .sort((a, b) => a.entity_id.localeCompare(b.entity_id));
  }

  nameBalances(co: CompanyId): Promise<NameBalance[]> {
    this.checkCompany(co);
    return this.delay(() => this.nameBalanceRows());
  }

  /**
   * Open items for a name and its jobs, as `TxnSummary` rows whose
   * `open_balance` is what is left: invoices/bills still owed, and credits and
   * unapplied payments still unused (so a payment form can apply them).
   */
  open(co: CompanyId, entityId: string, kind: 'receivable' | 'payable'): Promise<TxnSummary[]> {
    this.checkCompany(co);
    const applied = this.appliedTo();
    const types: TxnType[] = kind === 'receivable' ? [...AR_TYPES, 'ReceivePayment'] : [...AP_TYPES, 'BillPaymentCheck', 'BillPaymentCreditCard'];
    const family = this.entityFamily(entityId);
    return this.delay(() =>
      [...this.txnStore.values()]
        .filter((s) => types.includes(s.txn.txn_type) && s.txn.entity_id && family.has(s.txn.entity_id) && !s.txn.is_void)
        .sort((a, b) => (a.txn.date < b.txn.date ? -1 : a.txn.date > b.txn.date ? 1 : a.seq - b.seq))
        .map((s) => ({ s, open: this.openBalance(s, applied) ?? 0 }))
        .filter(({ open }) => open > 0)
        .map(({ s, open }) => ({ ...this.summaryOf(s, applied), open_balance: open })),
    );
  }

  /** Payments (and sales receipts) sitting in Undeposited Funds, not yet on a deposit. */
  undeposited(co: CompanyId): Promise<TxnSummary[]> {
    this.checkCompany(co);
    const applied = this.appliedTo();
    const uf = this.lists.accounts.find((a) => a.role === 'UndepositedFunds');
    if (!uf) return this.delay(() => []);
    const deposited = new Set([...this.txnStore.values()].flatMap((s) => (s.txn.txn_type === 'Deposit' && !s.txn.is_void ? s.txn.lines.map((l) => l.linked_txn_id).filter(Boolean) : [])));
    return this.delay(() =>
      [...this.txnStore.values()]
        .filter((s) => !s.txn.is_void && s.txn.txn_type !== 'Deposit' && !deposited.has(s.txn.id) && s.postings.some((p) => p.account_id === uf.id && p.amount > 0))
        .sort((a, b) => (a.txn.date < b.txn.date ? -1 : a.txn.date > b.txn.date ? 1 : a.seq - b.seq))
        .map((s) => ({ ...this.summaryOf(s, applied), account_id: uf.id, account_name: uf.full_name, amount: s.postings.filter((p) => p.account_id === uf.id).reduce((t, p) => t + p.amount, 0) })),
    );
  }

  // ---- payroll (plans/payroll.md) -------------------------------------------

  /** Non-void payroll lines, as the server's `payroll_line` holds them. */
  private payrollLines(): Array<{ txn: Txn; line: TxnLine }> {
    const out: Array<{ txn: Txn; line: TxnLine }> = [];
    for (const s of this.txnStore.values()) {
      if (s.txn.is_void || (s.txn.txn_type !== 'Paycheck' && s.txn.txn_type !== 'LiabilityCheck')) continue;
      for (const line of s.txn.lines) if (line.kind === 'Payroll' && line.payroll_item_id) out.push({ txn: s.txn, line });
    }
    return out;
  }

  lastPaychecks(co: CompanyId): Promise<Txn[]> {
    this.checkCompany(co);
    const latest = new Map<string, StoredTxn>();
    for (const s of this.txnStore.values()) {
      if (s.txn.txn_type !== 'Paycheck' || s.txn.is_void || !s.txn.entity_id) continue;
      const cur = latest.get(s.txn.entity_id);
      if (!cur || s.txn.date > cur.txn.date || (s.txn.date === cur.txn.date && s.seq > cur.seq)) latest.set(s.txn.entity_id, s);
    }
    return this.delay(() => [...latest.values()].map((s) => clone(s.txn)));
  }

  payrollLiabilities(co: CompanyId, range: Partial<DateRange>): Promise<LiabilityBalance[]> {
    this.checkCompany(co);
    if (range.from && range.to && range.from > range.to) return Promise.reject(new ApiError(400, 'invalid', 'the period ends before it starts'));
    const inRange = (d: string) => (!range.from || d >= range.from) && (!range.to || d <= range.to);
    const sums = new Map<string, { accrued: number; paid: number }>();
    for (const { txn, line } of this.payrollLines()) {
      const s = sums.get(line.payroll_item_id!) ?? { accrued: 0, paid: 0 };
      if (txn.txn_type === 'Paycheck' && inRange(txn.date)) s.accrued += line.amount;
      if (txn.txn_type === 'LiabilityCheck' && inRange(txn.period_end ?? txn.date)) s.paid += line.amount;
      sums.set(line.payroll_item_id!, s);
    }
    const out: LiabilityBalance[] = [];
    for (const [id, s] of sums) {
      const item = this.lists['payroll-items'].find((p) => p.id === id);
      if (!item || payrollEffect(item) === 'Earning' || (!s.accrued && !s.paid)) continue;
      out.push({ payroll_item_id: id, agency_id: item.agency_id, liability_account_id: item.liability_account_id, accrued: s.accrued, paid: s.paid, balance: s.accrued - s.paid });
    }
    const name = (b: LiabilityBalance) => this.lists['payroll-items'].find((p) => p.id === b.payroll_item_id)?.name.toLowerCase() ?? '';
    return this.delay(() => out.sort((a, b) => name(a).localeCompare(name(b))));
  }

  payrollYtd(co: CompanyId, employeeId: string, asOf: string, exclude?: string | null): Promise<YtdAmount[]> {
    this.checkCompany(co);
    const start = `${asOf.slice(0, 4)}-01-01`;
    const sums = new Map<string, number>();
    for (const { txn, line } of this.payrollLines()) {
      if (txn.txn_type !== 'Paycheck' || txn.entity_id !== employeeId || txn.date < start || txn.date > asOf || txn.id === exclude) continue;
      sums.set(line.payroll_item_id!, (sums.get(line.payroll_item_id!) ?? 0) + line.amount);
    }
    return this.delay(() => [...sums].map(([payroll_item_id, amount]) => ({ payroll_item_id, amount })));
  }

  savePayRun(co: CompanyId, paychecks: Txn[]): Promise<SaveOutcome[]> {
    this.checkCompany(co);
    if (!paychecks.length) return Promise.reject(new ApiError(400, 'invalid', 'the pay run has no paychecks'));
    if (paychecks.some((t) => t.edit_seq !== 0)) return Promise.reject(new ApiError(400, 'invalid', 'a pay run saves new paychecks only'));
    // All or none: check every paycheck posts before writing any.
    for (const [i, t] of paychecks.entries()) {
      if (t.txn_type !== 'Paycheck') return Promise.reject(new ApiError(400, 'invalid', `item ${i + 1} of the pay run isn't a paycheck`));
      try {
        this.validate(t);
        this.checkClosed(t.date);
        this.post(t);
      } catch (e) {
        const pe = e instanceof ApiError ? e.postingError : null;
        return Promise.reject(pe ? new ApiError(400, 'invalid', `paycheck ${i + 1}: ${postingErrorMessage(pe)}`) : e);
      }
    }
    const done = paychecks.map((t) => this.write(t));
    return this.delay(() => done.map((d) => d()));
  }

  // ---- reports --------------------------------------------------------------

  reportCatalog(co: CompanyId): Promise<CatalogEntry[]> {
    this.checkCompany(co);
    return this.delay(() => fixtureCatalog());
  }

  private buildReport(request: ReportRequest): Report {
    return runFixtureReport(
      {
        info: this.info,
        accounts: this.sorted('accounts'),
        entities: this.lists.entities,
        items: this.lists.items,
        classes: this.lists.classes,
        payrollItems: this.lists['payroll-items'],
        txns: [...this.txnStore.values()],
        audit: this.audit,
        today: this.today,
      },
      request,
    );
  }

  runReport(co: CompanyId, request: ReportRequest): Promise<Report> {
    this.checkCompany(co);
    try {
      const report = this.buildReport(request);
      return this.delay(() => report);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  exportReport(co: CompanyId, request: ReportRequest, format: ExportFormat, paper?: ExportPaper): Promise<FileDownload> {
    this.checkCompany(co);
    try {
      // As the server: an unknown format or paper is a 400 `invalid`.
      if (!isExportFormat(format)) throw new ApiError(400, 'invalid', `Unknown export format "${String(format)}"`);
      if (paper !== undefined && !isExportPaper(paper)) throw new ApiError(400, 'invalid', `Unknown paper "${String(paper)}"`);
      const report = this.buildReport(request);
      const filename = exportFileName(report.title, format);
      const blob =
        format === 'Csv'
          ? new Blob([reportToCsv(report)], { type: EXPORT_FORMAT_INFO.Csv.mime })
          : format === 'Pdf'
            ? placeholderPdf(report, paper ?? 'letter')
            : placeholderXlsx(report);
      return this.delay(() => ({ blob, filename }));
    } catch (e) {
      return Promise.reject(e);
    }
  }

  // ---- saved documents ------------------------------------------------------

  saved(co: CompanyId, kind: SavedKind): Promise<Saved[]> {
    this.checkCompany(co);
    return this.delay(() => this.savedDocs.filter((s) => s.kind === kind).sort((a, b) => a.name.localeCompare(b.name)));
  }

  createSaved(co: CompanyId, kind: SavedKind, name: string, doc: unknown): Promise<Saved> {
    this.checkCompany(co);
    if (!name.trim()) return Promise.reject(new ApiError(400, 'invalid', 'A name is required', { field: 'name' }));
    const now = new Date().toISOString();
    const s: Saved = { id: crypto.randomUUID(), kind, name: name.trim(), doc: clone(doc), created_at: now, modified_at: now };
    this.savedDocs.push(s);
    this.emit('saved', s.id, 'created');
    return this.delay(() => s);
  }

  updateSaved(co: CompanyId, kind: SavedKind, id: string, name: string, doc: unknown): Promise<Saved> {
    this.checkCompany(co);
    const i = this.savedDocs.findIndex((s) => s.id === id && s.kind === kind);
    if (i < 0) return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
    const s: Saved = { ...this.savedDocs[i]!, name: name.trim(), doc: clone(doc), modified_at: new Date().toISOString() };
    this.savedDocs[i] = s;
    this.emit('saved', s.id, 'updated');
    return this.delay(() => s);
  }

  deleteSaved(co: CompanyId, kind: SavedKind, id: string): Promise<void> {
    this.checkCompany(co);
    const i = this.savedDocs.findIndex((s) => s.id === id && s.kind === kind);
    if (i < 0) return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
    this.savedDocs.splice(i, 1);
    this.emit('saved', id, 'deleted');
    return this.delay(() => undefined);
  }

  memorizedDue(co: CompanyId): Promise<MemorizedDue[]> {
    this.checkCompany(co);
    return this.delay(() =>
      this.savedDocs
        .filter((s) => s.kind === 'memorized_txn')
        .flatMap((s) => {
          const m = s.doc as Memorized;
          if (m.repeat === 'Never' || m.remaining === 0 || !m.next_date) return [];
          const horizon = addDays(this.today, m.days_in_advance);
          return m.next_date <= horizon ? [{ id: s.id, name: s.name, due: m.next_date, repeat: m.repeat }] : [];
        })
        .sort((a, b) => a.due.localeCompare(b.due)),
    );
  }

  useMemorized(co: CompanyId, id: string, date?: string | null): Promise<Txn> {
    this.checkCompany(co);
    const s = this.savedDocs.find((d) => d.id === id && d.kind === 'memorized_txn');
    if (!s) return Promise.reject(new ApiError(404, 'not_found', 'No such memorized transaction'));
    const m = s.doc as Memorized;
    const t: Txn = {
      ...clone(m.template),
      id: crypto.randomUUID(),
      date: date ?? this.today,
      number: null,
      edit_seq: 0,
      created_at: null,
      modified_at: null,
      created_by: null,
      modified_by: null,
      is_void: false,
      due_date: null,
      discount_date: null,
    };
    t.lines = t.lines.map((l) => ({ ...l, id: crypto.randomUUID() }));
    return this.delay(() => t);
  }

  /** The store advances a memorized transaction's schedule after it's entered. */
  advanceMemorized(id: string) {
    const s = this.savedDocs.find((d) => d.id === id && d.kind === 'memorized_txn');
    if (!s) return;
    const m = s.doc as Memorized;
    if (!m.next_date || !m.interval) return;
    const months: Partial<Record<NonNullable<Memorized['interval']>, number>> = { Monthly: 1, Quarterly: 3, SemiAnnually: 6, Annually: 12 };
    const days: Partial<Record<NonNullable<Memorized['interval']>, number>> = { Daily: 1, Weekly: 7, BiWeekly: 14, SemiMonthly: 15 };
    const next = months[m.interval] ? addMonths(m.next_date, months[m.interval]!) : addDays(m.next_date, days[m.interval] ?? 30);
    s.doc = { ...m, next_date: next, remaining: m.remaining === null ? null : Math.max(0, m.remaining - 1) };
    s.modified_at = new Date().toISOString();
    this.emit('saved', s.id, 'updated');
  }

  // ---- reconciliation --------------------------------------------------------
  //
  // While a reconciliation is in progress its marked lines are Pending in the
  // account; finishing makes them Cleared and records them on it; undoing the
  // last one makes them Uncleared again.

  private reconcileStatus(rec: Reconciliation): ReconcileStatus {
    const lines = this.reconcileLines(rec);
    let inc = 0;
    let dec = 0;
    let count = 0;
    for (const l of lines) {
      if (!l.marked) continue;
      count++;
      if (l.amount < 0) dec += l.amount;
      else inc += l.amount;
    }
    const cleared = rec.beginning_balance + inc + dec;
    return { beginning_balance: rec.beginning_balance, marked_increases: inc, marked_decreases: dec, cleared_balance: cleared, ending_balance: rec.ending_balance, difference: rec.ending_balance - cleared, marked_count: count };
  }

  private reconcileLines(rec: Reconciliation): ReconcileLine[] {
    const type = this.lists.accounts.find((a) => a.id === rec.account_id)?.account_type ?? 'Bank';
    const names = new Map(this.lists.entities.map((e) => [e.id, e.full_name]));
    return [...this.txnStore.values()]
      .filter((s) => !s.txn.is_void && s.postings.some((p) => p.account_id === rec.account_id && p.cleared !== 'Cleared' && (s.txn.date <= rec.statement_date || p.cleared === 'Pending')))
      .sort((a, b) => (a.txn.date < b.txn.date ? -1 : a.txn.date > b.txn.date ? 1 : a.seq - b.seq))
      .map((s) => {
        const mine = s.postings.filter((p) => p.account_id === rec.account_id);
        const amount = mine.reduce((t, p) => t + p.amount, 0);
        return {
          txn_id: s.txn.id,
          txn_type: s.txn.txn_type,
          date: s.txn.date,
          number: s.txn.number,
          payee: s.txn.entity_id ? (names.get(s.txn.entity_id) ?? null) : null,
          memo: s.txn.memo,
          amount: naturalBalance(type, amount),
          marked: mine.some((p) => p.cleared === 'Pending'),
        };
      })
      .filter((l) => l.amount !== 0);
  }

  private beginningBalance(accountId: string): number {
    const type = this.lists.accounts.find((a) => a.id === accountId)?.account_type ?? 'Bank';
    let sum = 0;
    for (const s of this.txnStore.values()) for (const p of s.postings) if (p.account_id === accountId && p.cleared === 'Cleared') sum += p.amount;
    return naturalBalance(type, sum);
  }

  reconcileOverview(co: CompanyId, accountId: string): Promise<ReconcileOverview> {
    this.checkCompany(co);
    if (!this.lists.accounts.some((a) => a.id === accountId)) return Promise.reject(new ApiError(404, 'not_found', 'No such account'));
    return this.delay(() => ({
      in_progress: this.reconciliations.find((r) => r.account_id === accountId && !r.finished_at) ?? null,
      history: this.reconciliations.filter((r) => r.account_id === accountId && r.finished_at).sort((a, b) => b.statement_date.localeCompare(a.statement_date)),
      beginning_balance: this.beginningBalance(accountId),
    }));
  }

  startReconcile(co: CompanyId, accountId: string, body: StartReconcile): Promise<Reconciliation> {
    this.checkCompany(co);
    if (this.reconciliations.some((r) => r.account_id === accountId && !r.finished_at)) return Promise.reject(new ApiError(409, 'conflict', 'A reconciliation of this account is already in progress'));
    const charge = (c: StatementCharge | null, memo: string, sign: 1 | -1): string | null => {
      if (!c || !c.amount) return null;
      const t = blankTxn(sign < 0 ? 'Check' : 'Deposit', c.date);
      t.account_id = accountId;
      t.memo = memo;
      t.amount = c.amount;
      t.lines = [{ ...blankLine(sign < 0 ? 'Account' : 'DepositLine'), account_id: c.account_id, amount: c.amount, description: memo }];
      const posted = this.post(t);
      const saved: Txn = { ...t, amount: posted.total, edit_seq: 1, created_at: new Date().toISOString(), modified_at: new Date().toISOString() };
      this.txnStore.set(saved.id, { txn: saved, postings: posted.postings, total: posted.total, seq: this.seq++ });
      this.emit('txn', saved.id, 'created');
      return saved.id;
    };
    const rec: Reconciliation = {
      id: crypto.randomUUID(),
      account_id: accountId,
      statement_date: body.statement_date,
      beginning_balance: this.beginningBalance(accountId),
      ending_balance: body.ending_balance,
      service_charge_txn_id: charge(body.service_charge, 'Service Charge', -1),
      interest_txn_id: charge(body.interest, 'Interest Earned', 1),
      adjustment_txn_id: null,
      finished_at: null,
      finished_by: null,
      cleared_txn_ids: [],
    };
    this.reconciliations.push(rec);
    this.emit('reconciliation', rec.id, 'created');
    return this.delay(() => rec);
  }

  reconciliation(co: CompanyId, id: string): Promise<ReconciliationView> {
    this.checkCompany(co);
    const rec = this.reconciliations.find((r) => r.id === id);
    if (!rec) return Promise.reject(new ApiError(404, 'not_found', 'No such reconciliation'));
    return this.delay(() => ({ reconciliation: rec, lines: this.reconcileLines(rec), status: this.reconcileStatus(rec) }));
  }

  markReconcile(co: CompanyId, id: string, txnIds: string[], marked: boolean): Promise<ReconcileStatus> {
    this.checkCompany(co);
    const rec = this.reconciliations.find((r) => r.id === id && !r.finished_at);
    if (!rec) return Promise.reject(new ApiError(404, 'not_found', 'No reconciliation in progress'));
    for (const txnId of txnIds) {
      const s = this.txnStore.get(txnId);
      if (!s) continue;
      s.postings = s.postings.map((p) => (p.account_id === rec.account_id && p.cleared !== 'Cleared' ? { ...p, cleared: marked ? 'Pending' : 'Uncleared' } : p));
    }
    this.emit('reconciliation', id, 'updated');
    return this.delay(() => this.reconcileStatus(rec));
  }

  finishReconcile(co: CompanyId, id: string, adjust: boolean): Promise<Reconciliation> {
    this.checkCompany(co);
    const rec = this.reconciliations.find((r) => r.id === id && !r.finished_at);
    if (!rec) return Promise.reject(new ApiError(404, 'not_found', 'No reconciliation in progress'));
    const status = this.reconcileStatus(rec);
    if (status.difference !== 0 && !adjust) return Promise.reject(new ApiError(400, 'invalid', `The difference is ${(status.difference / 100).toFixed(2)}; mark more lines or enter an adjustment.`));
    if (status.difference !== 0) {
      const disc = this.lists.accounts.find((a) => a.role === 'ReconciliationDiscrepancies') ?? this.lists.accounts.find((a) => a.full_name === 'Ask My Accountant')!;
      const t = blankTxn('JournalEntry', rec.statement_date);
      const type = this.lists.accounts.find((a) => a.id === rec.account_id)?.account_type ?? 'Bank';
      const here = naturalBalance(type, status.difference); // debit-positive effect that brings the account to the statement
      t.memo = 'Balance Adjustment';
      t.amount = Math.abs(here);
      t.lines = [
        { ...blankLine('Journal'), account_id: rec.account_id, amount: here, description: t.memo },
        { ...blankLine('Journal'), account_id: disc.id, amount: -here, description: t.memo },
      ];
      const posted = this.post(t);
      const saved: Txn = { ...t, edit_seq: 1, created_at: new Date().toISOString(), modified_at: new Date().toISOString() };
      this.txnStore.set(saved.id, { txn: saved, postings: posted.postings.map((p) => (p.account_id === rec.account_id ? { ...p, cleared: 'Pending' as const } : p)), total: posted.total, seq: this.seq++ });
      this.emit('txn', saved.id, 'created');
      rec.adjustment_txn_id = saved.id;
    }
    const cleared: string[] = [];
    for (const s of this.txnStore.values()) {
      if (s.postings.some((p) => p.account_id === rec.account_id && p.cleared === 'Pending')) {
        s.postings = s.postings.map((p) => (p.account_id === rec.account_id && p.cleared === 'Pending' ? { ...p, cleared: 'Cleared' } : p));
        cleared.push(s.txn.id);
      }
    }
    rec.cleared_txn_ids = cleared;
    rec.finished_at = new Date().toISOString();
    rec.finished_by = 'Demo User';
    this.emit('reconciliation', id, 'finished');
    return this.delay(() => rec);
  }

  discardReconcile(co: CompanyId, id: string): Promise<void> {
    this.checkCompany(co);
    const i = this.reconciliations.findIndex((r) => r.id === id && !r.finished_at);
    if (i < 0) return Promise.reject(new ApiError(404, 'not_found', 'No reconciliation in progress'));
    const rec = this.reconciliations[i]!;
    for (const s of this.txnStore.values()) s.postings = s.postings.map((p) => (p.account_id === rec.account_id && p.cleared === 'Pending' ? { ...p, cleared: 'Uncleared' } : p));
    this.reconciliations.splice(i, 1);
    this.emit('reconciliation', id, 'deleted');
    return this.delay(() => undefined);
  }

  undoReconcile(co: CompanyId, accountId: string): Promise<Reconciliation | null> {
    this.checkCompany(co);
    if (this.reconciliations.some((r) => r.account_id === accountId && !r.finished_at)) return Promise.reject(new ApiError(400, 'invalid', 'Finish or discard the reconciliation in progress first'));
    const done = this.reconciliations.filter((r) => r.account_id === accountId && r.finished_at).sort((a, b) => b.statement_date.localeCompare(a.statement_date));
    const last = done[0];
    if (!last) return this.delay(() => null);
    for (const id of last.cleared_txn_ids) {
      const s = this.txnStore.get(id);
      if (s) s.postings = s.postings.map((p) => (p.account_id === accountId && p.cleared === 'Cleared' ? { ...p, cleared: 'Uncleared' } : p));
    }
    this.reconciliations = this.reconciliations.filter((r) => r.id !== last.id);
    this.emit('reconciliation', last.id, 'undone');
    return this.delay(() => last);
  }

  // ---- bank feeds (FIXTURE: ./feeds.ts) --------------------------------------

  private feed<T>(co: CompanyId, f: () => T): Promise<T> {
    this.checkCompany(co);
    try {
      const v = f();
      return this.delay(() => v);
    } catch (e) {
      return Promise.reject(e);
    }
  }
  feedsSummary(co: CompanyId) {
    return this.feed(co, () => this.feeds.summary());
  }
  feedTxns(co: CompanyId, query?: FeedQuery) {
    return this.feed(co, () => this.feeds.list(query));
  }
  feedTxn(co: CompanyId, id: string) {
    return this.feed(co, () => this.feeds.get(id));
  }
  async feedDetect(co: CompanyId, file: File) {
    const text = await file.text();
    return this.feed(co, () => this.feeds.detect(file.name, text));
  }
  async feedImport(co: CompanyId, req: FeedImportRequest) {
    const text = await req.file.text();
    return this.feed(co, () => this.feeds.import(req, req.file.name, text));
  }
  feedCandidates(co: CompanyId, id: string, days?: number) {
    return this.feed(co, () => this.feeds.candidates(id, days));
  }
  feedMatch(co: CompanyId, id: string, txnId: string) {
    return this.feed(co, () => this.feeds.match(id, txnId));
  }
  feedPreview(co: CompanyId, id: string, req: AddRequest) {
    return this.feed(co, () => {
      const p = this.feeds.preview(id, req);
      const posted = this.post(p.txn);
      return { ...p, postings: posted.postings, total: posted.total, sales_tax: posted.sales_tax };
    });
  }
  feedAdd(co: CompanyId, id: string, req: AddRequest) {
    return this.feed(co, () => this.feeds.add(id, req));
  }
  feedAddAll(co: CompanyId, ids: string[], req?: AddRequest) {
    return this.feed(co, () => this.feeds.addAll(ids, req));
  }
  feedIgnore(co: CompanyId, ids: string[]) {
    return this.feed(co, () => this.feeds.ignore(ids));
  }
  feedUndo(co: CompanyId, id: string) {
    return this.feed(co, () => this.feeds.undo(id));
  }
  feedConnections(co: CompanyId) {
    return this.feed(co, () => this.feeds.connections);
  }
  createFeedConnection(co: CompanyId, c: FeedConnection) {
    return this.feed(co, () => this.feeds.createConnection(c));
  }
  updateFeedConnection(co: CompanyId, c: FeedConnection) {
    return this.feed(co, () => this.feeds.updateConnection(c));
  }
  deleteFeedConnection(co: CompanyId, id: string, editSeq: number) {
    return this.feed(co, () => this.feeds.deleteConnection(id, editSeq));
  }
  setFeedCredentials(co: CompanyId, id: string, value: string) {
    return this.feed(co, () => this.feeds.setCredentials(id, value));
  }
  syncFeedConnection(co: CompanyId, id: string) {
    return this.feed(co, () => this.feeds.sync(id));
  }
  feedRemoteAccounts(co: CompanyId, id: string) {
    return this.feed(co, () => this.feeds.remoteAccounts(id));
  }
  simplefinClaim(co: CompanyId, setupToken: string) {
    return this.feed(co, () => this.feeds.simplefinClaim(setupToken));
  }
  feedRules(co: CompanyId) {
    return this.feed(co, () => [...this.feeds.rules].sort((a, b) => Number(a.priority) - Number(b.priority)));
  }
  createFeedRule(co: CompanyId, r: FeedRule) {
    return this.feed(co, () => this.feeds.createRule(r));
  }
  updateFeedRule(co: CompanyId, r: FeedRule) {
    return this.feed(co, () => this.feeds.updateRule(r));
  }
  deleteFeedRule(co: CompanyId, id: string) {
    return this.feed(co, () => this.feeds.deleteRule(id));
  }
  reorderFeedRules(co: CompanyId, ids: string[]) {
    return this.feed(co, () => this.feeds.reorderRules(ids));
  }
  applyFeedRules(co: CompanyId, ids?: string[], accountId?: string | null) {
    return this.feed(co, () => this.feeds.applyRules(ids, accountId));
  }
  async amazonOrders(co: CompanyId, file: File, accountId?: string | null) {
    const text = await file.text();
    return this.feed(co, () => this.feeds.amazonOrders(text, accountId));
  }
  amazonApply(co: CompanyId, preview: AmazonPreview) {
    return this.feed(co, () => this.feeds.amazonApply(preview));
  }

  // ---- company: info, closing date, merge ------------------------------------

  putCompanyInfo(co: CompanyId, info: CompanyInfo): Promise<CompanyInfo> {
    this.checkCompany(co);
    try {
      this.checkInfo(info);
    } catch (e) {
      return Promise.reject(e);
    }
    if (co === FIXTURE_COMPANY_ID) this.info = clone(info);
    else this.extraCompanies.set(co, clone(info));
    this.emit('company', co, 'updated');
    return this.delay(() => this.infoOf(co));
  }

  closingDate(co: CompanyId): Promise<string | null> {
    this.checkCompany(co);
    return this.delay(() => this.closing);
  }

  putClosingDate(co: CompanyId, date: string | null): Promise<string | null> {
    this.checkCompany(co);
    if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return Promise.reject(new ApiError(400, 'invalid', 'Enter a valid date', { field: 'closing_date' }));
    this.closing = date;
    this.emit('company', FIXTURE_COMPANY_ID, 'updated');
    return this.delay(() => this.closing);
  }

  /**
   * Merge `from` into `into`: every reference moves, then `from` is gone. As the
   * server's lb-store does it: same list, same type (accounts), neither a
   * parent of the other, and the survivor keeps its own name.
   */
  merge(co: CompanyId, req: MergeRequest): Promise<void> {
    this.checkCompany(co);
    try {
      if (req.from === req.into) throw new ApiError(400, 'invalid', 'Choose two different records');
      const list: ListName = req.kind === 'account' ? 'accounts' : req.kind === 'entity' ? 'entities' : 'items';
      const rows = this.lists[list] as Array<Account | Entity | Item>;
      const from = rows.find((r) => r.id === req.from);
      const into = rows.find((r) => r.id === req.into);
      if (!from || !into) throw new ApiError(404, 'not_found', 'No such record');
      if (req.kind === 'account' && (from as Account).account_type !== (into as Account).account_type) throw new ApiError(400, 'invalid', 'Accounts must be the same type to merge');
      if (req.kind === 'entity' && (from as Entity).kind !== (into as Entity).kind) throw new ApiError(400, 'invalid', 'Names must be the same kind (customer, vendor…) to merge');
      if (req.kind === 'item' && (from as Item).item_type !== (into as Item).item_type) throw new ApiError(400, 'invalid', 'Items must be the same type to merge');
      const isAncestor = (a: string, b: string) => {
        for (let cur = rows.find((r) => r.id === b); cur; cur = rows.find((r) => r.id === cur!.parent_id)) if (cur.parent_id === a) return true;
        return false;
      };
      if (isAncestor(req.from, req.into) || isAncestor(req.into, req.from)) throw new ApiError(400, 'invalid', "One is the other's parent; move the subrecords first");
      const swap = <T extends string | null>(v: T): T => (v === req.from ? (req.into as T) : v);
      for (const s of this.txnStore.values()) {
        const t = s.txn;
        if (req.kind === 'account') {
          t.account_id = swap(t.account_id);
          t.to_account_id = swap(t.to_account_id);
          t.ar_ap_account_id = swap(t.ar_ap_account_id);
        }
        if (req.kind === 'entity') t.entity_id = swap(t.entity_id);
        if (req.kind === 'item') t.sales_tax_item_id = swap(t.sales_tax_item_id);
        for (const l of t.lines) {
          if (req.kind === 'account') l.account_id = swap(l.account_id);
          if (req.kind === 'entity') l.entity_id = swap(l.entity_id);
          if (req.kind === 'item') l.item_id = swap(l.item_id);
        }
        for (const p of s.postings) {
          if (req.kind === 'account') p.account_id = swap(p.account_id);
          if (req.kind === 'entity') p.entity_id = swap(p.entity_id);
          if (req.kind === 'item') p.item_id = swap(p.item_id);
        }
      }
      // Postings to the same account on one transaction collapse (as the server's reposting would).
      for (const s of this.txnStore.values()) {
        if (req.kind !== 'account') break;
        const merged = new Map<string, Posting>();
        for (const p of s.postings) {
          const key = `${p.account_id}|${p.entity_id ?? ''}|${p.item_id ?? ''}|${p.class_id ?? ''}`;
          const prev = merged.get(key);
          if (prev) prev.amount += p.amount;
          else merged.set(key, { ...p });
        }
        s.postings = [...merged.values()].filter((p) => p.amount !== 0);
      }
      for (const r of rows) if (r.parent_id === req.from) r.parent_id = req.into;
      if (req.kind === 'account') {
        for (const e of this.lists.entities) e.default_expense_account_id = swap(e.default_expense_account_id);
        for (const i of this.lists.items) {
          i.income_account_id = swap(i.income_account_id);
          i.expense_account_id = swap(i.expense_account_id);
          i.asset_account_id = swap(i.asset_account_id);
          i.deposit_account_id = swap(i.deposit_account_id);
        }
      }
      if (req.kind === 'entity') {
        for (const i of this.lists.items) {
          i.preferred_vendor_id = swap(i.preferred_vendor_id);
          i.tax_agency_id = swap(i.tax_agency_id);
        }
      }
      rows.splice(rows.indexOf(from), 1);
      into.edit_seq += 1;
      this.emit(kindOfList(list), req.from, 'deleted');
      this.emit(kindOfList(list), req.into, 'updated');
      return this.delay(() => undefined);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  // ---- users, enrolment, my account, server, backups, attachments, import ----
  //
  // Server-level calls take no company; the ones that do are checked like the rest.

  private adm<T>(f: () => T, co?: CompanyId): Promise<T> {
    if (co !== undefined) this.checkCompany(co);
    try {
      const v = f();
      return this.delay(() => v);
    } catch (e) {
      return Promise.reject(e);
    }
  }
  users() {
    return this.adm(() => this.admin.listUsers());
  }
  user(id: string) {
    return this.adm(() => this.admin.user(id));
  }
  updateUser(id: string, update: UserUpdate) {
    return this.adm(() => this.admin.updateUser(id, update));
  }
  deleteUser(id: string) {
    return this.adm(() => this.admin.deleteUser(id));
  }
  grantAccess(userId: string, co: CompanyId, role: Role) {
    return this.adm(() => this.admin.grantAccess(userId, co, role), co);
  }
  revokeAccess(userId: string, co: CompanyId) {
    return this.adm(() => this.admin.revokeAccess(userId, co), co);
  }
  enrollments() {
    return this.adm(() => this.admin.listEnrollments());
  }
  createEnrollment(body: NewEnrolment) {
    return this.adm(() => this.admin.createEnrollment(body));
  }
  revokeEnrollment(id: string) {
    return this.adm(() => this.admin.revokeEnrollment(id));
  }
  passkeys() {
    return this.adm(() => this.admin.myPasskeys());
  }
  renamePasskey(id: string, name: string) {
    return this.adm(() => this.admin.renamePasskey(id, name));
  }
  deletePasskey(id: string) {
    return this.adm(() => this.admin.deletePasskey(id));
  }
  devices() {
    return this.adm(() => this.admin.myDevices());
  }
  revokeDevice(id: string) {
    return this.adm(() => this.admin.revokeDevice(id));
  }
  sessions() {
    return this.adm(() => this.admin.mySessions());
  }
  revokeSession(id: string) {
    return this.adm(() => this.admin.revokeSession(id));
  }

  // ---- in-app feedback: kept in memory, as the server keeps it in feedback.db ----
  private feedback: Array<{ item: FeedbackItem; png: string | null }> = [];
  submitFeedback(body: NewFeedback): Promise<FeedbackItem> {
    if (!body.comment.trim()) return Promise.reject(new ApiError(400, 'invalid', 'say what you think first'));
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const item: FeedbackItem = {
      id,
      fix_tag: id.replaceAll('-', '').slice(0, 16),
      created_at: now,
      received_at: now,
      source: null,
      origin_id: null,
      author: { id: 'fixture-user', name: 'Demo User' },
      company: body.company_id ? { id: body.company_id, name: this.info.name } : null,
      comment: body.comment.trim(),
      context: body.context,
      app_version: 'fixtures',
      has_screenshot: !!body.screenshot_png,
      resolved_at: null,
      resolved_by: null,
      fixed_in: null,
      forward: null,
    };
    this.feedback.unshift({ item, png: body.screenshot_png ?? null });
    return this.delay(() => clone(item));
  }
  myFeedback() {
    return this.delay(() => this.feedback.map((f) => clone(f.item)));
  }
  feedbackScreenshotUrl(id: string) {
    const png = this.feedback.find((f) => f.item.id === id)?.png;
    return png ? `data:image/png;base64,${png}` : '';
  }
  server() {
    return this.adm(() => this.admin.serverView());
  }
  putServer(settings: ServerSettings) {
    return this.adm(() => this.admin.putServer(settings));
  }
  secrets() {
    return this.adm(() => this.admin.secrets());
  }
  putSecret(name: string, value: string) {
    return this.adm(() => this.admin.putSecret(name, value));
  }
  deleteSecret(name: string) {
    return this.adm(() => this.admin.deleteSecret(name));
  }
  update() {
    return this.adm(() => this.admin.update());
  }
  checkUpdate() {
    return this.adm(() => this.admin.checkUpdate());
  }
  installUpdate(restart: boolean) {
    return this.adm(() => this.admin.installUpdate(restart));
  }
  tunnel() {
    return this.adm(() => this.admin.tunnel());
  }
  putTunnel(update: TunnelUpdate) {
    return this.adm(() => this.admin.putTunnel(update));
  }
  serverBackupsStatus() {
    return this.adm(() => this.admin.serverBackupsStatus());
  }
  backups(co: CompanyId) {
    return this.adm(() => this.admin.backups(), co);
  }
  backupsStatus(co: CompanyId) {
    return this.adm(() => this.admin.backupsStatus(), co);
  }
  runBackup(co: CompanyId) {
    return this.adm(() => this.admin.runBackup(), co);
  }
  verifyBackup(co: CompanyId, id: string, _destination: number, unlock?: RestoreRequest) {
    return this.adm(() => this.admin.verifyBackup(id, unlock), co);
  }
  restoreBackup(co: CompanyId, id: string, _destination: number, body: RestoreRequest) {
    // The restored company joins the picker's list (sharing these books, as every extra company here does).
    return this.adm(() => {
      const r = this.admin.restoreBackup(id, body);
      this.extraCompanies.set(r.id, { ...clone(this.info), name: r.name });
      return r;
    }, co);
  }
  exportCompany(co: CompanyId): Promise<FileDownload> {
    this.checkCompany(co);
    const json = JSON.stringify({ format: 'librebooks-fixture-export', company: this.info, lists: this.lists, txns: [...this.txnStore.values()].map((s) => s.txn) });
    return this.delay(() => ({ blob: new Blob([json], { type: 'application/zip' }), filename: 'juniper-hill-woodworks.lbk' }));
  }
  attachments(co: CompanyId, query?: AttachmentQuery) {
    return this.adm(() => this.admin.attachments(query), co);
  }
  uploadAttachment(co: CompanyId, file: File, record?: AttachmentRecord) {
    return this.adm(() => this.admin.upload(file, record), co);
  }
  attachRecord(co: CompanyId, id: string, record: AttachmentRecord) {
    return this.adm(() => this.admin.attach(id, record), co);
  }
  deleteAttachment(co: CompanyId, id: string) {
    return this.adm(() => this.admin.deleteAttachment(id), co);
  }
  attachmentUrl(_co: CompanyId, id: string) {
    return this.admin.attachmentUrl(id);
  }
  qbdStatus(co: CompanyId, wait?: number) {
    this.checkCompany(co);
    // Long-poll like the server: answer when the running job reports progress or finishes, or when `wait` runs out.
    return this.admin.qbdWaitChange(wait ?? 0).then(() => this.delay(() => this.admin.qbdStatus()));
  }
  putQbdSettings(co: CompanyId, settings: ImportSettings, bridgeKey?: string | null) {
    return this.adm(() => this.admin.putQbdSettings(settings, bridgeKey), co);
  }
  qbdSync(co: CompanyId, opts?: Partial<SyncBody>) {
    return this.adm(() => this.admin.qbdSync(opts), co);
  }
  qbdParityRun(co: CompanyId, opts?: Partial<ParityBody>) {
    return this.adm(() => this.admin.qbdParityRun(opts), co);
  }
  qbdParity(co: CompanyId, wait?: number) {
    this.checkCompany(co);
    return this.admin.qbdWaitIdle(wait ?? 0).then(() => this.delay(() => this.admin.qbdParity()));
  }
  qbwcFile(co: CompanyId): Promise<FileDownload> {
    return this.adm(() => ({ blob: this.admin.qbwcFile(), filename: `librebooks-${slug(this.info.name)}.qwc` }), co);
  }
  openInQuickBooks(co: CompanyId) {
    return this.adm(() => this.admin.openInQuickBooks(), co);
  }
  qbwcPassword(co: CompanyId, password?: string | null) {
    return this.adm(() => this.admin.qbwcPassword(password), co);
  }

  hoursExchange(co: CompanyId) {
    return this.adm(() => this.hours.get(), co);
  }
  putHoursExchange(co: CompanyId, settings: HoursExchangeSettings) {
    return this.adm(() => this.hours.put(settings), co);
  }
  putHoursKey(co: CompanyId, key: string) {
    return this.adm(() => this.hours.putKey(key), co);
  }
  hoursStatus(co: CompanyId) {
    return this.adm(() => this.hours.pullStatus(), co);
  }
  hoursFetchNow(co: CompanyId) {
    return this.adm(() => this.hours.fetchNow(), co);
  }
  integrationTokens(co: CompanyId) {
    return this.adm(() => this.hours.listTokens(), co);
  }
  createIntegrationToken(co: CompanyId, body: NewIntegrationToken) {
    return this.adm(() => this.hours.mintToken(body), co);
  }
  revokeIntegrationToken(co: CompanyId, id: string) {
    return this.adm(() => this.hours.revokeToken(id), co);
  }

  /** Tests: stop a running fixture sync's timers. */
  dispose() {
    this.admin.dispose();
  }

  // ---- events ---------------------------------------------------------------

  subscribe(co: CompanyId, handlers: EventHandlers): EventSubscription {
    this.checkCompany(co);
    this.listeners.add(handlers);
    handlers.onStatus?.('connecting');
    setTimeout(() => handlers.onStatus?.('open'), 50);
    return { close: () => this.listeners.delete(handlers) };
  }

  // ---- dev helpers (window.__librebooks) -------------------------------------

  /** Pretend another user saved this transaction: bumps edit_seq and emits. */
  simulateRemoteEdit(txnId: string): boolean {
    const s = this.txnStore.get(txnId);
    if (!s) return false;
    s.txn = { ...s.txn, edit_seq: s.txn.edit_seq + 1, memo: `${s.txn.memo ?? ''} (edited elsewhere)`.trim(), modified_by: 'someone-else' };
    this.emit('txn', txnId, 'updated');
    return true;
  }

  /** Ids of the seeded records, for tests and the console. */
  find(kind: 'account' | 'entity' | 'item', fullName: string): string | undefined {
    const list: Array<{ id: string; full_name: string }> =
      kind === 'account' ? this.lists.accounts : kind === 'entity' ? (this.lists.entities as Entity[]) : this.lists.items;
    return list.find((r) => r.full_name === fullName)?.id;
  }
}

function kindOfList(list: ListName): string {
  switch (list) {
    case 'accounts':
      return 'account';
    case 'entities':
      return 'entity';
    case 'items':
      return 'item';
    case 'classes':
      return 'class';
    case 'payment-methods':
      return 'payment_method';
    case 'sales-tax-codes':
      return 'sales_tax_code';
    case 'sales-reps':
      return 'sales_rep';
    case 'terms':
      return 'terms';
    case 'types':
      return 'type';
    case 'payroll-items':
      return 'payroll_item';
  }
}

/** lb-core's `PayrollItem::normalised`: fields its kind doesn't use cleared, `paid_by` agreeing with the kind. */
function normalisePayrollItem(i: PayrollItem): PayrollItem {
  const tax = i.kind === 'FederalTax' || i.kind === 'StateTax' || i.kind === 'OtherTax';
  const paid_by = i.kind === 'CompanyContribution' ? 'Company' : tax ? i.paid_by : 'Employee';
  const r: PayrollItem = { ...i, wage_type: i.kind === 'Wage' ? (i.wage_type ?? 'Salary') : null, tax_type: tax ? (i.tax_type ?? 'Other') : null, paid_by };
  const effect = payrollEffect(r);
  if (effect === 'Earning') return { ...r, liability_account_id: null, agency_id: null, agency_account_number: null };
  if (effect === 'Withholding') return { ...r, expense_account_id: null };
  return r;
}

/** A file-name-safe form of a company name, as lb-backup's `slug` makes it. */
function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'company'
  );
}

export { FIXTURE_COMPANY_ID, STRESS_ACCOUNT_ID };
