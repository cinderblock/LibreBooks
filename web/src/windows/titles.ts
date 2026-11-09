// Window titles that are known before a window's code has loaded: the tab and
// the document title show these while a lazily loaded window arrives (it may
// then set a better one: a register names its account, a report its subject).
// Kept free of screen and form imports so the shell can load without them.

import type { EntityKind } from '~/api/types';

export const LIST_TITLES: Record<string, string> = {
  items: 'Item List',
  classes: 'Class List',
  terms: 'Terms List',
  'payment-methods': 'Payment Method List',
  'sales-tax-codes': 'Sales Tax Code List',
  'other-names': 'Other Names List',
  'payroll-items': 'Payroll Item List',
};

export const ENTITY_KIND_LABEL: Record<EntityKind, string> = { Customer: 'Customer', Vendor: 'Vendor', Employee: 'Employee', OtherName: 'Other Name' };

const NOUN: Record<string, string> = {
  accounts: 'Account',
  entities: 'Name',
  items: 'Item',
  classes: 'Class',
  terms: 'Terms',
  'payment-methods': 'Payment Method',
  'sales-tax-codes': 'Sales Tax Code',
  'payroll-items': 'Payroll Item',
};

/** A record editor window's title until the editor sets a better one (the record's name). */
export function recordWindowTitle(params: Record<string, string>): string {
  const list = params.list ?? '';
  let noun = NOUN[list] ?? 'Record';
  if (list === 'entities' && params.kind && params.kind in ENTITY_KIND_LABEL) noun = ENTITY_KIND_LABEL[params.kind as EntityKind];
  return `${params.recordId ? 'Edit' : 'New'} ${noun}`;
}
