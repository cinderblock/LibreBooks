// A paycheck's lines: Earnings, Other Payroll Items, Employee Taxes and
// Company Taxes (QBD's Preview Paycheck), with the pay summary beside them.
// Shared by the paycheck form and the pay run's review, so a paycheck reads
// the same wherever it's checked.

import { Group, SimpleGrid, Stack, Text, TextInput, Title } from '@mantine/core';
import { memo, useMemo } from 'react';
import type { PayrollItem } from '~/api/types';
import { LineGrid, type EnterBehavior, type GridColumn } from '~/inputs/LineGrid';
import { MoneyField } from '~/inputs/MoneyField';
import { PayrollItemQuickFill } from '~/inputs/pickers';
import { formatMoney } from '~/lib/money';
import { isHourly } from '~/lib/payroll';
import {
  PAY_SECTION_LABEL,
  blankPayRow,
  choosePayItem,
  isBlankPayRow,
  paycheckTotals,
  recalc,
  sectionOf,
  setPayAmount,
  setPayHours,
  setPayRate,
  type ItemIndex,
  type PayRow,
  type PaySection,
  type PaycheckDraft,
  type PayTotals,
} from './paycheckDraft';
import classes from './forms.module.css';

type Sections = Pick<PaycheckDraft, PaySection>;

export interface PaycheckLinesProps {
  draft: Sections;
  items: ItemIndex;
  /** Replace the sections (rates already recalculated). */
  onChange(next: Sections): void;
  errors: Partial<Record<PaySection, Record<number, Record<string, string>>>>;
  /** Year-to-date before this paycheck, per item. */
  ytd?: ReadonlyMap<string, number>;
  mobile: boolean;
  enterBehavior?: EnterBehavior;
  onEnterSave?(): void;
  /** A prefix for grid labels when several paychecks are on screen (the pay run). */
  labelPrefix?: string;
}

function SectionGrid({ section, rows, items, onRows, errors, ytd, mobile, enterBehavior, onEnterSave, labelPrefix }: { section: PaySection; rows: PayRow[]; items: ItemIndex; onRows(section: PaySection, rows: PayRow[]): void; errors?: Record<number, Record<string, string>>; ytd?: ReadonlyMap<string, number>; mobile: boolean; enterBehavior?: EnterBehavior; onEnterSave?(): void; labelPrefix?: string }) {
  const earnings = section === 'earnings';
  const filter = (i: PayrollItem) => sectionOf(i) === section;
  const total = rows.reduce((s, r) => s + (r.amount ?? 0), 0);
  const columns = useMemo<GridColumn<PayRow>[]>(() => {
    const cols: GridColumn<PayRow>[] = [
      {
        key: 'item',
        header: 'Item Name',
        mobile: 'full',
        render: (c) => (
          <PayrollItemQuickFill
            variant={c.variant === 'cell' ? 'cell' : 'default'}
            label={c.variant === 'default' ? c.label : undefined}
            size="xs"
            filter={filter}
            filterKey={section}
            value={c.row.payroll_item_id}
            onChange={(id) => c.update((r) => choosePayItem(r, id ? (items.get(id) ?? null) : null))}
            onCommit={c.onCommit}
            error={c.error}
            inputProps={c.cellProps}
          />
        ),
      },
      {
        key: 'rate',
        header: 'Rate',
        width: 110,
        align: 'right',
        mobile: 'half',
        render: (c) => (
          <TextInput
            size="xs"
            variant={c.variant === 'cell' ? 'unstyled' : 'default'}
            label={c.variant === 'default' ? c.label : undefined}
            classNames={c.variant === 'cell' ? { input: 'lb-cell-text lb-num' } : { input: 'lb-num' }}
            value={c.row.rate}
            rightSection={c.row.percent ? <Text size="xs" c="dimmed">%</Text> : undefined}
            rightSectionWidth={c.row.percent ? 18 : undefined}
            inputMode="decimal"
            error={c.error}
            onChange={(e) => {
              const rate = e.currentTarget.value;
              c.update((r) => setPayRate(r, rate));
            }}
            onFocus={(e) => e.currentTarget.select()}
            {...c.cellProps}
          />
        ),
      },
    ];
    if (earnings) {
      cols.push({
        key: 'hours',
        header: 'Hours',
        width: 90,
        align: 'right',
        mobile: 'half',
        render: (c) => {
          const item = c.row.payroll_item_id ? items.get(c.row.payroll_item_id) : undefined;
          return (
            <TextInput
              size="xs"
              variant={c.variant === 'cell' ? 'unstyled' : 'default'}
              label={c.variant === 'default' ? c.label : undefined}
              classNames={c.variant === 'cell' ? { input: 'lb-cell-text lb-num' } : { input: 'lb-num' }}
              value={c.row.quantity}
              placeholder={isHourly(item) ? '0' : ''}
              inputMode="decimal"
              error={c.error}
              onChange={(e) => {
                const quantity = e.currentTarget.value;
                c.update((r) => setPayHours(r, quantity));
              }}
              onFocus={(e) => e.currentTarget.select()}
              {...c.cellProps}
            />
          );
        },
      });
    }
    cols.push({
      key: 'amount',
      header: 'Amount',
      width: 120,
      align: 'right',
      mobile: 'half',
      render: (c) => <MoneyField variant={c.variant === 'cell' ? 'cell' : 'default'} label={c.variant === 'default' ? c.label : undefined} size="xs" value={c.row.amount} onChange={(v) => c.update((r) => setPayAmount(r, v))} error={c.error} inputProps={c.cellProps} />,
      footer: <span className={classes.total}>{formatMoney(total)}</span>,
    });
    if (ytd) {
      cols.push({
        key: 'ytd',
        header: 'YTD',
        width: 110,
        align: 'right',
        mobile: 'hidden',
        render: (c) => (
          <Text size="xs" ta="right" c="dimmed" className="lb-num" px={6}>
            {c.row.payroll_item_id ? formatMoney((ytd.get(c.row.payroll_item_id) ?? 0) + (c.row.amount ?? 0)) : ''}
          </Text>
        ),
      });
    }
    return cols;
  }, [section, items, ytd, total]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Stack gap={4}>
      <Title order={4} size="sm" fw={600}>
        {PAY_SECTION_LABEL[section]}
      </Title>
      <LineGrid
        label={`${labelPrefix ? `${labelPrefix} ` : ''}${PAY_SECTION_LABEL[section]}`}
        rows={rows}
        onChange={(next) => onRows(section, next)}
        columns={columns}
        rowKey={(r) => r.key}
        isBlank={isBlankPayRow}
        makeBlank={blankPayRow}
        errors={errors}
        enterBehavior={enterBehavior}
        onEnterSave={onEnterSave}
        mobile={mobile}
        minVisibleRows={earnings ? 3 : 2}
      />
    </Stack>
  );
}

/** The pay summary: gross, what came out, net, and what the paycheck cost the company. */
export function PaySummary({ totals, compact = false }: { totals: PayTotals; compact?: boolean }) {
  const row = (label: string, value: number, strong = false) => (
    <>
      <span className={classes.label}>{label}</span>
      <span className={strong ? `${classes.value} ${classes.grand}` : classes.value}>{formatMoney(value)}</span>
    </>
  );
  return (
    <div className={classes.totals} data-testid="pay-summary" aria-label="Pay summary" role="group" style={compact ? { justifyContent: 'start' } : undefined}>
      {row('Gross pay', totals.gross)}
      {row('Employee taxes', -totals.employeeTaxes)}
      {row('Deductions', -totals.deductions)}
      {row('Net pay', totals.net, true)}
      {row('Company taxes', totals.companyTaxes)}
      {row('Company contributions', totals.contributions)}
      {row('Total cost', totals.cost)}
    </div>
  );
}

export const PaycheckLines = memo(function PaycheckLines({ draft, items, onChange, errors, ytd, mobile, enterBehavior, onEnterSave, labelPrefix }: PaycheckLinesProps) {
  const onRows = (section: PaySection, rows: PayRow[]) => {
    const next = recalc({ ...(draft as PaycheckDraft), [section]: rows }, items);
    onChange({ earnings: next.earnings, other: next.other, employeeTaxes: next.employeeTaxes, companyTaxes: next.companyTaxes });
  };
  const grid = (section: PaySection) => <SectionGrid key={section} section={section} rows={draft[section]} items={items} onRows={onRows} errors={errors[section]} ytd={ytd} mobile={mobile} enterBehavior={enterBehavior} onEnterSave={onEnterSave} labelPrefix={labelPrefix} />;
  const totals = paycheckTotals(draft, items);
  return (
    <Stack gap="sm">
      {grid('earnings')}
      {grid('other')}
      <SimpleGrid cols={mobile ? 1 : 2} spacing="md">
        {grid('employeeTaxes')}
        {grid('companyTaxes')}
      </SimpleGrid>
      <Group justify="flex-end">
        <PaySummary totals={totals} />
      </Group>
    </Stack>
  );
});
