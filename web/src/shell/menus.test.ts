import { describe, expect, test } from 'bun:test';
import { allMenuItems, MENUS, visibleEntries, type MenuEntry } from './menus';

describe('menus', () => {
  test('admin items are hidden from non-admins, along with submenus and dividers left empty', () => {
    const entries: MenuEntry[] = [
      { label: 'Home', path: '/home' },
      { divider: true },
      { label: 'Admin only', path: '/admin/x', admin: true },
      { divider: true },
      { label: 'Administration', children: [{ label: 'Users', path: '/admin/users', admin: true }] },
      { divider: true },
      { label: 'Mixed', children: [{ label: 'Users', path: '/admin/users', admin: true }, { label: 'Find', path: '/find' }] },
      { divider: true },
    ];
    const seen = visibleEntries(entries, false);
    expect(seen).toEqual([{ label: 'Home', path: '/home' }, { divider: true }, { label: 'Mixed', children: [{ label: 'Find', path: '/find' }] }]);
    expect(visibleEntries(entries, true)).toBe(entries);
  });

  test('the palette list drops admin items for non-admins only', () => {
    const all = allMenuItems(true);
    const some = allMenuItems(false);
    expect(all.some((i) => i.admin)).toBe(true);
    expect(some.some((i) => i.admin)).toBe(false);
    expect(all.length - some.length).toBe(all.filter((i) => i.admin).length);
  });

  test('a preference turned off hides its items, in the menus and the palette; unknown preferences show everything', () => {
    const customers = MENUS.find((m) => m.label === 'Customers')!;
    const labels = (prefs: Parameters<typeof visibleEntries>[2]) =>
      visibleEntries(customers.entries, false, prefs)
        .filter((e): e is { label: string; path?: string } => !('divider' in e) && !('children' in e))
        .map((e) => e.label);
    expect(labels(null)).toContain('Create Sales Orders');
    expect(labels({ sales_orders_enabled: true, estimates_enabled: true })).toContain('Create Sales Orders');
    const off = labels({ sales_orders_enabled: false, estimates_enabled: false });
    expect(off).not.toContain('Create Sales Orders');
    expect(off).not.toContain('Create Estimates');
    expect(off).toContain('Enter Statement Charges');
    // The dividers around the hidden group collapse to one; no doubled dividers.
    const entries = visibleEntries(customers.entries, false, { sales_orders_enabled: false, estimates_enabled: false });
    expect(entries.filter((e, i) => 'divider' in e && i > 0 && 'divider' in entries[i - 1]!)).toHaveLength(0);
    expect(allMenuItems(true, { sales_orders_enabled: false, estimates_enabled: true }).some((i) => i.label === 'Create Sales Orders')).toBe(false);
    expect(allMenuItems(true).some((i) => i.label === 'Create Sales Orders')).toBe(true);
  });

  test('every menu path is company-relative and every item has a destination', () => {
    for (const m of MENUS) {
      for (const e of visibleEntries(m.entries, true)) {
        if ('divider' in e) continue;
        const items = 'children' in e ? e.children : [e];
        for (const i of items) {
          expect(!!(i.path ?? i.command)).toBe(true);
          if (i.path) expect(i.path.startsWith('/')).toBe(true);
        }
      }
    }
  });
  test('the menu bar and each menu follow QuickBooks Desktop 2021', () => {
    expect(MENUS.map((m) => m.label)).toEqual(['Lists', 'Company', 'Customers', 'Vendors', 'Employees', 'Banking', 'Reports']);
    const leaves = (label: string) =>
      MENUS.find((m) => m.label === label)!.entries.flatMap((e) => ('divider' in e ? [] : [e.label]));
    expect(leaves('Lists').slice(0, 6)).toEqual(['Chart of Accounts', 'Item List', 'Sales Tax Code List', 'Payroll Item List', 'Class List', 'Other Names List']);
    expect(leaves('Customers').slice(0, 9)).toEqual([
      'Customer Center',
      'Create Estimates',
      'Create Sales Orders',
      'Create Invoices',
      'Enter Sales Receipts',
      'Enter Statement Charges',
      'Receive Payments',
      'Create Credit Memos/Refunds',
      'Item List',
    ]);
    expect(leaves('Banking').slice(0, 7)).toEqual([
      'Write Checks',
      'Enter Credit Card Charges',
      'Enter Credit Card Credits',
      'Use Register',
      'Make Deposits',
      'Transfer Funds',
      'Reconcile',
    ]);
  });

  test('the palette lists an item QBD repeats in several menus once, under the first', () => {
    const items = allMenuItems(true).filter((i) => i.label === 'Item List');
    expect(items).toHaveLength(1);
    expect(items[0]!.menu).toBe('Lists');
    expect(allMenuItems(true).find((i) => i.label === 'Terms List')!.menu).toBe('Lists › Customer & Vendor Profile Lists');
  });
});
