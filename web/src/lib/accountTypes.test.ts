import { describe, expect, test } from 'bun:test';
import type { AccountType } from '~/api/generated/AccountType';
import { defaultReconcileAccount } from './accountTypes';

const acct = (id: string, account_type: AccountType, extra: { is_active?: boolean; role?: string | null; full_name?: string } = {}) => ({
  id,
  full_name: extra.full_name ?? id,
  account_type,
  is_active: extra.is_active ?? true,
  role: extra.role ?? null,
});

describe('defaultReconcileAccount', () => {
  test('the first active bank account by name, ahead of cards', () => {
    const accounts = [acct('visa', 'CreditCard'), acct('Savings', 'Bank'), acct('Checking', 'Bank'), acct('Income', 'Income')];
    expect(defaultReconcileAccount(accounts)?.id).toBe('Checking');
  });

  test('skips inactive and role accounts', () => {
    const accounts = [acct('Old', 'Bank', { is_active: false }), acct('Undeposited', 'OtherCurrentAsset', { role: 'UndepositedFunds' }), acct('visa', 'CreditCard')];
    expect(defaultReconcileAccount(accounts)?.id).toBe('visa');
  });

  test('none when nothing can be reconciled', () => {
    expect(defaultReconcileAccount([acct('Sales', 'Income'), acct('AR', 'AccountsReceivable')])).toBeUndefined();
  });
});
