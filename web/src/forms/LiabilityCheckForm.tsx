// Liability Check: a saved one (QuickZoom from a register, the Find window or
// Pay Liabilities' summary), or one written by hand. QBD's face: the bank
// account, the payee, the period it pays for, then the Payroll Liabilities tab
// (payroll items and amounts) and the Expenses tab (penalties, interest).

import { Checkbox, Group, Loader, Tabs, Text, TextInput } from '@mantine/core';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useAccountIndex, useBalanceMap, useIndex, useNextNumber, usePayrollItems } from '~/api/hooks';
import type { PayrollItem, SaveOutcome, Txn } from '~/api/types';
import { DateField } from '~/inputs/DateField';
import { LineGrid, type GridColumn } from '~/inputs/LineGrid';
import { MoneyField } from '~/inputs/MoneyField';
import { AccountQuickFill, NameQuickFill, PayrollItemQuickFill } from '~/inputs/pickers';
import { useDateWarning } from '~/inputs/useDateWarning';
import { CHECK_ACCOUNT_TYPES, naturalBalance } from '~/lib/accountTypes';
import { todayIso } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import { isLiabilityItem } from '~/lib/payroll';
import { paths } from '~/windows/paths';
import {
  blankExpenseLine,
  blankLiabilityLine,
  isBlankExpenseLine,
  isBlankLiabilityLine,
  liabilityCheckFromTxn,
  liabilityCheckServerErrors,
  liabilityCheckToTxn,
  liabilityCheckTotal,
  newLiabilityCheckDraft,
  validateLiabilityCheck,
  type ExpenseLineRow,
  type LiabilityCheckDraft,
  type LiabilityLineRow,
} from './liabilityDraft';
import { gridErrors, gridHasErrors, type TxnFormSpec } from './model';
import { FormBadges, TxnFormActions, TxnToolbar, useFormPrefs, useTxnForm } from './useTxnForm';
import classes from './forms.module.css';

function spec(items: ReadonlyMap<string, PayrollItem>): TxnFormSpec<LiabilityCheckDraft> {
  return {
    noun: 'liability check',
    newDraft: () => newLiabilityCheckDraft(todayIso()),
    fromTxn: liabilityCheckFromTxn,
    toTxn: liabilityCheckToTxn,
    validate: (d) => validateLiabilityCheck(d, items, isLiabilityItem),
    isEmpty: (d) => !d.entity_id && d.items.every(isBlankLiabilityLine) && d.expenses.every(isBlankExpenseLine),
    fingerprint: (d) => {
      const t = liabilityCheckToTxn(d);
      return JSON.stringify({ ...t, lines: t.lines.map((l) => ({ ...l, id: null })) });
    },
    serverErrors: liabilityCheckServerErrors,
    nextDraft: (d) => ({ ...newLiabilityCheckDraft(d.date), account_id: d.account_id }),
    newPath: paths.form('liability-check'),
    savedMessage: (out: SaveOutcome) => `Liability check${out.txn.number ? ` ${out.txn.number}` : ''} for ${formatMoney(out.total, { symbol: true })} saved.`,
    siblings: () => ({ types: ['LiabilityCheck'] }),
    title: (_d, saved) => (saved ? `Liability Check ${saved.number ?? ''}`.trim() : 'Liability Check'),
  };
}

export function LiabilityCheckForm({ saved, initial }: { saved: Txn | null; initial: Txn | null }) {
  const { data: items, isLoading } = usePayrollItems();
  const index = useIndex(items);
  if (isLoading || !items) return <Loader m="xl" />;
  return <Inner saved={saved} initial={initial} items={index} />;
}

function Inner({ saved, initial, items }: { saved: Txn | null; initial: Txn | null; items: ReadonlyMap<string, PayrollItem> }) {
  const payeeField = useRef<HTMLInputElement>(null);
  const form = useTxnForm({ spec: useMemo(() => spec(items), [items]), saved, initial, onSavedNew: () => payeeField.current?.focus() });
  const { draft, update, errors, mobile, enterBehavior } = form;
  const balances = useBalanceMap();
  const prefs = useFormPrefs();
  useEffect(() => {
    if (!saved && !draft.account_id && prefs?.default_check_account) update((d) => (d.account_id ? d : { ...d, account_id: prefs.default_check_account }));
  }, [prefs?.default_check_account]); // eslint-disable-line react-hooks/exhaustive-deps
  const accounts = useAccountIndex();
  const wantsNumber = draft.edit_seq === 0 && draft.numberIsAuto && !draft.to_be_printed && !!draft.account_id;
  const next = useNextNumber('LiabilityCheck', draft.account_id, wantsNumber);
  useEffect(() => {
    if (next.data !== undefined && wantsNumber) update((d) => (d.numberIsAuto ? { ...d, number: next.data ?? '' } : d));
  }, [next.data, wantsNumber]); // eslint-disable-line react-hooks/exhaustive-deps
  const dateWarning = useDateWarning(draft.date);
  const onEnterSave = useCallback(() => void form.save('close'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const bank = draft.account_id ? accounts.get(draft.account_id) : undefined;
  const bankBalance = bank ? naturalBalance(bank.account_type, balances.get(bank.id) ?? 0) : null;
  const total = liabilityCheckTotal(draft);
  const itemsTotal = draft.items.reduce((s, r) => s + (r.amount ?? 0), 0);
  const expensesTotal = draft.expenses.reduce((s, r) => s + (r.amount ?? 0), 0);

  const itemColumns = useMemo<GridColumn<LiabilityLineRow>[]>(
    () => [
      {
        key: 'item',
        header: 'Payroll Item',
        mobile: 'full',
        render: (c) => (
          <PayrollItemQuickFill
            variant={c.variant === 'cell' ? 'cell' : 'default'}
            label={c.variant === 'default' ? c.label : undefined}
            size="xs"
            filter={isLiabilityItem}
            filterKey="liability"
            value={c.row.payroll_item_id}
            onChange={(id) => c.update((r) => ({ ...r, payroll_item_id: id }))}
            onCommit={c.onCommit}
            error={c.error}
            inputProps={c.cellProps}
          />
        ),
      },
      {
        key: 'amount',
        header: 'Amount',
        width: 130,
        align: 'right',
        mobile: 'half',
        render: (c) => <MoneyField variant={c.variant === 'cell' ? 'cell' : 'default'} label={c.variant === 'default' ? c.label : undefined} size="xs" value={c.row.amount} onChange={(amount) => c.update((r) => ({ ...r, amount }))} error={c.error} inputProps={c.cellProps} />,
        footer: <span className={classes.total}>{formatMoney(itemsTotal)}</span>,
      },
      {
        key: 'memo',
        header: 'Memo',
        width: '35%',
        mobile: 'full',
        render: (c) => (
          <TextInput size="xs" variant={c.variant === 'cell' ? 'unstyled' : 'default'} label={c.variant === 'default' ? c.label : undefined} classNames={c.variant === 'cell' ? { input: 'lb-cell-text' } : undefined} value={c.row.memo} onChange={(e) => { const memo = e.currentTarget.value; c.update((r) => ({ ...r, memo })); }} {...c.cellProps} />
        ),
      },
    ],
    [itemsTotal],
  );

  const expenseColumns = useMemo<GridColumn<ExpenseLineRow>[]>(
    () => [
      {
        key: 'account',
        header: 'Account',
        mobile: 'full',
        render: (c) => <AccountQuickFill variant={c.variant === 'cell' ? 'cell' : 'default'} label={c.variant === 'default' ? c.label : undefined} size="xs" value={c.row.account_id} onChange={(id) => c.update((r) => ({ ...r, account_id: id }))} onCommit={c.onCommit} error={c.error} inputProps={c.cellProps} />,
      },
      {
        key: 'amount',
        header: 'Amount',
        width: 130,
        align: 'right',
        mobile: 'half',
        render: (c) => <MoneyField variant={c.variant === 'cell' ? 'cell' : 'default'} label={c.variant === 'default' ? c.label : undefined} size="xs" value={c.row.amount} onChange={(amount) => c.update((r) => ({ ...r, amount }))} error={c.error} inputProps={c.cellProps} />,
        footer: <span className={classes.total}>{formatMoney(expensesTotal)}</span>,
      },
      {
        key: 'memo',
        header: 'Memo',
        mobile: 'full',
        render: (c) => (
          <TextInput size="xs" variant={c.variant === 'cell' ? 'unstyled' : 'default'} label={c.variant === 'default' ? c.label : undefined} classNames={c.variant === 'cell' ? { input: 'lb-cell-text' } : undefined} value={c.row.memo} onChange={(e) => { const memo = e.currentTarget.value; c.update((r) => ({ ...r, memo })); }} {...c.cellProps} />
        ),
      },
    ],
    [expensesTotal],
  );

  return (
    <div className={mobile ? classes.mobileForm : classes.form} data-testid="form-liability-check">
      <TxnToolbar form={form} title="Liability Check" />
      {form.banner}
      <Group align="flex-end" gap="md" wrap="wrap">
        <AccountQuickFill label="Bank Account" types={CHECK_ACCOUNT_TYPES} value={draft.account_id} onChange={(account_id) => update({ account_id })} error={errors.header.account} style={{ flex: mobile ? '1 1 100%' : '0 1 320px' }} aria-label="Bank account" />
        <Text size="sm" c="dimmed" pb={6}>
          Ending Balance{' '}
          <Text span fw={600} c="var(--mantine-color-text)">
            {bankBalance === null ? '—' : formatMoney(bankBalance)}
          </Text>
        </Text>
        <FormBadges saved={form.saved} />
        {!mobile && <span style={{ flex: 1 }} />}
        <Checkbox label="Print later" checked={draft.to_be_printed} onChange={(e) => { const to_be_printed = e.currentTarget.checked; update({ to_be_printed }); }} mb={8} />
      </Group>
      <div className={mobile ? undefined : classes.headerGrid}>
        <NameQuickFill label="Pay to the Order of" kinds={['Vendor']} value={draft.entity_id} onChange={(entity_id) => update({ entity_id })} error={errors.header.entity} inputRef={payeeField} autoFocus={!mobile && !saved} aria-label="Payee" />
        <DateField label="Date" value={draft.date} onChange={(date) => date && update({ date })} error={errors.header.date} warning={dateWarning} aria-label="Date" />
        <TextInput label="No." value={draft.to_be_printed ? 'To Print' : draft.number} disabled={draft.to_be_printed} onChange={(e) => { const number = e.currentTarget.value; update((d) => ({ ...d, number, numberIsAuto: false })); }} aria-label="Check number" />
        <div>
          <Text size="xs" c="dimmed" fw={500}>
            Amount
          </Text>
          <Text fw={700} size="xl" className="lb-num" data-testid="liability-check-total">
            {formatMoney(total, { symbol: true })}
          </Text>
        </div>
        <DateField label="Period From" value={draft.period_start} onChange={(period_start) => update({ period_start })} aria-label="Period from" />
        <DateField label="Period Through" value={draft.period_end} onChange={(period_end) => update({ period_end })} error={errors.header.period_end} aria-label="Period through" />
        <TextInput label="Memo" value={draft.memo} onChange={(e) => { const memo = e.currentTarget.value; update({ memo }); }} className={classes.wide} aria-label="Memo" />
      </div>
      {form.formErrors}
      <Tabs defaultValue={saved && saved.lines.every((l) => l.kind === 'Account') ? 'expenses' : 'payroll'} keepMounted>
        <Tabs.List>
          <Tabs.Tab value="payroll" color={gridHasErrors(errors, 'items') ? 'red' : undefined}>
            Payroll Liabilities <Text span fw={600}>{formatMoney(itemsTotal)}</Text>
          </Tabs.Tab>
          <Tabs.Tab value="expenses" color={gridHasErrors(errors, 'expenses') ? 'red' : undefined}>
            Expenses <Text span fw={600}>{formatMoney(expensesTotal)}</Text>
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="payroll" pt="xs">
          <LineGrid label="Payroll liability lines" rows={draft.items} onChange={(rows) => update({ items: rows })} columns={itemColumns} rowKey={(r) => r.key} isBlank={isBlankLiabilityLine} makeBlank={blankLiabilityLine} errors={gridErrors(errors, 'items')} enterBehavior={enterBehavior} onEnterSave={onEnterSave} mobile={mobile} minVisibleRows={4} />
        </Tabs.Panel>
        <Tabs.Panel value="expenses" pt="xs">
          <LineGrid label="Expense lines" rows={draft.expenses} onChange={(rows) => update({ expenses: rows })} columns={expenseColumns} rowKey={(r) => r.key} isBlank={isBlankExpenseLine} makeBlank={blankExpenseLine} errors={gridErrors(errors, 'expenses')} enterBehavior={enterBehavior} onEnterSave={onEnterSave} mobile={mobile} minVisibleRows={3} />
        </Tabs.Panel>
      </Tabs>
      <TxnFormActions form={form} />
      {form.chrome}
    </div>
  );
}
