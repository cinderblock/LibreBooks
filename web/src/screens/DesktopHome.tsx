// The desktop Home page, after QuickBooks': the workflow lanes in the middle,
// balances down the right, and what needs doing today across the top.

import { Button, Skeleton, Text, UnstyledButton } from '@mantine/core';
import { IconAlarm, IconBuildingBank, IconChevronRight, IconFileAlert, IconRepeat } from '@tabler/icons-react';
import type { CSSProperties, ReactNode } from 'react';
import { useAccounts, useBalanceMap, useCompanyInfo, useMemorizedDue, usePayrollLiabilities, useTxns, useUndeposited } from '~/api/hooks';
import { naturalBalance } from '~/lib/accountTypes';
import { addDays, formatDateShort, isoToLocalDate, todayIso } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import { TXN_LABEL } from '~/lib/txnTypes';
import { useMenuPrefs } from '~/shell/useMenuPrefs';
import { useOpenWindow } from '~/windows/WindowsProvider';
import { paths } from '~/windows/paths';
import { HomeFlow } from './HomeFlow';
import classes from './home.module.css';

function Reminder({ icon, tone, count, label, onClick }: { icon: ReactNode; tone: string; count: number; label: string; onClick(): void }) {
  if (!count) return null;
  return (
    <UnstyledButton className={classes.reminder} onClick={onClick} style={{ '--tone': `var(--mantine-color-${tone}-6)` } as CSSProperties}>
      {icon}
      <span>
        <span className={classes.reminderCount}>{count}</span> {label}
      </span>
      <IconChevronRight size={14} opacity={0.5} />
    </UnstyledButton>
  );
}

export function DesktopHome() {
  const open = useOpenWindow();
  const prefs = useMenuPrefs();
  const { data: info } = useCompanyInfo();
  const { data: accounts, isLoading } = useAccounts();
  const balances = useBalanceMap();
  const recent = useTxns({ descending: true, limit: 10 });
  const bills = useTxns({ types: ['Bill'], open_only: true });
  const invoices = useTxns({ types: ['Invoice'], open_only: true });
  const undeposited = useUndeposited();
  const memorized = useMemorizedDue();
  const owed = usePayrollLiabilities({ to: todayIso() });

  const today = todayIso();
  const weekOut = addDays(today, 7);
  const billsDue = (bills.data ?? []).filter((b) => b.due_date && b.due_date <= weekOut).length;
  const overdue = (invoices.data ?? []).filter((i) => i.due_date && i.due_date < today).length;
  const toDeposit = undeposited.data?.length ?? 0;
  const memorizedDue = memorized.data?.length ?? 0;
  const liabilitiesOwed = (owed.data ?? []).filter((l) => l.balance > 0).length;

  const money = (accounts ?? []).filter((a) => a.is_active && (a.account_type === 'Bank' || a.account_type === 'CreditCard'));
  const firstBank = money.find((a) => a.account_type === 'Bank');
  const total = (type: 'AccountsReceivable' | 'AccountsPayable') =>
    (accounts ?? []).filter((a) => a.account_type === type).reduce((s, a) => s + naturalBalance(a.account_type, balances.get(a.id) ?? 0), 0);
  const dateLine = isoToLocalDate(today).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

  return (
    <div className={classes.page}>
      <div className={classes.hello}>
        <h1>{info?.name ?? 'Home'}</h1>
        <span className={classes.today}>{dateLine}</span>
      </div>

      {(billsDue || overdue || toDeposit || memorizedDue) > 0 && (
        <div className={classes.reminders} aria-label="Reminders">
          <Reminder icon={<IconAlarm size={16} />} tone="orange" count={billsDue} label={billsDue === 1 ? 'bill due this week' : 'bills due this week'} onClick={() => open(paths.form('pay-bills'))} />
          <Reminder icon={<IconFileAlert size={16} />} tone="red" count={overdue} label={overdue === 1 ? 'overdue invoice' : 'overdue invoices'} onClick={() => open(paths.report('OpenInvoices'))} />
          <Reminder icon={<IconBuildingBank size={16} />} tone="brand" count={toDeposit} label={toDeposit === 1 ? 'payment to deposit' : 'payments to deposit'} onClick={() => open(paths.form('deposit'))} />
          <Reminder icon={<IconRepeat size={16} />} tone="blue" count={memorizedDue} label={memorizedDue === 1 ? 'memorized transaction due' : 'memorized transactions due'} onClick={() => open(paths.memorized())} />
        </div>
      )}

      <div className={classes.grid}>
        <div className={classes.column}>
          <section className={classes.panel} aria-label="Workflow">
            <HomeFlow prefs={prefs} counts={{ billsDue, toDeposit, overdueInvoices: overdue, liabilitiesOwed }} registerPath={firstBank ? paths.register(firstBank.id) : paths.accounts()} />
          </section>

          <section className={classes.panel}>
            <div className={classes.panelHead}>
              <h2 className={classes.panelTitle}>Recent transactions</h2>
              <Button variant="subtle" size="compact-xs" rightSection={<IconChevronRight size={14} />} onClick={() => open(paths.report('TransactionListByDate', { dates: 'ThisMonthToDate' }))}>
                View all
              </Button>
            </div>
            <div className={classes.rows}>
              {recent.isLoading && <Skeleton h={200} m="sm" />}
              {(recent.data ?? []).map((t) => (
                <UnstyledButton key={t.id} className={`${classes.row} ${classes.txnRow}`} onClick={() => open(paths.txn(t.id))}>
                  <span className={classes.txnDate}>{formatDateShort(t.date)}</span>
                  <span className={classes.rowMain}>
                    <div className={classes.rowTitle}>{t.entity_name ?? t.memo ?? '—'}</div>
                    <div className={classes.rowSub}>
                      {TXN_LABEL[t.txn_type]}
                      {t.number ? ` ${t.number}` : ''}
                      {t.memo && t.entity_name ? ` · ${t.memo}` : ''}
                    </div>
                  </span>
                  <span className={classes.amount}>{formatMoney(t.amount)}</span>
                </UnstyledButton>
              ))}
              {recent.data?.length === 0 && (
                <Text c="dimmed" size="sm" p="md">
                  Nothing entered yet. Start with a check, a bill or an invoice above.
                </Text>
              )}
            </div>
          </section>
        </div>

        <div className={classes.column}>
          <div className={classes.stats}>
            <UnstyledButton className={classes.stat} onClick={() => open(paths.report('ArAgingSummary'))}>
              <span className={classes.statLabel}>Customers owe you</span>
              <span className={classes.statValue}>{formatMoney(total('AccountsReceivable'), { symbol: true })}</span>
              <span className={classes.statNote}>{overdue ? `${overdue} overdue` : 'Nothing overdue'}</span>
            </UnstyledButton>
            <UnstyledButton className={classes.stat} onClick={() => open(paths.report('ApAgingSummary'))}>
              <span className={classes.statLabel}>You owe vendors</span>
              <span className={classes.statValue}>{formatMoney(total('AccountsPayable'), { symbol: true })}</span>
              <span className={classes.statNote}>{billsDue ? `${billsDue} due this week` : 'Nothing due this week'}</span>
            </UnstyledButton>
          </div>

          <section className={classes.panel}>
            <div className={classes.panelHead}>
              <h2 className={classes.panelTitle}>Account balances</h2>
              <Button variant="subtle" size="compact-xs" rightSection={<IconChevronRight size={14} />} onClick={() => open(paths.accounts())}>
                All accounts
              </Button>
            </div>
            <div className={classes.rows} data-testid="home-balances">
              {isLoading && <Skeleton h={160} m="sm" />}
              {money.map((a) => {
                const bal = naturalBalance(a.account_type, balances.get(a.id) ?? 0);
                return (
                  <UnstyledButton key={a.id} className={classes.row} onClick={() => open(paths.register(a.id))}>
                    <span className={classes.rowMain}>
                      <div className={classes.rowTitle}>{a.full_name}</div>
                      <div className={classes.rowSub}>{a.account_type === 'Bank' ? 'Bank' : 'Credit card'}</div>
                    </span>
                    <span className={`${classes.amount} ${bal < 0 ? classes.negative : ''}`}>{formatMoney(bal)}</span>
                  </UnstyledButton>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
