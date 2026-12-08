// Find (Ctrl+F): QBD's Simple Find. Filters run on the server (`GET /txns`).
// The results are a keyboard list: a click selects (and shows the transaction
// in the preview pane), Enter or a double-click opens it.

import { Group, MultiSelect, Skeleton, Text, TextInput, Title } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useEffect, useState } from 'react';
import { useTxns } from '~/api/hooks';
import { KeyList } from '~/components/KeyList';
import type { TxnType } from '~/api/types';
import { DateField } from '~/inputs/DateField';
import { MoneyField } from '~/inputs/MoneyField';
import { NameQuickFill } from '~/inputs/pickers';
import { formatDateShort, type IsoDate } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import { TXN_LABEL, TXN_TYPES } from '~/lib/txnTypes';
import { useIsMobile } from '~/lib/useMobile';
import { usePreview } from '~/preview/previewStore';
import { useOpenWindow } from '~/windows/WindowsProvider';
import { paths } from '~/windows/paths';
import classes from './screens.module.css';

export function Find() {
  const open = useOpenWindow();
  const mobile = useIsMobile();
  const [text, setText] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [entity, setEntity] = useState<string | null>(null);
  const [from, setFrom] = useState<IsoDate | null>(null);
  const [to, setTo] = useState<IsoDate | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  const [number, setNumber] = useState('');
  const [debouncedText] = useDebouncedValue(text, 250);
  const any = debouncedText || types.length || entity || from || to || amount !== null || number;
  const results = useTxns(
    {
      text: debouncedText || null,
      types: types as TxnType[],
      entity_id: entity,
      include_jobs: true,
      from,
      to,
      amount,
      number: number || null,
      include_void: true,
      descending: true,
      limit: 500,
    },
    !!any,
  );
  const rows = any ? (results.data ?? []) : [];
  const [selected, setSelected] = useState(0);
  // New results start at the top.
  useEffect(() => setSelected(0), [results.data]);
  const current = rows[selected];
  usePreview(current ? { kind: 'txn', id: current.id } : null);
  return (
    <div className={mobile ? classes.mobileFill : classes.fill}>
      {!mobile && <Title order={3}>Find</Title>}
      <Group gap="sm" align="flex-end" wrap="wrap" px={mobile ? 'sm' : 0} pt={mobile ? 'xs' : 0}>
        <TextInput label="Memo, number or name contains" value={text} onChange={(e) => setText(e.currentTarget.value)} w={260} autoFocus={!mobile} data-autofocus />
        <MultiSelect label="Transaction type" data={TXN_TYPES.map((t) => ({ value: t, label: TXN_LABEL[t] }))} value={types} onChange={setTypes} w={260} searchable clearable />
        <NameQuickFill label="Name" value={entity} onChange={setEntity} allowAddNew={false} />
        <DateField label="From" value={from} onChange={setFrom} />
        <DateField label="To" value={to} onChange={setTo} />
        <MoneyField label="Amount" value={amount} onChange={setAmount} />
        <TextInput label="Number" value={number} onChange={(e) => setNumber(e.currentTarget.value)} w={110} />
      </Group>
      {!any ? (
        <Text c="dimmed" px={mobile ? 'sm' : 0}>
          Enter something to look for.
        </Text>
      ) : results.isLoading ? (
        <Skeleton h={240} />
      ) : (
        <>
          <Text size="sm" c="dimmed" px={mobile ? 'sm' : 0}>
            {rows.length} found
          </Text>
          <KeyList
            label="Transactions found"
            items={rows}
            rowKey={(t) => t.id}
            selected={selected}
            onSelect={setSelected}
            onOpen={(t) => open(paths.txn(t.id))}
            mobile={mobile}
            rowAttrs={(t) => ({ 'data-inactive': t.is_void || undefined })}
            columns={[
              { key: 'date', header: 'Date', width: '88px', render: (t) => formatDateShort(t.date) },
              { key: 'type', header: 'Type', width: 'minmax(110px, 1fr)', render: (t) => TXN_LABEL[t.txn_type] },
              { key: 'num', header: 'Num', width: 'minmax(60px, 0.6fr)', render: (t) => t.number },
              { key: 'name', header: 'Name', width: 'minmax(140px, 2fr)', render: (t) => t.entity_name },
              { key: 'account', header: 'Account', width: 'minmax(140px, 2fr)', render: (t) => t.account_name },
              { key: 'memo', header: 'Memo', width: 'minmax(120px, 2fr)', render: (t) => `${t.is_void ? 'VOID ' : ''}${t.memo ?? ''}` },
              { key: 'amount', header: 'Amount', width: '110px', align: 'right', render: (t) => <span className={classes.num}>{formatMoney(t.amount)}</span> },
            ]}
            renderMobile={(t) => (
              <>
                <span style={{ minWidth: 0 }}>
                  <Text size="sm" truncate>
                    {t.entity_name || TXN_LABEL[t.txn_type]}
                  </Text>
                  <Text size="xs" c="dimmed" truncate>
                    {formatDateShort(t.date)} · {TXN_LABEL[t.txn_type]}
                    {t.number ? ` ${t.number}` : ''}
                    {t.is_void ? ' · VOID' : ''}
                  </Text>
                </span>
                <span className={classes.num}>{formatMoney(t.amount)}</span>
              </>
            )}
          />
        </>
      )}
    </div>
  );
}
