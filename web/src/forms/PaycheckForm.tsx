// Paycheck (Employees › Pay Employees, one at a time; and every saved
// paycheck). Step one of payroll records what was paid: the bank account,
// employee, check date and pay period above; earnings, other payroll items and
// both kinds of taxes below, entered by hand. Choosing an employee on a new
// paycheck fills it from their last one, as QuickBooks does, so a regular
// paycheck is the employee, a glance and Save.

import { Checkbox, Group, Loader, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBalanceMap, useLastPaychecks, useNextNumber, usePayrollItems, usePayrollYtd } from '~/api/hooks';
import type { SaveOutcome, Txn } from '~/api/types';
import { DateField } from '~/inputs/DateField';
import { AccountQuickFill, NameQuickFill } from '~/inputs/pickers';
import { useDateWarning } from '~/inputs/useDateWarning';
import { CHECK_ACCOUNT_TYPES, naturalBalance } from '~/lib/accountTypes';
import { todayIso } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import { paths } from '~/windows/paths';
import { useAccountIndex, useIndex } from '~/api/hooks';
import { gridErrors, type TxnFormSpec } from './model';
import { PaycheckLines } from './PaycheckLines';
import {
  fromLastPaycheck,
  hasNoLines,
  isPaycheckEmpty,
  newPaycheckDraft,
  nextPaycheckDraft,
  paycheckDraftFromTxn,
  paycheckDraftToTxn,
  paycheckFingerprint,
  paycheckServerErrors,
  paycheckTotals,
  validatePaycheck,
  type ItemIndex,
  type PaycheckDraft,
  type PaySection,
} from './paycheckDraft';
import { FormBadges, TxnFormActions, TxnToolbar, useFormPrefs, useTxnForm } from './useTxnForm';
import classes from './forms.module.css';

function spec(items: ItemIndex): TxnFormSpec<PaycheckDraft> {
  return {
    noun: 'paycheck',
    newDraft: () => newPaycheckDraft(todayIso()),
    fromTxn: (t) => paycheckDraftFromTxn(t, items),
    toTxn: (d) => paycheckDraftToTxn(d, items),
    validate: (d) => validatePaycheck(d, items),
    isEmpty: isPaycheckEmpty,
    fingerprint: (d) => paycheckFingerprint(d, items),
    serverErrors: paycheckServerErrors,
    nextDraft: nextPaycheckDraft,
    newPath: paths.form('paycheck'),
    savedMessage: (out: SaveOutcome) => `Paycheck${out.txn.number ? ` ${out.txn.number}` : ''} for ${formatMoney(out.total, { symbol: true })} net saved.`,
    siblings: () => ({ types: ['Paycheck'] }),
    title: (_d, saved) => (saved ? `Paycheck ${saved.number ?? ''}`.trim() : 'Paycheck'),
  };
}

/** Wait for the payroll items: a saved paycheck's lines sort into grids by them. */
export function PaycheckForm({ saved, initial }: { saved: Txn | null; initial: Txn | null }) {
  const { data: items, isLoading } = usePayrollItems();
  const index = useIndex(items);
  if (isLoading || !items) return <Loader m="xl" />;
  return <PaycheckFormInner saved={saved} initial={initial} items={index} />;
}

function PaycheckFormInner({ saved, initial, items }: { saved: Txn | null; initial: Txn | null; items: ItemIndex }) {
  const employeeField = useRef<HTMLInputElement>(null);
  const form = useTxnForm({ spec: useMemo(() => spec(items), [items]), saved, initial, onSavedNew: () => employeeField.current?.focus() });
  const { draft, update, errors, mobile, enterBehavior } = form;
  const balances = useBalanceMap();
  const accounts = useAccountIndex();
  const last = useLastPaychecks(!saved);
  const prefs = useFormPrefs();
  useEffect(() => {
    if (!saved && !draft.account_id && prefs?.default_check_account) update((d) => (d.account_id ? d : { ...d, account_id: prefs.default_check_account }));
  }, [prefs?.default_check_account]); // eslint-disable-line react-hooks/exhaustive-deps
  // The lines filled in from a last paycheck, so changing the employee again replaces them (typed lines are kept).
  const [prefilled, setPrefilled] = useState<string | null>(null);

  const wantsNumber = draft.edit_seq === 0 && draft.numberIsAuto && !draft.to_be_printed && !!draft.account_id;
  const next = useNextNumber('Paycheck', draft.account_id, wantsNumber);
  useEffect(() => {
    if (next.data !== undefined && wantsNumber) update((d) => (d.numberIsAuto ? { ...d, number: next.data ?? '' } : d));
  }, [next.data, wantsNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  const linesKey = (d: PaycheckDraft) => JSON.stringify([d.earnings, d.other, d.employeeTaxes, d.companyTaxes].map((rows) => rows.map((r) => [r.payroll_item_id, r.rate, r.quantity, r.amount])));
  const chooseEmployee = (id: string | null) => {
    const base = { ...draft, entity_id: id };
    const lastCheck = id && !saved ? last.byEmployee.get(id) : undefined;
    const untouched = hasNoLines(draft) || (prefilled !== null && prefilled === linesKey(draft));
    if (!lastCheck || !untouched) {
      update({ entity_id: id });
      return;
    }
    const filled = fromLastPaycheck(base, lastCheck, items);
    setPrefilled(linesKey(filled));
    update(filled);
  };

  // Opened for an employee (the Employee Center's New › Paycheck): fill it from their last paycheck once it's known.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || saved || !draft.entity_id || !last.data) return;
    started.current = true;
    if (hasNoLines(draft)) chooseEmployee(draft.entity_id);
  }, [last.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const ytd = usePayrollYtd(draft.entity_id, draft.date, saved?.id ?? null);
  const dateWarning = useDateWarning(draft.date);
  const totals = paycheckTotals(draft, items);
  const bank = draft.account_id ? accounts.get(draft.account_id) : undefined;
  const bankBalance = bank ? naturalBalance(bank.account_type, balances.get(bank.id) ?? 0) : null;
  const onEnterSave = useCallback(() => void form.save('close'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const lineErrors = useMemo(() => {
    const out: Partial<Record<PaySection, Record<number, Record<string, string>>>> = {};
    for (const s of ['earnings', 'other', 'employeeTaxes', 'companyTaxes'] as const) out[s] = gridErrors(errors, s);
    return out;
  }, [errors]);
  const fromLast = !saved && draft.entity_id ? last.byEmployee.get(draft.entity_id) : undefined;

  return (
    <div className={mobile ? classes.mobileForm : classes.form} data-testid="form-paycheck">
      <TxnToolbar form={form} title="Paycheck" />
      {form.banner}
      {(() => {
        const bankField = <AccountQuickFill label="Bank Account" types={CHECK_ACCOUNT_TYPES} value={draft.account_id} onChange={(account_id) => update({ account_id })} error={errors.header.account} style={{ flex: mobile ? '1 1 100%' : '0 1 320px' }} aria-label="Bank account" />;
        const employeeField_ = <NameQuickFill label="Employee" kinds={['Employee']} value={draft.entity_id} onChange={chooseEmployee} error={errors.header.entity} inputRef={employeeField} autoFocus={!mobile && !saved} aria-label="Employee" />;
        const dateField = <DateField label="Check Date" value={draft.date} onChange={(date) => date && update({ date })} error={errors.header.date} warning={dateWarning} aria-label="Check date" />;
        const numberField = <TextInput label="Check No." value={draft.to_be_printed ? 'To Print' : draft.number} disabled={draft.to_be_printed} onChange={(e) => { const number = e.currentTarget.value; update((d) => ({ ...d, number, numberIsAuto: false })); }} error={errors.header.number} aria-label="Check number" />;
        const printField = <Checkbox label="Print later" checked={draft.to_be_printed} onChange={(e) => { const to_be_printed = e.currentTarget.checked; update({ to_be_printed }); }} mb={mobile ? 0 : 8} />;
        const startField = <DateField label="Pay Period Begins" value={draft.period_start} onChange={(period_start) => update({ period_start })} error={errors.header.period_start} aria-label="Pay period begins" />;
        const endField = <DateField label="Pay Period Ends" value={draft.period_end} onChange={(period_end) => update({ period_end })} error={errors.header.period_end} aria-label="Pay period ends" />;
        const memoField = <TextInput label="Memo" value={draft.memo} onChange={(e) => { const memo = e.currentTarget.value; update({ memo }); }} className={mobile ? undefined : classes.wide} aria-label="Memo" />;
        const balance = (
          <Text size="sm" c="dimmed" pb={mobile ? 0 : 6}>
            Ending Balance{' '}
            <Text span fw={600} c="var(--mantine-color-text)">
              {bankBalance === null ? '—' : formatMoney(bankBalance)}
            </Text>
          </Text>
        );
        const net = (
          <div>
            <Text size="xs" c="dimmed" fw={500}>
              Net Pay
            </Text>
            <Text fw={700} size="xl" className="lb-num" data-testid="paycheck-net" c={totals.net < 0 ? 'var(--lb-negative)' : undefined}>
              {formatMoney(totals.net, { symbol: true })}
            </Text>
          </div>
        );
        // A phone: who is paid and when first; the money summary after the lines.
        if (mobile)
          return (
            <Stack gap="sm">
              <FormBadges saved={form.saved} />
              {employeeField_}
              <SimpleGrid cols={2} spacing="sm">
                {dateField}
                {numberField}
              </SimpleGrid>
              {bankField}
              <Group justify="space-between">
                {balance}
                {printField}
              </Group>
              <SimpleGrid cols={2} spacing="sm">
                {startField}
                {endField}
              </SimpleGrid>
              {memoField}
              <Group justify="space-between" align="baseline">
                <Text size="sm" c="dimmed">
                  Net Pay
                </Text>
                <Text fw={700} size="lg" className="lb-num" data-testid="paycheck-net">
                  {formatMoney(totals.net, { symbol: true })}
                </Text>
              </Group>
            </Stack>
          );
        return (
          <>
            <Group align="flex-end" gap="md" wrap="wrap">
              {bankField}
              {balance}
              <FormBadges saved={form.saved} />
              <span style={{ flex: 1 }} />
              {printField}
            </Group>
            <div className={classes.headerGrid}>
              {employeeField_}
              {dateField}
              {numberField}
              {net}
              {startField}
              {endField}
              {memoField}
            </div>
          </>
        );
      })()}
      {fromLast && prefilled !== null && (
        <Text size="sm" c="dimmed" data-testid="paycheck-from-last">
          Filled in from the paycheck dated {fromLast.date}
          {fromLast.number ? ` (No. ${fromLast.number})` : ''}. Check the hours and amounts.
        </Text>
      )}
      {form.formErrors}
      <PaycheckLines draft={draft} items={items} onChange={(next) => update(next)} errors={lineErrors} ytd={draft.entity_id ? ytd : undefined} mobile={mobile} enterBehavior={enterBehavior} onEnterSave={onEnterSave} />
      <TxnFormActions form={form} />
      {form.chrome}
    </div>
  );
}
