// Pay Payroll Liabilities: what each liability payroll item owes for a period
// (withheld and company taxes, deductions, contributions accrued by
// paychecks, less what liability checks already paid for that period), by
// payee. Tick what to pay and one liability check is written per payee, its
// lines the items, its period the one shown, as QuickBooks does.

import { Alert, Badge, Button, Card, Checkbox, Group, Modal, SegmentedControl, Stack, Table, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useApi, useCompanyId } from '~/api/context';
import { describeError } from '~/api/errors';
import { useCompanyInfo, useEntityIndex, useIndex, useNextNumber, usePayrollItems, usePayrollLiabilities } from '~/api/hooks';
import { invalidateTxnDerived } from '~/api/keys';
import type { Txn } from '~/api/types';
import { DateField } from '~/inputs/DateField';
import { MoneyField } from '~/inputs/MoneyField';
import { AccountQuickFill, NameQuickFill } from '~/inputs/pickers';
import { useShortcut } from '~/keyboard/KeyboardProvider';
import { addMonths, firstOfMonth, formatDateShort, lastOfMonth, todayIso, type IsoDate } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import { useIsMobile } from '~/lib/useMobile';
import { useOpenWindow, useWindow } from '~/windows/WindowsProvider';
import { paths } from '~/windows/paths';
import { FormActionBar, FormToolbar, ShortcutButton } from './common';
import { buildLiabilityChecks, liabilityRows, liabilityTotals, selectLiability, setLiabilityAmount, setLiabilityPayee, validateLiabilityPayment, type LiabilityPayment, type LiabilityRow } from './liabilityDraft';
import classes from './forms.module.css';

type RangeKey = 'all' | 'last-month' | 'this-month' | 'custom';

function rangeFor(key: RangeKey, today: IsoDate, custom: { from: IsoDate | null; to: IsoDate | null }): { from: IsoDate | null; to: IsoDate | null } {
  switch (key) {
    case 'all':
      return { from: null, to: today };
    case 'last-month': {
      const start = firstOfMonth(addMonths(today, -1));
      return { from: start, to: lastOfMonth(start) };
    }
    case 'this-month':
      return { from: firstOfMonth(today), to: lastOfMonth(today) };
    default:
      return custom;
  }
}

export function PayLiabilities() {
  const api = useApi();
  const co = useCompanyId();
  const qc = useQueryClient();
  const win = useWindow();
  const openWindow = useOpenWindow();
  const mobile = useIsMobile();
  const today = todayIso();
  const { data: info } = useCompanyInfo();
  const entities = useEntityIndex();
  const items = useIndex(usePayrollItems().data);
  const [rangeKey, setRangeKey] = useState<RangeKey>('all');
  const [custom, setCustom] = useState<{ from: IsoDate | null; to: IsoDate | null }>({ from: firstOfMonth(today), to: today });
  const range = rangeFor(rangeKey, today, custom);
  const owed = usePayrollLiabilities(range);
  const [rows, setRows] = useState<LiabilityRow[]>([]);
  const [pay, setPay] = useState<LiabilityPayment>(() => ({ account_id: info?.preferences.default_check_account ?? null, date: today, period_start: range.from, period_end: range.to, method: 'assign', first_number: '', memo: '' }));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Txn[] | null>(null);

  useEffect(() => {
    if (owed.data) setRows((prev) => liabilityRows(owed.data!, prev));
  }, [owed.data]);
  useEffect(() => setPay((p) => ({ ...p, period_start: range.from, period_end: range.to })), [range.from, range.to]);
  useEffect(() => {
    if (!pay.account_id && info?.preferences.default_check_account) setPay((p) => ({ ...p, account_id: info.preferences.default_check_account }));
  }, [info]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => win.setTitle('Pay Liabilities'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const next = useNextNumber('LiabilityCheck', pay.account_id, pay.method === 'assign' && !!pay.account_id);
  useEffect(() => {
    if (next.data && !pay.first_number) setPay((p) => ({ ...p, first_number: next.data ?? '' }));
  }, [next.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = liabilityTotals(rows);
  useEffect(() => win.setDirty(totals.selected > 0 && !done), [totals.selected, done]); // eslint-disable-line react-hooks/exhaustive-deps
  const sorted = useMemo(() => [...rows].sort((a, b) => (entities.get(a.payee_id ?? '')?.full_name ?? '~').localeCompare(entities.get(b.payee_id ?? '')?.full_name ?? '~')), [rows, entities]);

  const write = async () => {
    const problem = validateLiabilityPayment(rows, pay);
    if (problem) {
      setError(problem);
      return;
    }
    const txns = buildLiabilityChecks(rows, pay);
    setBusy(true);
    setError(null);
    const saved: Txn[] = [];
    try {
      for (const t of txns) saved.push((await api.createTxn(co, t)).txn);
      invalidateTxnDerived(qc, co);
      setDone(saved);
    } catch (e) {
      invalidateTxnDerived(qc, co);
      setError(`${saved.length ? `${saved.length} check(s) were written before this: ` : ''}${describeError(e)}`);
    } finally {
      setBusy(false);
    }
  };
  useShortcut('form.saveClose', () => void write(), { enabled: win.isActiveNow });

  const itemName = (r: LiabilityRow) => items.get(r.balance.payroll_item_id)?.name ?? '(deleted item)';
  const payeeCell = (r: LiabilityRow) =>
    r.balance.agency_id ? (
      <Text size="sm">{entities.get(r.balance.agency_id)?.full_name ?? ''}</Text>
    ) : (
      <NameQuickFill size="xs" variant={mobile ? 'default' : 'cell'} kinds={['Vendor']} placeholder="Choose a payee" value={r.payee_id} onChange={(id) => setRows((rs) => setLiabilityPayee(rs, r.balance.payroll_item_id, id))} aria-label={`Payee for ${itemName(r)}`} />
    );

  const row = (r: LiabilityRow) => {
    const id = r.balance.payroll_item_id;
    const toggle = (selected: boolean) => setRows((rs) => selectLiability(rs, id, selected));
    if (mobile) {
      return (
        <Card key={id} withBorder padding="sm" className={classes.tapCard} data-selected={r.selected || undefined}>
          <Group justify="space-between" wrap="nowrap">
            <Checkbox label={itemName(r)} checked={r.selected} onChange={(e) => toggle(e.currentTarget.checked)} />
            <Text size="sm" className={classes.total}>
              {formatMoney(r.balance.balance)}
            </Text>
          </Group>
          <Stack gap={4} mt={4}>
            {payeeCell(r)}
            {r.selected && <MoneyField label="Amount to pay" size="xs" value={r.amount} onChange={(v) => setRows((rs) => setLiabilityAmount(rs, id, v ?? 0))} />}
          </Stack>
        </Card>
      );
    }
    return (
      <Table.Tr key={id} data-selected={r.selected || undefined} className={classes.selectable}>
        <Table.Td>
          <Checkbox aria-label={`Pay ${itemName(r)}`} checked={r.selected} onChange={(e) => toggle(e.currentTarget.checked)} />
        </Table.Td>
        <Table.Td>{itemName(r)}</Table.Td>
        <Table.Td>{payeeCell(r)}</Table.Td>
        <Table.Td ta="right" className="lb-num">{formatMoney(r.balance.accrued)}</Table.Td>
        <Table.Td ta="right" className="lb-num">{formatMoney(r.balance.paid)}</Table.Td>
        <Table.Td ta="right" className="lb-num">{formatMoney(r.balance.balance)}</Table.Td>
        <Table.Td>
          <MoneyField variant="cell" size="xs" blankZero value={r.selected ? r.amount : null} onChange={(v) => setRows((rs) => setLiabilityAmount(rs, id, v ?? 0))} aria-label={`Amount to pay for ${itemName(r)}`} />
        </Table.Td>
      </Table.Tr>
    );
  };

  return (
    <div className={mobile ? classes.mobileForm : classes.form} data-testid="form-pay-liabilities">
      {!mobile && <FormToolbar title="Pay Liabilities" />}
      <Group gap="md" align="flex-end" wrap="wrap">
        <SegmentedControl
          size="xs"
          aria-label="Show liabilities for"
          data={[
            { value: 'all', label: 'All unpaid' },
            { value: 'last-month', label: 'Last month' },
            { value: 'this-month', label: 'This month' },
            { value: 'custom', label: 'Dates' },
          ]}
          value={rangeKey}
          onChange={(v) => setRangeKey(v as RangeKey)}
        />
        {rangeKey === 'custom' && (
          <>
            <DateField size="xs" label="From" value={custom.from} onChange={(from) => setCustom((c) => ({ ...c, from }))} aria-label="From" />
            <DateField size="xs" label="Through" value={custom.to} onChange={(to) => setCustom((c) => ({ ...c, to }))} aria-label="Through" />
          </>
        )}
        <Text size="sm" c="dimmed">
          {range.from ? `${formatDateShort(range.from)} – ` : 'Through '}
          {range.to ? formatDateShort(range.to) : ''}
        </Text>
      </Group>
      {owed.error && <Alert color="red">{describeError(owed.error)}</Alert>}
      {mobile ? (
        <Stack gap="xs">{sorted.map(row)}</Stack>
      ) : (
        <Table fz="sm" withTableBorder aria-label="Payroll liabilities">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={36} />
              <Table.Th>Payroll Item</Table.Th>
              <Table.Th>Payee</Table.Th>
              <Table.Th ta="right">Accrued</Table.Th>
              <Table.Th ta="right">Paid</Table.Th>
              <Table.Th ta="right">Balance</Table.Th>
              <Table.Th w={130}>Amt. To Pay</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>{sorted.map(row)}</Table.Tbody>
          <Table.Tfoot>
            <Table.Tr>
              <Table.Th colSpan={5}>
                {totals.selected} selected{totals.payees ? ` · ${totals.payees} check${totals.payees === 1 ? '' : 's'}` : ''}
              </Table.Th>
              <Table.Th ta="right" className="lb-num">{formatMoney(totals.balance)}</Table.Th>
              <Table.Th ta="right" className="lb-num" data-testid="liabilities-to-pay">{formatMoney(totals.toPay)}</Table.Th>
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      )}
      {!rows.length && !owed.isLoading && (
        <Text c="dimmed" size="sm">
          Nothing is owed for these dates. Paychecks accrue liabilities; record them with Pay Employees.
        </Text>
      )}
      <Card withBorder padding="sm">
        <Text fw={600} size="sm" mb="xs">
          Payment
        </Text>
        <Group align="flex-end" gap="md" wrap="wrap">
          <AccountQuickFill label="Bank Account" types={['Bank', 'OtherCurrentAsset', 'CreditCard']} value={pay.account_id} onChange={(account_id) => setPay((p) => ({ ...p, account_id, first_number: '' }))} allowAddNew={false} aria-label="Bank account" style={{ flex: '0 1 260px' }} />
          <DateField label="Check Date" value={pay.date} onChange={(date) => date && setPay((p) => ({ ...p, date }))} aria-label="Check date" />
          <SegmentedControl
            size="xs"
            data={[
              { value: 'assign', label: 'Assign check number' },
              { value: 'print', label: 'To be printed' },
            ]}
            value={pay.method}
            onChange={(v) => setPay((p) => ({ ...p, method: v as 'assign' | 'print' }))}
          />
          {pay.method === 'assign' && <TextInput label="First check no." size="xs" value={pay.first_number} onChange={(e) => { const first_number = e.currentTarget.value; setPay((p) => ({ ...p, first_number })); }} w={110} aria-label="First check number" />}
          <TextInput label="Memo" size="xs" value={pay.memo} onChange={(e) => { const memo = e.currentTarget.value; setPay((p) => ({ ...p, memo })); }} aria-label="Memo" />
        </Group>
      </Card>
      {error && (
        <Alert color="red" role="alert">
          {error}
        </Alert>
      )}
      <FormActionBar mobile={mobile}>
        <Button variant="default" onClick={() => win.close()}>
          Cancel
        </Button>
        <ShortcutButton command="form.saveClose" loading={busy} onClick={() => void write()} disabled={!totals.selected}>
          Create Liability Checks
        </ShortcutButton>
      </FormActionBar>
      <Modal opened={!!done} onClose={() => setDone(null)} title="Liability checks written" centered>
        <Stack gap="sm">
          <Text size="sm">
            {done?.length ?? 0} check{done?.length === 1 ? '' : 's'} dated {formatDateShort(pay.date)}.
          </Text>
          <Table fz="sm">
            <Table.Tbody>
              {(done ?? []).map((t) => (
                <Table.Tr key={t.id} className={classes.selectable} onClick={() => openWindow(paths.txn(t.id))}>
                  <Table.Td>{t.entity_id ? entities.get(t.entity_id)?.full_name : ''}</Table.Td>
                  <Table.Td>{t.number ?? (t.is_to_be_printed ? <Badge size="xs" variant="light">To Print</Badge> : '')}</Table.Td>
                  <Table.Td ta="right">{formatMoney(t.amount)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDone(null)}>
              Pay More
            </Button>
            <Button
              onClick={() => {
                notifications.show({ message: `${done?.length ?? 0} liability check(s) saved.`, color: 'teal' });
                win.close({ force: true });
              }}
            >
              Done
            </Button>
          </Group>
        </Stack>
      </Modal>
    </div>
  );
}
