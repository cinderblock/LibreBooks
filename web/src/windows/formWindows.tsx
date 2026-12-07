// The windows that hold a transaction form: `/forms/:slug/new` (any registered
// form, or the placeholder for one not built yet), `/checks/new`, and Banking →
// Reconcile's starting window. Loaded with the forms, apart from the shell.

import { Alert, Skeleton } from '@mantine/core';
import { useEffect } from 'react';
import { describeError } from '~/api/errors';
import { useAccounts } from '~/api/hooks';
import { WriteChecks } from '~/forms/WriteChecks';
import { FORMS } from '~/forms/registry';
import { FormLoader } from '~/forms/useTxnForm';
import { defaultReconcileAccount } from '~/lib/accountTypes';
import { FormPlaceholder } from '~/screens/Placeholder';
import { useWindow, useWindowActions } from './WindowsProvider';
import { paths } from './paths';

/** A `/forms/:slug/new` window: the registered form, or the placeholder for one not built yet. */
export function FormWindow() {
  const win = useWindow();
  const slug = win.desc.params.form ?? '';
  if (slug === 'reconcile') return <ReconcileStart />;
  const def = FORMS[slug];
  if (!def) return <FormPlaceholder />;
  return <FormLoader draftToken={win.desc.params.draft} render={(saved, initial) => def.render(saved, initial)} />;
}

export function CheckWindow() {
  const win = useWindow();
  return <WriteChecks draftToken={win.desc.params.draft} />;
}

/**
 * Banking → Reconcile: like QBD, Begin Reconciliation opens on the first bank
 * account (its Account field switches), so this window hands over to that
 * account's reconcile window in its place.
 */
function ReconcileStart() {
  const win = useWindow();
  const { replace } = useWindowActions();
  const accounts = useAccounts();
  const target = accounts.data ? defaultReconcileAccount(accounts.data) : undefined;
  useEffect(() => win.setTitle('Reconcile'), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (target) replace(win.desc.key, paths.reconcile(target.id));
  }, [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (accounts.error) return <Alert m="md" color="red">{describeError(accounts.error)}</Alert>;
  if (!accounts.data || target) return <Skeleton m="md" h={200} />;
  return <Alert m="md">There is no bank, credit card or other balance-sheet account to reconcile yet.</Alert>;
}
