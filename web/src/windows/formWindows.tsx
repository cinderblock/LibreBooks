// The windows that hold a transaction form: `/forms/:slug/new` (any registered
// form, or the placeholder for one not built yet), `/checks/new`, and Banking →
// Reconcile's account picker. Loaded with the forms, apart from the shell.

import { Button, Group, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { WriteChecks } from '~/forms/WriteChecks';
import { FORMS } from '~/forms/registry';
import { FormLoader } from '~/forms/useTxnForm';
import { AccountQuickFill } from '~/inputs/pickers';
import { FormPlaceholder } from '~/screens/Placeholder';
import { useWindow, useWindowActions } from './WindowsProvider';
import { paths } from './paths';

/** A `/forms/:slug/new` window: the registered form, or the placeholder for one not built yet. */
export function FormWindow() {
  const win = useWindow();
  const slug = win.desc.params.form ?? '';
  if (slug === 'reconcile') return <ReconcilePicker />;
  const def = FORMS[slug];
  if (!def) return <FormPlaceholder />;
  return <FormLoader draftToken={win.desc.params.draft} render={(saved, initial) => def.render(saved, initial)} />;
}

export function CheckWindow() {
  const win = useWindow();
  return <WriteChecks draftToken={win.desc.params.draft} />;
}

/** Banking → Reconcile: choose the account, then its reconcile window opens (and this closes). */
function ReconcilePicker() {
  const win = useWindow();
  const { open } = useWindowActions();
  const [id, setId] = useState<string | null>(null);
  useEffect(() => win.setTitle('Reconcile'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (accountId: string | null) => {
    if (!accountId) return;
    win.close({ force: true });
    open(paths.reconcile(accountId));
  };
  return (
    <Stack p="md" gap="sm" maw={480}>
      <Text>Select the bank or credit card account to reconcile.</Text>
      <AccountQuickFill label="Account" types={['Bank', 'CreditCard', 'OtherCurrentAsset', 'OtherCurrentLiability', 'LongTermLiability']} value={id} onChange={(v) => { setId(v); go(v); }} allowAddNew={false} autoFocus aria-label="Account to reconcile" />
      <Group justify="flex-end">
        <Button onClick={() => go(id)} disabled={!id}>
          Continue
        </Button>
      </Group>
    </Stack>
  );
}
