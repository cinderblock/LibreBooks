// A company's information as one set of fields (`CompanyInfo`): the names,
// address and contact details, the fiscal year and tax form, and the
// preferences that shape the books. Shared by Company → Edit company
// information (`PUT /info`) and the picker's New company (`POST /companies`).
// The theme colour is the company's, not QBD's: it marks this company's
// windows (theme/accent.tsx).

import { CheckIcon, ColorSwatch, Group, NumberInput, Select, SimpleGrid, Stack, Switch, Text, TextInput } from '@mantine/core';
import { useRef, type KeyboardEvent } from 'react';
import type { CompanyColor, CompanyInfo } from '~/api/types';
import { COMPANY_COLORS, colorLabel, swatch } from '~/theme/accent';
import { AddressFields } from '~/forms/records/AddressFields';
import { CQ } from '~/lib/containerQueries';

export const MONTHS = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: new Date(2000, i, 1).toLocaleString(undefined, { month: 'long' }) }));
const TAX_FORMS = ['Form1040', 'Form1065', 'Form1120', 'Form1120S', 'Form990', 'Form990PF', 'Form990T', 'Other'];

/** `Form1120S` → "Form 1120-S", `Form990PF` → "Form 990-PF": the stored value as the IRS writes it. */
export function taxFormLabel(form: string): string {
  const m = /^Form(\d+)([A-Z]*)$/.exec(form);
  return m ? `Form ${m[1]}${m[2] ? `-${m[2]}` : ''}` : form;
}

export function CompanyInfoFields({ draft, onChange, fieldError, autoFocusName = true }: { draft: CompanyInfo; onChange(info: CompanyInfo): void; /** The server's 400 `invalid` message for a field, if it named one. */ fieldError?(field: string): string | undefined; autoFocusName?: boolean }) {
  const set = (patch: Partial<CompanyInfo>) => onChange({ ...draft, ...patch });
  const prefs = draft.preferences;
  const pref = (patch: Partial<CompanyInfo['preferences']>) => set({ preferences: { ...prefs, ...patch } });
  const err = (f: string) => fieldError?.(f);
  return (
    <Stack gap="sm">
      <SimpleGrid type="container" cols={{ base: 1, [CQ.sm]: 2 }}>
        <TextInput label="Company name" value={draft.name} onChange={(e) => set({ name: e.currentTarget.value })} required error={err('name')} data-autofocus={autoFocusName || undefined} aria-label="Company name" />
        <TextInput label="Legal name" value={draft.legal_name ?? ''} onChange={(e) => set({ legal_name: e.currentTarget.value || null })} aria-label="Legal name" />
      </SimpleGrid>
      <AddressFields label="Address" value={draft.address} onChange={(address) => set({ address })} />
      <SimpleGrid type="container" cols={{ base: 1, [CQ.sm]: 3 }}>
        <TextInput label="Phone" value={draft.phone ?? ''} onChange={(e) => set({ phone: e.currentTarget.value || null })} aria-label="Phone" />
        <TextInput label="Email" type="email" value={draft.email ?? ''} onChange={(e) => set({ email: e.currentTarget.value || null })} aria-label="Email" />
        <TextInput label="Website" value={draft.website ?? ''} onChange={(e) => set({ website: e.currentTarget.value || null })} aria-label="Website" />
      </SimpleGrid>
      <SimpleGrid type="container" cols={{ base: 1, [CQ.sm]: 3 }}>
        <TextInput label="EIN / tax id" value={draft.ein ?? ''} onChange={(e) => set({ ein: e.currentTarget.value || null })} aria-label="EIN" />
        <Select label="Fiscal year starts" data={MONTHS} value={String(draft.fiscal_year_start_month)} onChange={(v) => v && set({ fiscal_year_start_month: Number(v) })} allowDeselect={false} error={err('fiscal_year_start_month')} aria-label="Fiscal year starts" />
        <Select label="Income tax form" data={TAX_FORMS.map((f) => ({ value: f, label: taxFormLabel(f) }))} value={draft.tax_form} onChange={(v) => set({ tax_form: v })} clearable aria-label="Income tax form" />
      </SimpleGrid>
      <ThemeColorField value={draft.theme_color} onChange={(theme_color) => set({ theme_color })} />
      <Text fw={500} mt="xs">
        Preferences
      </Text>
      <SimpleGrid type="container" cols={{ base: 1, [CQ.sm]: 2 }}>
        <Switch label="Use account numbers" checked={prefs.use_account_numbers} onChange={(e) => pref({ use_account_numbers: e.currentTarget.checked })} />
        <Switch label="Class tracking" checked={prefs.use_class_tracking} onChange={(e) => pref({ use_class_tracking: e.currentTarget.checked })} />
        <Switch label="Sales tax" checked={prefs.sales_tax_enabled} onChange={(e) => pref({ sales_tax_enabled: e.currentTarget.checked })} />
        <Switch label="Inventory and purchase orders" checked={prefs.inventory_enabled} onChange={(e) => pref({ inventory_enabled: e.currentTarget.checked })} />
        <Switch label="Estimates" checked={prefs.estimates_enabled} onChange={(e) => pref({ estimates_enabled: e.currentTarget.checked })} />
        <Switch label="Deposit payments to Undeposited Funds by default" checked={prefs.use_undeposited_funds} onChange={(e) => pref({ use_undeposited_funds: e.currentTarget.checked })} />
        <Switch label="Auto-number journal entries" checked={prefs.auto_number_journal_entries} onChange={(e) => pref({ auto_number_journal_entries: e.currentTarget.checked })} />
        <Switch label="Reports default to cash basis" checked={prefs.reports_cash_basis} onChange={(e) => pref({ reports_cash_basis: e.currentTarget.checked })} />
      </SimpleGrid>
      <Group>
        <NumberInput label="Warn if a date is more than (days) in the past" value={prefs.warn_days_past ?? ''} onChange={(v) => pref({ warn_days_past: v === '' ? null : Number(v) })} min={0} w={260} />
        <NumberInput label="…or in the future" value={prefs.warn_days_future ?? ''} onChange={(v) => pref({ warn_days_future: v === '' ? null : Number(v) })} min={0} w={200} />
      </Group>
    </Stack>
  );
}

/**
 * The company's theme colour: a row of swatches that acts as one radio group
 * (Tab reaches the chosen one, arrows move between them).
 */
function ThemeColorField({ value, onChange }: { value: CompanyColor | null; onChange(c: CompanyColor | null): void }) {
  const options: (CompanyColor | null)[] = [null, ...COMPANY_COLORS];
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(0, options.indexOf(value));
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (at + step + options.length) % options.length;
    onChange(options[next]!);
    refs.current[next]?.focus();
  };
  return (
    <Stack gap={4}>
      <Text size="sm" fw={500} id="company-theme-color">
        Theme colour
      </Text>
      <Text size="xs" c="dimmed">
        This company's windows wear it, so companies open side by side are easy to tell apart. Everyone who opens the company sees it.
      </Text>
      <Group gap={8} role="radiogroup" aria-labelledby="company-theme-color" onKeyDown={onKey}>
        {options.map((c, i) => (
          <ColorSwatch
            key={c ?? 'default'}
            ref={(el) => {
              refs.current[i] = el;
            }}
            component="button"
            type="button"
            role="radio"
            aria-checked={i === at}
            aria-label={colorLabel(c)}
            tabIndex={i === at ? 0 : -1}
            color={swatch(c)}
            size={26}
            style={{ cursor: 'pointer', color: '#fff' }}
            onClick={() => onChange(c)}
          >
            {i === at && <CheckIcon style={{ width: 11, height: 11 }} />}
          </ColorSwatch>
        ))}
        <Text size="sm" c="dimmed" aria-hidden>
          {colorLabel(value)}
        </Text>
      </Group>
    </Stack>
  );
}
