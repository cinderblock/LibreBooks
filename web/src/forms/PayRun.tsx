// Pay Employees: a whole pay run on one screen. Every active employee is a
// row, ticked and filled in from their last paycheck; the run's check date,
// pay period and bank account apply to all. Hourly employees' hours are typed
// in the row; anything else is reviewed by opening the row (the paycheck's
// own grids). Create Paychecks saves the run in one write, all or none, as
// QuickBooks' Review and Create Paychecks does.

import { Alert, Button, Card, Checkbox, Collapse, Group, Loader, Modal, SegmentedControl, Stack, Table, Text, TextInput, UnstyledButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { describeError } from '~/api/errors';
import { useCompanyInfo, useEntities, useIndex, useLastPaychecks, useNextNumber, usePayrollItems, useSavePayRun } from '~/api/hooks';
import type { PayrollItem, SaveOutcome } from '~/api/types';
import { useCompanyId } from '~/api/context';
import { DateField } from '~/inputs/DateField';
import { AccountQuickFill } from '~/inputs/pickers';
import { useShortcut } from '~/keyboard/KeyboardProvider';
import { formatDateShort, todayIso } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import { useIsMobile } from '~/lib/useMobile';
import { useOpenWindow, useWindow } from '~/windows/WindowsProvider';
import { paths } from '~/windows/paths';
import { FormActionBar, FormToolbar, ShortcutButton } from './common';
import { gridErrors } from './model';
import { PaycheckLines } from './PaycheckLines';
import type { ItemIndex, PaySection } from './paycheckDraft';
import { buildPaychecks, buildRun, defaultPeriod, rowTotals, runHours, runTotals, setRunHours, type RunHeader, type RunRow } from './payRunDraft';
import classes from './forms.module.css';

const LAST_ACCOUNT_KEY = (co: string) => `librebooks.${co}.payRun.account`;

export function PayRun() {
  const items = usePayrollItems();
  const employees = useEntities();
  const last = useLastPaychecks();
  const index = useIndex(items.data);
  if (items.isLoading || employees.isLoading || last.isLoading) return <Loader m="xl" />;
  return <PayRunInner items={index} itemList={items.data ?? []} />;
}

function PayRunInner({ items, itemList }: { items: ItemIndex; itemList: PayrollItem[] }) {
  const win = useWindow();
  const openWindow = useOpenWindow();
  const mobile = useIsMobile();
  const { data: info } = useCompanyInfo();
  const { data: entities = [] } = useEntities();
  const last = useLastPaychecks();
  const save = useSavePayRun();
  const today = todayIso();
  const co = useCompanyId();
  const lastAccount = (() => {
    try {
      return localStorage.getItem(LAST_ACCOUNT_KEY(co)) ?? null;
    } catch {
      return null;
    }
  })();
  const initialPeriod = useMemo(() => defaultPeriod([...last.byEmployee.values()], today), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [header, setHeader] = useState<RunHeader>(() => ({
    account_id: [...last.byEmployee.values()][0]?.account_id ?? lastAccount ?? info?.preferences.default_check_account ?? null,
    date: today,
    period_start: initialPeriod.start,
    period_end: initialPeriod.end,
    method: 'assign',
    first_number: '',
  }));
  const [rows, setRows] = useState<RunRow[]>(() => buildRun(entities, last.byEmployee, items, header));
  const [open, setOpen] = useState<string | null>(null);
  const [problems, setProblems] = useState<ReturnType<typeof buildPaychecks>['problems'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<SaveOutcome[] | null>(null);
  const next = useNextNumber('Paycheck', header.account_id, header.method === 'assign' && !!header.account_id);
  useEffect(() => {
    if (next.data && !header.first_number) setHeader((h) => ({ ...h, first_number: next.data ?? '' }));
  }, [next.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => win.setTitle('Pay Employees'), []); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = runTotals(rows, items);
  // Changed once the person changes something (opening it filled the run in; closing then loses nothing typed).
  const [touched, setTouched] = useState(false);
  useEffect(() => win.setDirty(touched && totals.count > 0 && !done), [touched, totals.count, done]); // eslint-disable-line react-hooks/exhaustive-deps

  const patchRow = (id: string, f: (r: RunRow) => RunRow) => {
    setTouched(true);
    setRows((rs) => rs.map((r) => (r.employee.id === id ? f(r) : r)));
  };

  const create = async () => {
    const { txns, problems: p } = buildPaychecks(rows, header, items);
    if (p.header.length || p.rows.size) {
      setProblems(p);
      if (p.rows.size) setOpen([...p.rows.keys()][0]!);
      return;
    }
    setProblems(null);
    setError(null);
    try {
      const out = await save.mutateAsync(txns);
      try {
        if (header.account_id) localStorage.setItem(LAST_ACCOUNT_KEY(co), header.account_id);
      } catch {
        // A private window: the account isn't remembered.
      }
      setDone(out);
    } catch (e) {
      setError(describeError(e));
    }
  };

  useShortcut('form.saveClose', () => void create(), { enabled: win.isActiveNow });

  const hoursCell = (r: RunRow) => {
    const h = runHours(r, items);
    if (h === null) return <Text size="xs" c="dimmed">—</Text>;
    return <TextInput size="xs" variant={mobile ? 'default' : 'unstyled'} classNames={{ input: 'lb-num' }} value={h} inputMode="decimal" label={mobile ? 'Hours' : undefined} aria-label={`Hours for ${r.employee.full_name}`} onChange={(e) => { const v = e.currentTarget.value; patchRow(r.employee.id, (x) => setRunHours(x, v, items)); }} onFocus={(e) => e.currentTarget.select()} w={mobile ? 120 : 80} />;
  };

  const review = (r: RunRow) => {
    const e = problems?.rows.get(r.employee.id);
    const errs: Partial<Record<PaySection, Record<number, Record<string, string>>>> = {};
    if (e) for (const s of ['earnings', 'other', 'employeeTaxes', 'companyTaxes'] as const) errs[s] = gridErrors(e, s);
    return (
      <Stack gap="xs" p={mobile ? 0 : 'sm'} data-testid={`pay-run-review-${r.employee.full_name}`}>
        {e?.form.map((m) => (
          <Alert key={m} color="red" py={6}>
            {m}
          </Alert>
        ))}
        {r.last ? (
          <Text size="xs" c="dimmed">
            Filled in from the paycheck dated {formatDateShort(r.last.date)}{r.last.number ? ` (No. ${r.last.number})` : ''}.
          </Text>
        ) : (
          <Text size="xs" c="dimmed">
            {r.employee.full_name} hasn't been paid before: enter this paycheck's items.
          </Text>
        )}
        <PaycheckLines draft={r.draft} items={items} onChange={(next) => patchRow(r.employee.id, (x) => ({ ...x, draft: { ...x.draft, ...next }, selected: true }))} errors={errs} mobile={mobile} labelPrefix={r.employee.full_name} />
      </Stack>
    );
  };

  const row = (r: RunRow) => {
    const t = rowTotals(r, items);
    const id = r.employee.id;
    const expanded = open === id;
    const hasProblem = problems?.rows.has(id);
    const toggle = () => setOpen(expanded ? null : id);
    if (mobile) {
      return (
        <Card key={id} withBorder padding="sm" data-selected={r.selected || undefined} className={classes.tapCard} data-testid={`pay-run-row-${r.employee.full_name}`}>
          <Group justify="space-between" wrap="nowrap">
            <Checkbox label={r.employee.full_name} checked={r.selected} onChange={(e) => { const selected = e.currentTarget.checked; patchRow(id, (x) => ({ ...x, selected })); }} />
            <Text size="sm" className={classes.total}>
              {formatMoney(t.net)}
            </Text>
          </Group>
          <Text size="xs" c={hasProblem ? 'var(--lb-negative)' : 'dimmed'}>
            Gross {formatMoney(t.gross)} · taxes {formatMoney(t.employeeTaxes)} · deductions {formatMoney(t.deductions)}
          </Text>
          <Group gap="xs" mt={4} align="flex-end">
            {runHours(r, items) !== null && hoursCell(r)}
            <Button size="xs" variant="subtle" onClick={toggle} rightSection={expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}>
              {expanded ? 'Close' : 'Review'}
            </Button>
          </Group>
          <Collapse expanded={expanded}>{expanded && review(r)}</Collapse>
        </Card>
      );
    }
    return (
      <Fragment key={id}>
        <Table.Tr data-testid={`pay-run-row-${r.employee.full_name}`} data-selected={expanded || undefined} className={classes.selectable}>
          <Table.Td>
            <Checkbox aria-label={`Pay ${r.employee.full_name}`} checked={r.selected} onChange={(e) => { const selected = e.currentTarget.checked; patchRow(id, (x) => ({ ...x, selected })); }} />
          </Table.Td>
          <Table.Td>
            <UnstyledButton onClick={toggle} aria-expanded={expanded} aria-label={`Review ${r.employee.full_name}'s paycheck`}>
              <Group gap={4} wrap="nowrap">
                {expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                <Text size="sm" c={hasProblem ? 'var(--lb-negative)' : undefined} fw={hasProblem ? 600 : undefined}>
                  {r.employee.full_name}
                </Text>
              </Group>
            </UnstyledButton>
          </Table.Td>
          <Table.Td>{r.last ? formatDateShort(r.last.date) : <Text size="xs" c="dimmed">never</Text>}</Table.Td>
          <Table.Td>{hoursCell(r)}</Table.Td>
          <Table.Td ta="right" className="lb-num">{formatMoney(t.gross)}</Table.Td>
          <Table.Td ta="right" className="lb-num">{formatMoney(t.employeeTaxes)}</Table.Td>
          <Table.Td ta="right" className="lb-num">{formatMoney(t.deductions)}</Table.Td>
          <Table.Td ta="right" className="lb-num" fw={600}>{formatMoney(t.net)}</Table.Td>
          <Table.Td ta="right" className="lb-num">{formatMoney(t.companyTaxes + t.contributions)}</Table.Td>
        </Table.Tr>
        {expanded && (
          <Table.Tr>
            <Table.Td colSpan={9} p={0}>
              {review(r)}
            </Table.Td>
          </Table.Tr>
        )}
      </Fragment>
    );
  };

  const noItems = itemList.length === 0;
  return (
    <div className={mobile ? classes.mobileForm : classes.form} data-testid="form-pay-employees">
      {!mobile && <FormToolbar title="Pay Employees" />}
      <div className={mobile ? undefined : classes.headerGrid}>
        <AccountQuickFill label="Bank Account" types={['Bank', 'OtherCurrentAsset', 'CreditCard']} value={header.account_id} onChange={(account_id) => setHeader((h) => ({ ...h, account_id, first_number: '' }))} allowAddNew={false} aria-label="Bank account" />
        <DateField label="Check Date" value={header.date} onChange={(date) => date && setHeader((h) => ({ ...h, date }))} aria-label="Check date" />
        <DateField label="Pay Period Begins" value={header.period_start} onChange={(period_start) => setHeader((h) => ({ ...h, period_start }))} aria-label="Pay period begins" />
        <DateField label="Pay Period Ends" value={header.period_end} onChange={(period_end) => setHeader((h) => ({ ...h, period_end }))} aria-label="Pay period ends" />
        <Stack gap={4}>
          <Text size="sm" fw={500} id="run-method">
            Checks
          </Text>
          <SegmentedControl
            size="xs"
            aria-labelledby="run-method"
            data={[
              { value: 'assign', label: 'Assign numbers' },
              { value: 'print', label: 'To be printed' },
            ]}
            value={header.method}
            onChange={(v) => setHeader((h) => ({ ...h, method: v as 'assign' | 'print' }))}
          />
        </Stack>
        {header.method === 'assign' && <TextInput label="First check no." value={header.first_number} onChange={(e) => { const first_number = e.currentTarget.value; setHeader((h) => ({ ...h, first_number })); }} aria-label="First check number" />}
      </div>
      {noItems && (
        <Alert color="yellow" title="No payroll items yet">
          Paychecks are made of payroll items (salary, hourly wages, taxes, deductions). Add them first in{' '}
          <Button variant="subtle" size="compact-sm" onClick={() => openWindow(paths.list('payroll-items'))}>
            the Payroll Item List
          </Button>
          .
        </Alert>
      )}
      {problems?.header.map((m) => (
        <Alert key={m} color="red" role="alert" py={6}>
          {m}
        </Alert>
      ))}
      {problems && problems.rows.size > 0 && (
        <Alert color="red" role="alert" py={6}>
          {problems.rows.size === 1 ? 'One paycheck needs' : `${problems.rows.size} paychecks need`} attention: {[...problems.rows.keys()].map((id) => rows.find((r) => r.employee.id === id)?.employee.full_name).join(', ')}.
        </Alert>
      )}
      {error && (
        <Alert color="red" role="alert">
          {error}
        </Alert>
      )}
      <Group gap="xs">
        <Button size="xs" variant="default" onClick={() => setRows((rs) => rs.map((r) => ({ ...r, selected: true })))} disabled={!rows.length}>
          Select All
        </Button>
        <Button size="xs" variant="default" onClick={() => setRows((rs) => rs.map((r) => ({ ...r, selected: false })))} disabled={!totals.count}>
          Clear
        </Button>
        <Text size="sm" c="dimmed">
          {rows.length} active employee{rows.length === 1 ? '' : 's'}
        </Text>
      </Group>
      {rows.length === 0 ? (
        <Text c="dimmed" size="sm">
          No active employees. Add them in the Employee Center.
        </Text>
      ) : mobile ? (
        <Stack gap="xs">{rows.map(row)}</Stack>
      ) : (
        <Table fz="sm" withTableBorder aria-label="Employees to pay">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={36} />
              <Table.Th>Employee</Table.Th>
              <Table.Th>Last Paid</Table.Th>
              <Table.Th w={90}>Hours</Table.Th>
              <Table.Th ta="right">Gross Pay</Table.Th>
              <Table.Th ta="right">Taxes</Table.Th>
              <Table.Th ta="right">Deductions</Table.Th>
              <Table.Th ta="right">Net Pay</Table.Th>
              <Table.Th ta="right">Employer Taxes &amp; Contributions</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>{rows.map(row)}</Table.Tbody>
          <Table.Tfoot>
            <Table.Tr>
              <Table.Th colSpan={4}>{totals.count} selected</Table.Th>
              <Table.Th ta="right" className="lb-num">{formatMoney(totals.gross)}</Table.Th>
              <Table.Th ta="right" className="lb-num">{formatMoney(totals.taxes)}</Table.Th>
              <Table.Th ta="right" className="lb-num">{formatMoney(totals.deductions)}</Table.Th>
              <Table.Th ta="right" className="lb-num" data-testid="pay-run-net">{formatMoney(totals.net)}</Table.Th>
              <Table.Th ta="right" className="lb-num">{formatMoney(totals.companyCost)}</Table.Th>
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      )}
      {mobile && (
        <Text size="sm" fw={600} data-testid="pay-run-net">
          {totals.count} selected · net {formatMoney(totals.net)}
        </Text>
      )}
      <FormActionBar mobile={mobile}>
        <Button variant="default" onClick={() => win.close()}>
          Cancel
        </Button>
        <ShortcutButton command="form.saveClose" loading={save.isPending} onClick={() => void create()} disabled={!totals.count}>
          Create Paychecks
        </ShortcutButton>
      </FormActionBar>
      <Modal opened={!!done} onClose={() => setDone(null)} title="Paychecks created" centered>
        <Stack gap="sm">
          <Text size="sm">
            {done?.length ?? 0} paycheck{done?.length === 1 ? '' : 's'} dated {formatDateShort(header.date)}, {formatMoney((done ?? []).reduce((s, o) => s + o.total, 0))} net.
          </Text>
          <Table fz="sm">
            <Table.Tbody>
              {(done ?? []).map((o) => (
                <Table.Tr key={o.txn.id} className={classes.selectable} onClick={() => openWindow(paths.txn(o.txn.id))}>
                  <Table.Td>{rows.find((r) => r.employee.id === o.txn.entity_id)?.employee.full_name ?? ''}</Table.Td>
                  <Table.Td>{o.txn.number ?? (o.txn.is_to_be_printed ? 'To Print' : '')}</Table.Td>
                  <Table.Td ta="right">{formatMoney(o.total)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => openWindow(paths.form('pay-liabilities'))}>
              Pay Liabilities…
            </Button>
            <Button
              onClick={() => {
                notifications.show({ message: `${done?.length ?? 0} paycheck(s) saved.`, color: 'teal' });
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

