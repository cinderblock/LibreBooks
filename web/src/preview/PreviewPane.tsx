// The preview pane (View → Preview Pane, One Window view): a summary of the row
// selected in the active window, beside it. Shown only while the active window
// offers previews (registers through `usePreview`); a transaction, an account,
// a name or an item, each with the buttons that open it.

import { Badge, Button, CloseButton, Group, Stack, Table, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { useAccountIndex, useBalanceMap, useEntityIndex, useItemIndex, useNameBalanceMap, useRegister, useTxn, useTxns } from '~/api/hooks';
import type { Address } from '~/api/types';
import { ACCOUNT_TYPE_LABEL, hasRegister, isBalanceSheet, naturalBalance } from '~/lib/accountTypes';
import { formatDate } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import { ITEM_TYPE_LABEL, TXN_LABEL } from '~/lib/txnTypes';
import { paths } from '~/windows/paths';
import { ENTITY_KIND_LABEL } from '~/windows/titles';
import { useOpenWindow, useWindowsSelector } from '~/windows/WindowsProvider';
import { usePreviewSubject, type PreviewSubject } from './previewStore';
import classes from './preview.module.css';

/** How many recent register lines or transactions a preview lists. */
const RECENT = 8;

export function PreviewPane({ onHide }: { onHide(): void }) {
  const active = useWindowsSelector((s) => s.active, Object.is);
  const subject = usePreviewSubject(active);
  if (subject === undefined) return null;
  return (
    <aside className={classes.pane} aria-label="Preview">
      <div className={classes.head}>
        <Text size="xs" fw={650} c="dimmed" tt="uppercase">
          Preview
        </Text>
        <CloseButton size="sm" aria-label="Hide the preview pane" onClick={onHide} />
      </div>
      <div className={classes.body} data-testid="preview-pane">
        {subject ? <Subject subject={subject} /> : <Text size="sm" c="dimmed">Select a row to see it here.</Text>}
      </div>
    </aside>
  );
}

function Subject({ subject }: { subject: PreviewSubject }) {
  switch (subject.kind) {
    case 'txn':
      return <TxnPreview id={subject.id} />;
    case 'account':
      return <AccountPreview id={subject.id} />;
    case 'name':
      return <NamePreview id={subject.id} />;
    case 'item':
      return <ItemPreview id={subject.id} />;
  }
}

function Title({ kicker, title, badge }: { kicker: string; title: string; badge?: ReactNode }) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {kicker}
      </Text>
      <Group gap={6} wrap="nowrap" align="baseline">
        <Text fw={650} size="lg" lh={1.25} className={classes.title}>
          {title}
        </Text>
        {badge}
      </Group>
    </div>
  );
}

/** Label/value pairs, the empty ones left out. */
function Facts({ rows }: { rows: Array<[string, ReactNode]> }) {
  const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (!shown.length) return null;
  return (
    <dl className={classes.facts}>
      {shown.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function addressText(a: Address | undefined): string | null {
  if (!a) return null;
  const cityLine = [a.city, [a.state, a.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const lines = [...(a.lines ?? []), cityLine, a.country ?? ''].filter((l) => l && l.trim());
  return lines.length ? lines.join('\n') : null;
}

function Loading() {
  return (
    <Text size="sm" c="dimmed">
      Loading…
    </Text>
  );
}

function TxnPreview({ id }: { id: string }) {
  const open = useOpenWindow();
  const { data, isLoading, error } = useTxn(id);
  const txn = data?.txn;
  const accounts = useAccountIndex();
  const names = useEntityIndex();
  const items = useItemIndex();
  if (isLoading) return <Loading />;
  if (error || !txn) return <Text size="sm" c="dimmed">This transaction couldn't be loaded.</Text>;
  const lines = txn.lines.filter((l) => l.amount !== 0 || l.item_id || l.account_id);
  return (
    <Stack gap="md">
      <Title kicker={TXN_LABEL[txn.txn_type]} title={txn.number ? `No. ${txn.number}` : formatDate(txn.date)} badge={txn.is_void ? <Badge color="gray" size="sm">Void</Badge> : null} />
      <Facts
        rows={[
          ['Date', formatDate(txn.date)],
          ['Name', txn.entity_id ? (names.get(txn.entity_id)?.full_name ?? null) : null],
          ['Account', txn.account_id ? (accounts.get(txn.account_id)?.full_name ?? null) : null],
          ['Amount', <span className={classes.num}>{formatMoney(txn.amount)}</span>],
          ['Due', txn.due_date ? formatDate(txn.due_date) : null],
          ['Memo', txn.memo],
        ]}
      />
      {lines.length > 0 && (
        <Table fz="xs" verticalSpacing={4} horizontalSpacing={6} className={classes.table}>
          <Table.Tbody>
            {lines.slice(0, 12).map((l) => (
              <Table.Tr key={l.id}>
                <Table.Td>
                  <Text size="xs" lineClamp={2}>
                    {(l.item_id ? items.get(l.item_id)?.full_name : l.account_id ? accounts.get(l.account_id)?.full_name : null) ?? l.description ?? ''}
                  </Text>
                </Table.Td>
                <Table.Td className={classes.num}>{formatMoney(l.amount)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {lines.length > 12 && (
        <Text size="xs" c="dimmed">
          and {lines.length - 12} more lines
        </Text>
      )}
      <Group gap="xs">
        <Button size="xs" onClick={() => open(paths.txn(txn.id))}>
          Open
        </Button>
      </Group>
    </Stack>
  );
}

function AccountPreview({ id }: { id: string }) {
  const open = useOpenWindow();
  const account = useAccountIndex().get(id);
  const balances = useBalanceMap();
  const register = hasRegister(account?.account_type ?? 'Expense');
  const { data: reg } = useRegister(account && register ? id : null);
  if (!account) return <Loading />;
  const recent = (reg?.lines ?? []).slice(-RECENT).reverse();
  return (
    <Stack gap="md">
      <Title kicker={ACCOUNT_TYPE_LABEL[account.account_type]} title={account.full_name} badge={!account.is_active ? <Badge color="gray" size="sm">Inactive</Badge> : null} />
      <Facts
        rows={[
          ['Number', account.number],
          ['Balance', isBalanceSheet(account.account_type) ? <span className={classes.num}>{formatMoney(naturalBalance(account.account_type, balances.get(id) ?? 0))}</span> : null],
          ['Bank account no.', account.bank_account_number],
          ['Description', account.description],
        ]}
      />
      {recent.length > 0 && (
        <div>
          <Text size="xs" fw={600} c="dimmed" mb={4}>
            Recent
          </Text>
          <Table fz="xs" verticalSpacing={4} horizontalSpacing={6} className={classes.table}>
            <Table.Tbody>
              {recent.map((l) => (
                <Table.Tr key={l.txn_id} className={classes.row} onClick={() => open(paths.txn(l.txn_id))}>
                  <Table.Td className={classes.date}>{formatDate(l.date)}</Table.Td>
                  <Table.Td>
                    <Text size="xs" truncate>
                      {l.payee ?? TXN_LABEL[l.txn_type]}
                    </Text>
                  </Table.Td>
                  <Table.Td className={classes.num}>{formatMoney(l.amount)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </div>
      )}
      <Group gap="xs">
        {register && (
          <Button size="xs" onClick={() => open(paths.register(id))}>
            Register
          </Button>
        )}
        <Button size="xs" variant="default" onClick={() => open(paths.report('AccountQuickReport', { acct: id, dates: 'ThisFiscalYearToDate' }))}>
          QuickReport
        </Button>
        <Button size="xs" variant="default" onClick={() => open(paths.record('accounts', id))}>
          Edit
        </Button>
      </Group>
    </Stack>
  );
}

function NamePreview({ id }: { id: string }) {
  const open = useOpenWindow();
  const name = useEntityIndex().get(id);
  const balance = useNameBalanceMap().get(id);
  const { data: txns } = useTxns({ entity_id: id, include_jobs: true, descending: true, limit: RECENT }, !!name);
  if (!name) return <Loading />;
  const owed = balance ? (name.kind === 'Vendor' ? balance.payable_total : balance.receivable_total) : 0;
  return (
    <Stack gap="md">
      <Title kicker={ENTITY_KIND_LABEL[name.kind]} title={name.full_name} badge={!name.is_active ? <Badge color="gray" size="sm">Inactive</Badge> : null} />
      <Facts
        rows={[
          ['Balance', owed ? <span className={classes.num}>{formatMoney(owed)}</span> : null],
          ['Company', name.company_name],
          ['Contact', name.contact],
          ['Phone', name.phone],
          ['Email', name.email],
          ['Address', addressText(name.bill_address)],
          ['Notes', name.notes],
        ]}
      />
      {txns && txns.length > 0 && (
        <div>
          <Text size="xs" fw={600} c="dimmed" mb={4}>
            Recent
          </Text>
          <Table fz="xs" verticalSpacing={4} horizontalSpacing={6} className={classes.table}>
            <Table.Tbody>
              {txns.map((t) => (
                <Table.Tr key={t.id} className={classes.row} onClick={() => open(paths.txn(t.id))}>
                  <Table.Td className={classes.date}>{formatDate(t.date)}</Table.Td>
                  <Table.Td>
                    <Text size="xs" truncate>
                      {TXN_LABEL[t.txn_type]}
                      {t.number ? ` ${t.number}` : ''}
                    </Text>
                  </Table.Td>
                  <Table.Td className={classes.num}>{formatMoney(t.amount)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </div>
      )}
      <Group gap="xs">
        <Button size="xs" onClick={() => open(paths.record('entities', id))}>
          Edit
        </Button>
      </Group>
    </Stack>
  );
}

function ItemPreview({ id }: { id: string }) {
  const open = useOpenWindow();
  const item = useItemIndex().get(id);
  const accounts = useAccountIndex();
  if (!item) return <Loading />;
  const acct = (a: string | null) => (a ? (accounts.get(a)?.full_name ?? null) : null);
  const inventory = item.item_type === 'Inventory' || item.item_type === 'InventoryAssembly';
  return (
    <Stack gap="md">
      <Title kicker={ITEM_TYPE_LABEL[item.item_type]} title={item.full_name} badge={!item.is_active ? <Badge color="gray" size="sm">Inactive</Badge> : null} />
      <Facts
        rows={[
          ['Description', item.sales_description],
          ['Price', item.sales_price ? (item.is_percent ? `${item.sales_price}%` : item.sales_price) : null],
          ['Cost', item.purchase_cost],
          ['On hand', inventory ? item.quantity_on_hand : null],
          ['Income account', acct(item.income_account_id)],
          ['Expense account', acct(item.expense_account_id)],
          ['SKU', item.sku],
        ]}
      />
      <Group gap="xs">
        <Button size="xs" onClick={() => open(paths.record('items', id))}>
          Edit
        </Button>
      </Group>
    </Stack>
  );
}
