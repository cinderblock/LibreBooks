// Import Pay Runs: a payroll provider's CSV (Gusto's payroll journal, ADP's
// payroll register…) into paychecks. Three steps on one page: choose the
// file; map its columns (guessed from the headers and the company's payroll
// items, remembered for the next file with the same columns); review each
// paycheck (unknown employees, net pay that doesn't agree with the file, a
// paycheck already in the books) and import the run in one write.

import { Alert, Badge, Button, Card, Checkbox, FileButton, Group, Loader, Modal, ScrollArea, Select, SegmentedControl, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconFileUpload } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { useCompanyId } from '~/api/context';
import { describeError } from '~/api/errors';
import { useCompanyInfo, useEntities, useIndex, usePayrollItems, useSavePayRun, useTxns } from '~/api/hooks';
import type { PayrollItem, SaveOutcome } from '~/api/types';
import { AccountQuickFill } from '~/inputs/pickers';
import { formatDateShort } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import { PAYROLL_KIND_LABEL } from '~/lib/payroll';
import { useIsMobile } from '~/lib/useMobile';
import { useOpenWindow, useWindow } from '~/windows/WindowsProvider';
import { paths } from '~/windows/paths';
import { FormActionBar, FormToolbar, ShortcutButton } from './common';
import { useShortcut } from '~/keyboard/KeyboardProvider';
import { buildImport, detectHeaderRow, guessMapping, headerSignature, mappingProblems, parseCsv, roleFromKey, roleKey, type Mapping } from './payrollCsv';
import classes from './forms.module.css';

const MAPPING_KEY = (co: string, sig: string) => `librebooks.${co}.payrollCsv.${sig}`;
const ACCOUNT_KEY = (co: string) => `librebooks.${co}.payrollCsv.account`;

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows: nothing is remembered.
  }
}

/** The role picker's choices: paycheck fields, then each payroll item's amount (and an hourly item's hours). */
function roleOptions(items: readonly PayrollItem[]) {
  const active = items.filter((i) => i.is_active);
  const byKind = (Object.keys(PAYROLL_KIND_LABEL) as PayrollItem['kind'][]).map((k) => ({
    group: PAYROLL_KIND_LABEL[k],
    items: active.filter((i) => i.kind === k).flatMap((i) => [{ value: `amount:${i.id}`, label: i.name }, ...(i.kind === 'Wage' ? [{ value: `hours:${i.id}`, label: `${i.name} (hours)` }] : [])]),
  }));
  return [
    {
      group: 'Paycheck',
      items: [
        { value: 'ignore', label: '(don’t import)' },
        { value: 'date', label: 'Check date' },
        { value: 'employee', label: 'Employee name' },
        { value: 'firstName', label: 'Employee first name' },
        { value: 'lastName', label: 'Employee last name' },
        { value: 'number', label: 'Check number' },
        { value: 'periodStart', label: 'Pay period start' },
        { value: 'periodEnd', label: 'Pay period end' },
        { value: 'memo', label: 'Memo' },
        { value: 'netPay', label: 'Net pay (to check against)' },
        { value: 'grossPay', label: 'Gross pay (to check against)' },
      ],
    },
    ...byKind.filter((g) => g.items.length),
  ];
}

export function PayrollImport() {
  const items = usePayrollItems();
  const employees = useEntities();
  if (items.isLoading || employees.isLoading) return <Loader m="xl" />;
  return <Inner itemList={items.data ?? []} />;
}

function Inner({ itemList }: { itemList: PayrollItem[] }) {
  const co = useCompanyId();
  const win = useWindow();
  const openWindow = useOpenWindow();
  const mobile = useIsMobile();
  const items = useIndex(itemList);
  const { data: entities = [] } = useEntities();
  const save = useSavePayRun();
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<Mapping>([]);
  const prefs = useCompanyInfo().data?.preferences;
  const [account, setAccount] = useState<string | null>(() => load(ACCOUNT_KEY(co)));
  useEffect(() => {
    if (!account && prefs?.default_check_account) setAccount(prefs.default_check_account);
  }, [prefs?.default_check_account]); // eslint-disable-line react-hooks/exhaustive-deps
  const [numbers, setNumbers] = useState<'file' | 'print' | 'none'>('file');
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<SaveOutcome[] | null>(null);
  useEffect(() => win.setTitle('Import Pay Runs'), []); // eslint-disable-line react-hooks/exhaustive-deps

  const headers = useMemo(() => (rows ? (rows[headerRow] ?? []).map((h, i) => h.trim() || `Column ${i + 1}`) : []), [rows, headerRow]);
  const data = useMemo(() => (rows ? rows.slice(headerRow + 1) : []), [rows, headerRow]);
  const sig = headerSignature(headers);

  // A new set of headers: the remembered mapping for them, else a guess.
  useEffect(() => {
    if (!headers.length) return;
    const saved = load(MAPPING_KEY(co, sig));
    if (saved) {
      try {
        const keys = JSON.parse(saved) as string[];
        if (keys.length === headers.length) {
          setMapping(keys.map(roleFromKey));
          return;
        }
      } catch {
        // A damaged entry: guess instead.
      }
    }
    setMapping(guessMapping(headers, itemList));
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps

  const problems = rows ? mappingProblems(mapping) : [];
  const dates = useMemo(() => {
    const iDate = mapping.findIndex((r) => r.kind === 'date');
    return iDate < 0 ? [] : data.map((r) => r[iDate] ?? '');
  }, [data, mapping]);
  const existing = useTxns({ types: ['Paycheck'], limit: 5000 }, dates.length > 0);
  const built = useMemo(
    () => (rows && !problems.length ? buildImport(data, mapping, { items, employees: entities, account_id: account, numbers, existing: existing.data ?? [] }) : []),
    [rows, data, mapping, items, entities, account, numbers, existing.data, problems.length],
  );
  const toImport = built.filter((r) => r.txn && !skipped.has(r.index));
  const total = toImport.reduce((s, r) => s + r.net, 0);

  const choose = async (f: File | null) => {
    setError(null);
    setDone(null);
    setSkipped(new Set());
    if (!f) return;
    try {
      const text = await f.text();
      const parsed = parseCsv(text);
      if (parsed.length < 2) {
        setError("That file has no rows to import (it needs a header row and at least one paycheck row).");
        setRows(null);
        return;
      }
      setFileName(f.name);
      setHeaderRow(detectHeaderRow(parsed));
      setRows(parsed);
    } catch (e) {
      setError(describeError(e));
    }
  };

  const run = async () => {
    if (!account) {
      setError('Choose the bank account the paychecks were paid from.');
      return;
    }
    if (!toImport.length) {
      setError('Nothing to import: fix the rows marked in red, or choose a different file.');
      return;
    }
    setError(null);
    try {
      const out = await save.mutateAsync(toImport.map((r) => ({ ...r.txn!, account_id: account })));
      store(MAPPING_KEY(co, sig), JSON.stringify(mapping.map(roleKey)));
      store(ACCOUNT_KEY(co), account);
      setDone(out);
    } catch (e) {
      setError(describeError(e));
    }
  };
  useShortcut('form.saveClose', () => void run(), { enabled: win.isActiveNow });
  useEffect(() => win.setDirty(!!rows && !done), [rows, done]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => roleOptions(itemList), [itemList]);
  const sample = (i: number) =>
    data
      .slice(0, 3)
      .map((r) => r[i] ?? '')
      .filter(Boolean)
      .join(' · ');

  return (
    <div className={mobile ? classes.mobileForm : classes.form} data-testid="form-payroll-import">
      {!mobile && <FormToolbar title="Import Pay Runs" />}
      <Card withBorder padding="sm">
        <Group gap="md" align="center" wrap="wrap">
          <FileButton onChange={(f) => void choose(f)} accept=".csv,text/csv,text/plain">
            {(props) => (
              <Button {...props} leftSection={<IconFileUpload size={16} />} variant={rows ? 'default' : 'filled'}>
                {rows ? 'Choose another file' : 'Choose a CSV file'}
              </Button>
            )}
          </FileButton>
          <Text size="sm" c="dimmed" style={{ flex: 1, minWidth: 220 }}>
            {fileName ? (
              <>
                <b>{fileName}</b>: {data.length} row{data.length === 1 ? '' : 's'} after the header.
              </>
            ) : (
              "Export the pay run (Gusto's payroll journal, ADP's payroll register, or any provider's per-employee CSV) and choose it here. One row per paycheck."
            )}
          </Text>
          {rows && (
            <Select
              label="Header row"
              size="xs"
              w={120}
              data={rows.slice(0, 12).map((_, i) => ({ value: String(i), label: `Row ${i + 1}` }))}
              value={String(headerRow)}
              onChange={(v) => v !== null && setHeaderRow(Number(v))}
              allowDeselect={false}
              aria-label="Header row"
            />
          )}
        </Group>
      </Card>
      {itemList.length === 0 && (
        <Alert color="yellow" title="No payroll items yet">
          Each column is imported as a payroll item (Salary, Federal Withholding…). Add them first in{' '}
          <Button variant="subtle" size="compact-sm" onClick={() => openWindow(paths.list('payroll-items'))}>
            the Payroll Item List
          </Button>
          .
        </Alert>
      )}
      {error && (
        <Alert color="red" role="alert">
          {error}
        </Alert>
      )}
      {rows && (
        <section aria-labelledby="map-title">
          <Title order={4} size="sm" fw={600} id="map-title" mb={6}>
            Columns
          </Title>
          {mobile ? (
            <Stack gap="xs">
              {headers.map((h, i) => (
                <Select key={`${i}-${h}`} label={h} description={sample(i)} data={options} value={roleKey(mapping[i] ?? { kind: 'ignore' })} onChange={(v) => setMapping((m) => m.map((r, j) => (j === i ? roleFromKey(v) : r)))} searchable allowDeselect={false} aria-label={`Import column ${h} as`} />
              ))}
            </Stack>
          ) : (
            <ScrollArea.Autosize mah={360} type="auto">
              <Table fz="sm" withTableBorder aria-label="Column mapping" stickyHeader>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Column</Table.Th>
                    <Table.Th>Sample</Table.Th>
                    <Table.Th w={300}>Import as</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {headers.map((h, i) => (
                    <Table.Tr key={`${i}-${h}`} data-mapped={mapping[i]?.kind !== 'ignore' || undefined}>
                      <Table.Td fw={500}>{h}</Table.Td>
                      <Table.Td c="dimmed" maw={320} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {sample(i)}
                      </Table.Td>
                      <Table.Td>
                        <Select size="xs" data={options} value={roleKey(mapping[i] ?? { kind: 'ignore' })} onChange={(v) => setMapping((m) => m.map((r, j) => (j === i ? roleFromKey(v) : r)))} searchable allowDeselect={false} aria-label={`Import column ${h} as`} />
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </ScrollArea.Autosize>
          )}
          {problems.map((p) => (
            <Alert key={p} color="yellow" mt="xs" py={6}>
              {p}
            </Alert>
          ))}
        </section>
      )}
      {rows && !problems.length && (
        <section aria-labelledby="review-title">
          <Group justify="space-between" align="flex-end" mb={6} wrap="wrap">
            <Title order={4} size="sm" fw={600} id="review-title">
              Paychecks
            </Title>
            <Group gap="md" align="flex-end" wrap="wrap">
              <AccountQuickFill label="Paid from" types={['Bank', 'OtherCurrentAsset', 'CreditCard']} value={account} onChange={setAccount} allowAddNew={false} size="xs" aria-label="Paid from account" style={{ minWidth: 220 }} />
              <SegmentedControl
                size="xs"
                aria-label="Check numbers"
                data={[
                  { value: 'file', label: "File's numbers" },
                  { value: 'none', label: 'No numbers' },
                  { value: 'print', label: 'To be printed' },
                ]}
                value={numbers}
                onChange={(v) => setNumbers(v as 'file' | 'print' | 'none')}
              />
            </Group>
          </Group>
          {mobile ? (
            <Stack gap="xs">
              {built.map((r) => (
                <Card key={r.index} withBorder padding="sm" data-testid="payroll-import-row">
                  <Group justify="space-between" wrap="nowrap">
                    <Checkbox label={r.employeeName || '(no name)'} checked={!!r.txn && !skipped.has(r.index)} disabled={!r.txn} onChange={(e) => { const on = e.currentTarget.checked; setSkipped((s) => { const n = new Set(s); if (on) n.delete(r.index); else n.add(r.index); return n; }); }} />
                    <Text size="sm" className={classes.total}>
                      {formatMoney(r.net)}
                    </Text>
                  </Group>
                  <Text size="xs" c="dimmed">
                    {r.date ? formatDateShort(r.date) : '—'} · gross {formatMoney(r.gross)}
                  </Text>
                  {[...r.problems, ...r.warnings].map((m) => (
                    <Text key={m} size="xs" c={r.problems.includes(m) ? 'var(--lb-negative)' : 'var(--lb-warning, inherit)'}>
                      {m}
                    </Text>
                  ))}
                </Card>
              ))}
            </Stack>
          ) : (
            <Table fz="sm" withTableBorder aria-label="Paychecks to import">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th w={36} />
                  <Table.Th>Employee</Table.Th>
                  <Table.Th>Date</Table.Th>
                  <Table.Th ta="right">Gross</Table.Th>
                  <Table.Th ta="right">Withheld</Table.Th>
                  <Table.Th ta="right">Net Pay</Table.Th>
                  <Table.Th>Notes</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {built.map((r) => (
                  <Table.Tr key={r.index} data-testid="payroll-import-row">
                    <Table.Td>
                      <Checkbox aria-label={`Import ${r.employeeName || `row ${r.index + 1}`}`} checked={!!r.txn && !skipped.has(r.index)} disabled={!r.txn} onChange={(e) => { const on = e.currentTarget.checked; setSkipped((s) => { const n = new Set(s); if (on) n.delete(r.index); else n.add(r.index); return n; }); }} />
                    </Table.Td>
                    <Table.Td>{r.employee?.full_name ?? r.employeeName}</Table.Td>
                    <Table.Td>{r.date ? formatDateShort(r.date) : ''}</Table.Td>
                    <Table.Td ta="right" className="lb-num">{formatMoney(r.gross)}</Table.Td>
                    <Table.Td ta="right" className="lb-num">{formatMoney(r.withheld)}</Table.Td>
                    <Table.Td ta="right" className="lb-num" fw={600}>{formatMoney(r.net)}</Table.Td>
                    <Table.Td>
                      {r.problems.map((m) => (
                        <Text key={m} size="xs" c="var(--lb-negative)">
                          {m}
                        </Text>
                      ))}
                      {r.warnings.map((m) => (
                        <Group key={m} gap={4} wrap="nowrap">
                          <IconAlertTriangle size={12} />
                          <Text size="xs">{m}</Text>
                        </Group>
                      ))}
                      {!r.problems.length && !r.warnings.length && (
                        <Badge size="xs" variant="light">
                          Ready
                        </Badge>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </section>
      )}
      <FormActionBar mobile={mobile}>
        <Button variant="default" onClick={() => win.close()}>
          Cancel
        </Button>
        <ShortcutButton command="form.saveClose" loading={save.isPending} onClick={() => void run()} disabled={!toImport.length}>
          {toImport.length ? `Import ${toImport.length} paycheck${toImport.length === 1 ? '' : 's'} (${formatMoney(total)} net)` : 'Import'}
        </ShortcutButton>
      </FormActionBar>
      <Modal opened={!!done} onClose={() => setDone(null)} title="Pay run imported" centered>
        <Stack gap="sm">
          <Text size="sm">
            {done?.length ?? 0} paycheck{done?.length === 1 ? '' : 's'} saved, {formatMoney((done ?? []).reduce((s, o) => s + o.total, 0))} net. The column mapping is remembered for the next file like this one.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => openWindow(paths.form('pay-liabilities'))}>
              Pay Liabilities…
            </Button>
            <Button
              onClick={() => {
                notifications.show({ message: `${done?.length ?? 0} paycheck(s) imported.`, color: 'teal' });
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
