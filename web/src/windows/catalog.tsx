// What each kind of window renders, and its title until the window sets a
// better one (a register names its account, a report its subject).
//
// Home ships with the shell; every other window's code loads the first time
// one opens, and in idle moments after the first screen is up
// (`prefetchWindows`), so opening one rarely waits on the network.

import type { ReactNode } from 'react';
import { Home } from '~/screens/Home';
import { FORM_LABELS } from '~/shell/menus';
import { lazyWindow } from './lazyWindow';
import type { WindowDesc, WindowKind } from './model';
import { LIST_TITLES, recordWindowTitle } from './titles';

interface KindDef {
  render(desc: WindowDesc): ReactNode;
  title(desc: WindowDesc): string;
}

// One loader per module; windows from the same module share it.
const formWindows = () => import('./formWindows');
const centers = () => import('~/screens/Centers');
const reports = () => import('~/screens/Reports');

const W = {
  accounts: lazyWindow(() => import('~/screens/ChartOfAccounts').then((m) => m.ChartOfAccounts)),
  register: lazyWindow(() => import('~/screens/Register').then((m) => m.Register)),
  center: lazyWindow(() => centers().then((m) => m.Center)),
  banking: lazyWindow(() => import('~/screens/Banking').then((m) => m.Banking)),
  check: lazyWindow(() => formWindows().then((m) => m.CheckWindow)),
  form: lazyWindow(() => formWindows().then((m) => m.FormWindow)),
  txn: lazyWindow(() => import('~/screens/TxnWindow').then((m) => m.TxnWindow)),
  reportCenter: lazyWindow(() => reports().then((m) => m.ReportCenter)),
  report: lazyWindow(() => reports().then((m) => m.ReportWindow)),
  find: lazyWindow(() => import('~/screens/Find').then((m) => m.Find)),
  statementCharges: lazyWindow(() => import('~/screens/StatementCharges').then((m) => m.StatementCharges)),
  list: lazyWindow(() => import('~/screens/Lists').then((m) => m.ListWindow)),
  record: lazyWindow(() => import('~/screens/RecordWindow').then((m) => m.RecordWindow)),
  company: lazyWindow(() => import('~/screens/Company').then((m) => m.Company)),
  reconcile: lazyWindow(() => import('~/screens/Reconcile').then((m) => m.Reconcile)),
  feeds: lazyWindow(() => import('~/screens/feeds/BankFeeds').then((m) => m.BankFeeds)),
  memorized: lazyWindow(() => import('~/screens/Memorized').then((m) => m.MemorizedList)),
  attachments: lazyWindow(() => import('~/screens/Attachments').then((m) => m.Attachments)),
  merge: lazyWindow(() => import('~/screens/Merge').then((m) => m.MergeWindow)),
  account: lazyWindow(() => import('~/screens/MyAccount').then((m) => m.MyAccount)),
  feedback: lazyWindow(() => import('~/feedback/MyFeedback').then((m) => m.MyFeedback)),
  users: lazyWindow(() => import('~/screens/admin/Users').then((m) => m.UsersWindow)),
  enrollments: lazyWindow(() => import('~/screens/admin/Enrollments').then((m) => m.EnrollmentsWindow)),
  server: lazyWindow(() => import('~/screens/admin/Server').then((m) => m.ServerWindow)),
  backups: lazyWindow(() => import('~/screens/admin/Backups').then((m) => m.BackupsWindow)),
  import: lazyWindow(() => import('~/screens/admin/Import').then((m) => m.ImportWindow)),
  librehours: lazyWindow(() => import('~/screens/admin/LibreHours').then((m) => m.LibreHoursWindow)),
};

const C = Object.fromEntries(Object.entries(W).map(([k, v]) => [k, v.Component])) as { [K in keyof typeof W]: (typeof W)[K]['Component'] };

export const WINDOW_KINDS: Record<WindowKind, KindDef> = {
  home: { render: () => <Home />, title: () => 'Home' },
  accounts: { render: () => <C.accounts />, title: () => 'Chart of Accounts' },
  register: { render: () => <C.register />, title: () => 'Register' },
  customers: { render: () => <C.center which="customers" />, title: () => 'Customer Center' },
  vendors: { render: () => <C.center which="vendors" />, title: () => 'Vendor Center' },
  employees: { render: () => <C.center which="employees" />, title: () => 'Employee Center' },
  banking: { render: () => <C.banking />, title: () => 'Banking' },
  check: { render: () => <C.check />, title: () => 'Write Checks' },
  txn: { render: () => <C.txn />, title: () => 'Transaction' },
  reports: { render: () => <C.reportCenter />, title: () => 'Report Center' },
  report: { render: () => <C.report />, title: () => 'Report' },
  find: { render: () => <C.find />, title: () => 'Find' },
  'statement-charges': { render: () => <C.statementCharges />, title: () => 'Enter Statement Charges' },
  list: { render: () => <C.list />, title: (d) => LIST_TITLES[d.params.list ?? ''] ?? 'List' },
  record: { render: () => <C.record />, title: (d) => recordWindowTitle(d.params) },
  company: { render: () => <C.company />, title: () => 'Company' },
  form: { render: () => <C.form />, title: (d) => formTitle(d.params.form ?? '') },
  reconcile: { render: () => <C.reconcile />, title: () => 'Reconcile' },
  feeds: { render: () => <C.feeds />, title: () => 'Bank Feeds' },
  memorized: { render: () => <C.memorized />, title: () => 'Memorized Transaction List' },
  attachments: { render: () => <C.attachments />, title: () => 'Attachments' },
  merge: { render: () => <C.merge />, title: () => 'Merge' },
  account: { render: () => <C.account />, title: () => 'My Account' },
  feedback: { render: () => <C.feedback />, title: () => 'My Feedback' },
  users: { render: () => <C.users />, title: () => 'Users and Roles' },
  enrollments: { render: () => <C.enrollments />, title: () => 'Enrolment Links' },
  server: { render: () => <C.server />, title: () => 'Server Settings' },
  backups: { render: () => <C.backups />, title: () => 'Backups' },
  import: { render: () => <C.import />, title: () => 'Import from QuickBooks' },
  librehours: { render: () => <C.librehours />, title: () => 'LibreHours' },
};

/** A form window's title before its form loads (the form then names itself). */
function formTitle(slug: string): string {
  return slug === 'check' ? 'Write Checks' : (FORM_LABELS[slug] ?? 'Form');
}

export function windowTitle(desc: WindowDesc, titles: Record<string, string>): string {
  return titles[desc.key] ?? WINDOW_KINDS[desc.kind].title(desc);
}

/**
 * The order windows are fetched in when the app is idle: what a bookkeeper
 * opens most first (the forms, the registers, the centres and reports), then
 * the rest in the order above (the admin screens last).
 */
const PREFETCH_FIRST: Array<keyof typeof W> = ['check', 'form', 'register', 'center', 'reportCenter', 'report', 'accounts', 'txn', 'banking'];
const PREFETCH_ORDER = [...PREFETCH_FIRST, ...(Object.keys(W) as Array<keyof typeof W>).filter((k) => !PREFETCH_FIRST.includes(k))];

let prefetchStarted = false;

/**
 * Fetch every window's code, one at a time, in idle moments after the first
 * screen is up. Skipped when the browser asks to save data; then windows load
 * when they open, as before.
 */
export function prefetchWindows(): void {
  if (prefetchStarted) return;
  prefetchStarted = true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return;
  const idle: (cb: () => void) => void =
    typeof window.requestIdleCallback === 'function' ? (cb) => window.requestIdleCallback(cb, { timeout: 4000 }) : (cb) => setTimeout(cb, 200);
  const queue = [...PREFETCH_ORDER];
  const next = () => {
    const k = queue.shift();
    if (!k) return;
    // A failure here is fine: the window loads (and reports any error) when it opens.
    void W[k]
      .preload()
      .catch(() => undefined)
      .then(() => idle(next));
  };
  idle(next);
}
