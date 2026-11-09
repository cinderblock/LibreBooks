// New / Edit Payroll Item (Lists › Payroll Item List). QBD asks for a payroll
// item in a wizard; here it is one sheet, its fields following the type: a wage
// item's wage type and expense account; a deduction's liability account and
// who it's paid to; a tax's kind, who bears it, and both accounts when the
// company does. The default rate (an hourly rate, an amount, or a percent of
// gross pay) fills paycheck lines in; it calculates nothing on its own.

import { Checkbox, SegmentedControl, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { useRef, type CSSProperties } from 'react';
import { newId } from '~/api/blank';
import type { PaidBy, PayrollItem, PayrollItemKind, TaxType, WageType } from '~/api/types';
import { MoneyField } from '~/inputs/MoneyField';
import { AccountQuickFill, NameQuickFill } from '~/inputs/pickers';
import { PAYROLL_KIND_LABEL, TAX_TYPE_LABEL, WAGE_TYPE_LABEL, payrollEffect } from '~/lib/payroll';
import { paths } from '~/windows/paths';
import { noErrors } from '../model';
import { RecordFormActions, RecordToolbar, useRecordForm, type RecordFormSpec } from '../useRecordForm';
import classes from '../forms.module.css';
import { decimalError, decimalOrNull, recordServerErrors, requireName, textOrNull } from './model';

export function blankPayrollItem(name: string, kind: PayrollItemKind): PayrollItem {
  const tax = kind === 'FederalTax' || kind === 'StateTax' || kind === 'OtherTax';
  return {
    id: newId(),
    name,
    kind,
    wage_type: kind === 'Wage' ? 'Salary' : null,
    tax_type: tax ? 'Other' : null,
    paid_by: kind === 'CompanyContribution' ? 'Company' : 'Employee',
    expense_account_id: null,
    liability_account_id: null,
    agency_id: null,
    agency_account_number: null,
    default_rate: null,
    rate_is_percent: false,
    annual_limit: null,
    tax_tracking: null,
    is_active: true,
    edit_seq: 0,
  };
}

const KINDS = Object.keys(PAYROLL_KIND_LABEL) as PayrollItemKind[];

function isKind(k: string | undefined): k is PayrollItemKind {
  return !!k && (KINDS as string[]).includes(k);
}

/** What the server keeps: fields the type doesn't use cleared (as lb-core's `normalised`). */
export function payrollItemToRecord(d: PayrollItem): PayrollItem {
  const tax = d.kind === 'FederalTax' || d.kind === 'StateTax' || d.kind === 'OtherTax';
  const paid_by: PaidBy = d.kind === 'CompanyContribution' ? 'Company' : tax ? d.paid_by : 'Employee';
  const r: PayrollItem = {
    ...d,
    name: d.name.trim(),
    wage_type: d.kind === 'Wage' ? (d.wage_type ?? 'Salary') : null,
    tax_type: tax ? (d.tax_type ?? 'Other') : null,
    paid_by,
    default_rate: decimalOrNull(d.default_rate),
    rate_is_percent: !!d.default_rate?.trim() && d.rate_is_percent,
    agency_account_number: textOrNull(d.agency_account_number),
    tax_tracking: textOrNull(d.tax_tracking),
  };
  const effect = payrollEffect(r);
  if (effect === 'Earning') return { ...r, liability_account_id: null, agency_id: null, agency_account_number: null };
  if (effect === 'Withholding') return { ...r, expense_account_id: null };
  return r;
}

const spec: RecordFormSpec<'payroll-items', PayrollItem> = {
  list: 'payroll-items',
  noun: 'payroll item',
  newDraft: (params) => blankPayrollItem('', isKind(params.kind) ? params.kind : 'Wage'),
  fromRecord: (r) => r,
  toRecord: payrollItemToRecord,
  validate: (d) => {
    const e = noErrors();
    requireName(e, d.name, 'a name for the payroll item');
    if (d.name.trim().length > 31) e.header.name = 'At most 31 characters.';
    const rate = decimalError(d.default_rate);
    if (rate) e.header.default_rate = rate;
    else if (d.default_rate?.trim().startsWith('-')) e.header.default_rate = "A rate can't be negative.";
    return e;
  },
  isEmpty: (d) => !d.name.trim(),
  fingerprint: (d) => JSON.stringify(payrollItemToRecord(d)),
  serverErrors: (_d, err) => recordServerErrors(err, { expense_account_id: 'expense', liability_account_id: 'liability', agency_id: 'agency' }),
  nextDraft: (d) => blankPayrollItem('', d.kind),
  newPath: (d) => paths.newRecord('payroll-items', { kind: d.kind }),
  title: (_d, saved) => (saved ? `Edit Payroll Item: ${saved.name}` : 'New Payroll Item'),
  savedMessage: (r) => `Payroll item "${r.name}" saved.`,
};

export function PayrollItemEditor({ saved, params }: { saved: PayrollItem | null; params: Record<string, string> }) {
  const firstField = useRef<HTMLInputElement>(null);
  const form = useRecordForm({ spec, saved, params, onSavedNew: () => firstField.current?.focus() });
  const { draft: d, update, errors, mobile } = form;
  const tax = d.kind === 'FederalTax' || d.kind === 'StateTax' || d.kind === 'OtherTax';
  const effect = payrollEffect(payrollItemToRecord(d));
  const inactive = <Checkbox label="Item is inactive" checked={!d.is_active} onChange={(e) => update({ is_active: !e.currentTarget.checked })} />;
  const rateHint = d.rate_is_percent ? 'Percent of gross wages' : d.kind === 'Wage' && d.wage_type?.startsWith('Hourly') ? 'Per hour' : 'Per paycheck';

  return (
    <div className={mobile ? classes.mobileForm : classes.form} style={mobile ? undefined : ({ '--lb-form-max': '720px' } as CSSProperties)} data-testid="record-payroll-item" {...form.enterProps}>
      {form.banner}
      <RecordToolbar form={form} title={saved ? 'Edit Payroll Item' : 'New Payroll Item'} inactive={inactive} />
      <SimpleGrid cols={mobile ? 1 : 2} spacing="md" verticalSpacing="sm">
        <TextInput label="Item name" value={d.name} onChange={(e) => update({ name: e.currentTarget.value })} required error={errors.header.name} ref={firstField} autoFocus={!mobile} maxLength={31} aria-label="Item name" />
        <Select
          label="Type"
          data={KINDS.map((k) => ({ value: k, label: PAYROLL_KIND_LABEL[k] }))}
          value={d.kind}
          onChange={(v) => isKind(v ?? undefined) && update((x) => ({ ...x, kind: v as PayrollItemKind, paid_by: v === 'CompanyContribution' ? 'Company' : x.paid_by }))}
          disabled={!!saved}
          allowDeselect={false}
          aria-label="Payroll item type"
        />
        {d.kind === 'Wage' && (
          <Select
            label="Wage type"
            data={(Object.keys(WAGE_TYPE_LABEL) as WageType[]).map((k) => ({ value: k, label: WAGE_TYPE_LABEL[k] }))}
            value={d.wage_type ?? 'Salary'}
            onChange={(v) => v && update({ wage_type: v as WageType })}
            allowDeselect={false}
            aria-label="Wage type"
          />
        )}
        {tax && (
          <Select
            label="Tax"
            data={(Object.keys(TAX_TYPE_LABEL) as TaxType[]).map((k) => ({ value: k, label: TAX_TYPE_LABEL[k] }))}
            value={d.tax_type ?? 'Other'}
            onChange={(v) => v && update({ tax_type: v as TaxType })}
            allowDeselect={false}
            aria-label="Tax"
          />
        )}
        {tax && (
          <Stack gap={4}>
            <Text size="sm" fw={500} component="span" id="paid-by-label">
              Paid by
            </Text>
            <SegmentedControl
              aria-labelledby="paid-by-label"
              data={[
                { value: 'Employee', label: 'Employee (withheld)' },
                { value: 'Company', label: 'Company (expense)' },
              ]}
              value={d.paid_by}
              onChange={(v) => update({ paid_by: v as PaidBy })}
            />
          </Stack>
        )}
      </SimpleGrid>
      <Text size="sm" c="dimmed">
        {effect === 'Earning' && 'Paid to the employee: debits the expense account and adds to net pay.'}
        {effect === 'Withholding' && 'Withheld from pay and owed to the agency: credits the liability account and comes out of net pay.'}
        {effect === 'CompanyExpense' && "The company's cost on top of pay: debits the expense account and is owed (liability) until paid."}
      </Text>
      <SimpleGrid cols={mobile ? 1 : 2} spacing="md" verticalSpacing="sm">
        {effect !== 'Withholding' && (
          <AccountQuickFill label="Expense account" placeholder="(Payroll Expenses)" types={['Expense', 'OtherExpense', 'CostOfGoodsSold']} value={d.expense_account_id} onChange={(id) => update({ expense_account_id: id })} error={errors.header.expense} aria-label="Expense account" />
        )}
        {effect !== 'Earning' && (
          <AccountQuickFill label="Liability account" placeholder="(Payroll Liabilities)" types={['OtherCurrentLiability', 'LongTermLiability']} value={d.liability_account_id} onChange={(id) => update({ liability_account_id: id })} error={errors.header.liability} aria-label="Liability account" />
        )}
        {effect !== 'Earning' && (
          <NameQuickFill label="Paid to (agency)" placeholder="Tax agency, insurer, plan…" kinds={['Vendor']} value={d.agency_id} onChange={(id) => update({ agency_id: id })} error={errors.header.agency} aria-label="Agency" />
        )}
        {effect !== 'Earning' && (
          <TextInput label="Account number with the agency" value={d.agency_account_number ?? ''} onChange={(e) => update({ agency_account_number: e.currentTarget.value })} aria-label="Account number with the agency" />
        )}
        <TextInput label="Default rate" description={rateHint} value={d.default_rate ?? ''} onChange={(e) => update({ default_rate: e.currentTarget.value })} error={errors.header.default_rate} inputMode="decimal" aria-label="Default rate" />
        <Checkbox label="The rate is a percent of gross wages" checked={d.rate_is_percent} onChange={(e) => update({ rate_is_percent: e.currentTarget.checked })} mt={mobile ? 0 : 28} />
        {effect !== 'Earning' && <MoneyField label="Annual limit" value={d.annual_limit} onChange={(annual_limit) => update({ annual_limit })} aria-label="Annual limit" allowNegative={false} />}
        <TextInput label="Tax tracking" description="The W-2 box or form line it reports on" value={d.tax_tracking ?? ''} onChange={(e) => update({ tax_tracking: e.currentTarget.value })} aria-label="Tax tracking" />
      </SimpleGrid>
      {form.formErrors}
      <RecordFormActions form={form} inactive={inactive} />
      {form.chrome}
    </div>
  );
}
