import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';

// Fixture mode with no simulated latency; the browser keymap (a plain browser).
async function start(page: Page, path = '/') {
  await page.goto(`${path}?fixtures=1&latency=0&keymap=browser`);
  await expect(page.getByRole('menubar', { name: 'Main menu' })).toBeVisible();
}

test('home shows balances, the menu bar and the window tabs', async ({ page }) => {
  await start(page);
  await expect(page.getByRole('heading', { name: 'Account balances' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Workflow' }).getByRole('button', { name: 'Enter Bills' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Home/ })).toBeVisible();
  for (const m of ['Company', 'Customers', 'Vendors', 'Banking', 'Reports', 'Lists', 'Window', 'Help']) {
    await expect(page.getByRole('menubar').getByText(m, { exact: true })).toBeVisible();
  }
  await page.screenshot({ path: test.info().outputPath('home-desktop.png') });
});

test('write a check entirely from the keyboard, then find it in the register', async ({ page }) => {
  await start(page);
  // Browser keymap: Write Checks is Alt+Shift+W (Ctrl+W would close the tab).
  await page.keyboard.press('Alt+Shift+W');
  const form = page.getByTestId('write-checks');
  await expect(form).toBeVisible();
  const payee = form.getByRole('combobox', { name: 'Payee' });
  await expect(payee).toBeFocused();
  await payee.pressSequentially('Office D');
  await expect(payee).toHaveValue('Office Depot'); // inline QuickFill completion
  await page.keyboard.press('Tab');
  // The vendor's default expense account lands on the first line.
  await expect(form.getByRole('combobox', { name: 'Account, line 1' })).toHaveValue('Office Supplies');
  // The calculator: 12*3+4 = → 40.00, and the amount goes onto the line.
  const amount = form.getByRole('textbox', { name: 'Check amount' });
  await amount.click();
  await amount.pressSequentially('12*3+4');
  await page.keyboard.press('=');
  await expect(amount).toHaveValue('40.00');
  await expect(form.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('40.00');
  await expect(form.getByLabel('Amount in words')).toContainText('Forty and 00/100');
  await page.keyboard.press('Alt+A'); // Save & Close
  await expect(page.getByText(/Check \d+ for \$40\.00 saved/)).toBeVisible();
  await expect(form).toBeHidden();

  // Ctrl+K → "Checking" → its register shows the new check.
  await page.keyboard.press('Control+K');
  await expect(page.getByPlaceholder(/Go to a form/)).toBeFocused();
  await page.keyboard.type('Checking');
  await expect(page.getByRole('button', { name: /^Checking/ }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  const grid = page.getByTestId('register-grid');
  await expect(grid).toBeVisible();
  await expect(grid.getByText('Office Depot').last()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('register-desktop.png') });
});

test('enter a bill: the vendor brings its terms, the due date follows, Save & New clears', async ({ page }) => {
  await start(page);
  await page.getByRole('menubar').getByText('Vendors', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Enter Bills/ }).click();
  const form = page.getByTestId('form-bill');
  await expect(form).toBeVisible();
  const vendor = form.getByRole('combobox', { name: 'Vendor' });
  await expect(vendor).toBeFocused();
  await vendor.pressSequentially("Bob's");
  await expect(vendor).toHaveValue("Bob's Finishing");
  await page.keyboard.press('Tab');
  // Bob's Finishing is on Net 15: the terms and the due date fill in.
  await expect(form.getByRole('combobox', { name: 'Terms' })).toHaveValue('Net 15');
  const date = await form.getByRole('textbox', { name: 'Date' }).inputValue();
  const due = await form.getByRole('textbox', { name: 'Bill due' }).inputValue();
  expect(due).not.toBe(date);
  // The vendor's last bill is recalled (its subcontractor line), as QBD does.
  await expect(form.getByRole('combobox', { name: 'Account, line 1' })).toHaveValue('Cost of Goods Sold:Subcontractors');
  await expect(form.getByRole('textbox', { name: 'Amount, line 1' })).not.toHaveValue('');
  // Change the line's amount; the amount due follows the lines.
  const line = form.getByRole('textbox', { name: 'Amount, line 1' });
  await line.click();
  await line.fill('1250');
  await page.keyboard.press('Tab');
  await expect(form.getByRole('textbox', { name: 'Amount Due' })).toHaveValue('1,250.00');
  await form.getByRole('button', { name: /Save & New/ }).click();
  await expect(page.getByText(/Bill .*for \$1,250\.00 saved/)).toBeVisible();
  await expect(vendor).toHaveValue('');
  // The bill is now open for the vendor: the Vendor Center shows the balance.
  await page.getByRole('navigation', { name: 'Navigation' }).getByRole('button', { name: 'Vendors' }).click();
  await page.getByRole('textbox', { name: 'Find a vendor' }).fill("Bob's");
  await expect(page.getByTestId('center-vendors').getByRole('heading', { name: "Bob's Finishing" })).toBeVisible();
});

test('a credit card charge flips to a credit; a purchase order says it posts nothing', async ({ page }) => {
  await start(page, '/c/00000000-0000-4000-8000-00000000c0de/forms/cc-charge/new');
  const form = page.getByTestId('form-cc-charge');
  const card = form.getByRole('combobox', { name: 'Credit card account' });
  await card.click();
  await card.pressSequentially('Vis');
  await expect(card).toHaveValue('Visa');
  await page.keyboard.press('Tab');
  // The segmented control's radio input is visually hidden; its label is what people click.
  await form.getByText('Refund/Credit', { exact: true }).click();
  await expect(page.getByTestId('form-cc-credit')).toBeVisible();
  await page.goto('/c/00000000-0000-4000-8000-00000000c0de/forms/purchase-order/new');
  const po = page.getByTestId('form-purchase-order');
  await expect(po.getByText('Non-posting')).toBeVisible();
  await expect(po.getByRole('tab', { name: /Expenses/ })).toHaveCount(0);
});

test('create an invoice: the customer brings terms, tax follows the lines, the server confirms the total', async ({ page }) => {
  await start(page);
  await page.keyboard.press('Control+I');
  const form = page.getByTestId('form-invoice');
  await expect(form).toBeVisible();
  const customer = form.getByRole('combobox', { name: 'Customer:Job' });
  await expect(customer).toBeFocused();
  await customer.pressSequentially('Acme');
  await expect(customer).toHaveValue('Acme Corp');
  await page.keyboard.press('Tab');
  await expect(form.getByRole('combobox', { name: 'Terms' })).toHaveValue('Net 30');
  await expect(form.getByRole('textbox', { name: 'Due date' })).not.toHaveValue('');
  const item = form.getByRole('combobox', { name: 'Item, line 1' });
  await item.click();
  await item.pressSequentially('Walnut');
  await page.keyboard.press('Tab');
  await expect(form.getByRole('textbox', { name: 'Description, line 1' })).toHaveValue(/walnut/i);
  const qty = form.getByRole('textbox', { name: 'Qty, line 1' });
  await qty.fill('10');
  await page.keyboard.press('Tab');
  await expect(form.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('185.00');
  // Walnut is taxable at 7.25%: 13.41 tax, 198.41 total.
  const totals = form.getByTestId('sales-totals');
  await expect(totals.getByLabel('Total')).toHaveText('198.41');
  await form.getByRole('checkbox', { name: 'Show postings' }).check();
  await expect(form.getByRole('cell', { name: 'Accounts Receivable' })).toBeVisible();
  await form.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Invoice \d+ for \$198\.41 saved/)).toBeVisible();
});

test('receive a payment (auto-applied oldest first), deposit it, and balance a journal entry', async ({ page }) => {
  await start(page, '/c/00000000-0000-4000-8000-00000000c0de/forms/receive-payment/new');
  // A customer with an open invoice, from the books themselves.
  const customer = await page.evaluate(async () => {
    const lb = (window as unknown as { __librebooks: { txns(co: string, q: object): Promise<Array<{ entity_name: string | null; open_balance: number | null }>> } }).__librebooks;
    const open = await lb.txns('00000000-0000-4000-8000-00000000c0de', { types: ['Invoice'], open_only: true });
    return open[0]!.entity_name!.split(':')[0]!;
  });
  const form = page.getByTestId('form-receive-payment');
  const from = form.getByRole('combobox', { name: 'Received from' });
  await from.pressSequentially(customer);
  await page.keyboard.press('Tab');
  const items = form.getByRole('table', { name: 'Open items' });
  await expect(items.getByRole('row')).not.toHaveCount(1);
  const amount = form.getByRole('textbox', { name: 'Amount', exact: true });
  await amount.fill('100');
  await page.keyboard.press('Tab');
  // Auto-apply: the oldest open invoice took the 100.00.
  await expect(items.getByRole('textbox', { name: /^Payment for/ }).first()).toHaveValue('100.00');
  await expect(form.getByTestId('payment-totals').getByLabel('Unapplied amount')).toHaveText('0.00');
  await form.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Payment of \$100\.00 saved/)).toBeVisible();

  // Make Deposits offers what's waiting in Undeposited Funds; our 100.00 is there.
  // (In-app navigation: a page load would reset the in-memory fixture books.)
  await page.getByRole('menubar').getByText('Banking', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Make Deposits/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Payments to Deposit' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'OK' }).click();
  const deposit = page.getByTestId('form-deposit');
  await expect(deposit.getByTestId('deposit-totals').getByLabel('Deposit total')).not.toHaveText('0.00');
  await deposit.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Deposit of \$[\d,]+\.\d\d saved/)).toBeVisible();

  // A journal entry prefills the balancing line.
  await page.getByRole('menubar').getByText('Company', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Make General Journal Entries/ }).click();
  const journal = page.getByTestId('form-journal');
  const acct = journal.getByRole('combobox', { name: 'Account, line 1' });
  await acct.click();
  await acct.pressSequentially('Office Sup');
  await page.keyboard.press('Tab');
  await journal.getByRole('textbox', { name: 'Debit, line 1' }).fill('25');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await journal.getByRole('textbox', { name: 'Memo, line 1' }).fill('Supplies');
  const acct2 = journal.getByRole('combobox', { name: 'Account, line 2' });
  await acct2.click();
  await expect(journal.getByRole('textbox', { name: 'Credit, line 2' })).toHaveValue('25.00');
  await expect(journal.getByTestId('journal-difference')).toHaveText('Balanced');
  await acct2.pressSequentially('Checking');
  await page.keyboard.press('Tab');
  await journal.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Journal entry .*for \$25\.00 saved/)).toBeVisible();
});

test('a register line edits in place with Ctrl+E; 1-Line mode; Ctrl+Q QuickZooms', async ({ page }) => {
  const checking = '00000000-0000-4000-8000-000000000001';
  await start(page, `/c/00000000-0000-4000-8000-00000000c0de/accounts/${checking}/register`);
  const grid = page.getByTestId('register-grid');
  // This month's rent check: one expense line, so it edits in place (a split opens its form).
  await grid.getByText('Shop rent').last().click();
  await page.keyboard.press('Control+E');
  const editor = grid.locator('[data-editing]');
  await expect(editor).toBeVisible();
  const memo = editor.getByRole('textbox', { name: 'Memo' });
  await memo.fill('edited in the register');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(editor).toBeHidden();
  await expect(grid.getByText('edited in the register')).toBeVisible();
  // 1-Line mode shows the memo on the same row as the date.
  await page.getByRole('button', { name: '1-Line' }).click();
  await expect(grid.locator('[data-selected] [class*="one"]')).toHaveCount(1);
  // Ctrl+Q opens the selected transaction's form.
  await grid.focus();
  await page.keyboard.press('Control+Q');
  await expect(page.getByRole('tab', { name: /Check \d+/ })).toBeVisible();
});

test('reconcile: begin, mark all deposits, the difference moves, discard', async ({ page }) => {
  const checking = '00000000-0000-4000-8000-000000000001';
  await start(page, `/c/00000000-0000-4000-8000-00000000c0de/accounts/${checking}/reconcile`);
  const begin = page.getByTestId('reconcile-begin');
  await expect(begin.getByTestId('beginning-balance')).toBeVisible();
  const ending = begin.getByRole('textbox', { name: 'Ending balance' });
  await ending.fill('5000');
  await page.keyboard.press('Tab');
  await begin.getByRole('button', { name: 'Continue' }).click();
  const rec = page.getByTestId('reconcile');
  await expect(rec.getByTestId('reconcile-payments')).toBeVisible();
  await expect(rec.getByTestId('reconcile-deposits')).toBeVisible();
  const diffBefore = await rec.getByTestId('reconcile-summary').getByLabel('Difference').textContent();
  await rec.getByTestId('reconcile-deposits').getByRole('button', { name: 'Mark All', exact: true }).click();
  await expect(rec.getByTestId('reconcile-deposits').getByRole('checkbox').first()).toBeChecked();
  await expect(rec.getByTestId('reconcile-summary').getByLabel('Difference')).not.toHaveText(diffBefore!);
  await rec.getByRole('button', { name: 'Discard' }).click();
  // The app's own confirm dialog, not the browser's.
  await page.getByRole('dialog', { name: 'Discard this reconciliation?' }).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByTestId('reconcile-begin')).toBeVisible();
});

test('Banking → Reconcile opens Begin Reconciliation on a bank account; its Account field switches', async ({ page }) => {
  await start(page);
  await page.getByRole('menubar').getByText('Banking', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Reconcile/ }).click();
  const begin = page.getByTestId('reconcile-begin');
  await expect(begin.getByTestId('beginning-balance')).toBeVisible();
  const account = begin.getByRole('combobox', { name: 'Account to reconcile' });
  const first = await account.inputValue();
  expect(first).not.toBe('');
  await expect(page.getByRole('tab', { name: `Reconcile ${first}` })).toBeVisible();

  await account.locator('xpath=..').getByRole('button', { name: 'Show list' }).click();
  const other = page.locator('[role=option]:not([data-selected]):not([data-inactive])').first();
  const otherName = (await other.locator('span').first().textContent())!.trim();
  await other.click();
  await expect(page.getByRole('tab', { name: `Reconcile ${otherName}` })).toBeVisible();
  await expect(page.getByTestId('reconcile-begin').getByRole('combobox', { name: 'Account to reconcile' })).toHaveValue(otherName);
  await expect(page.getByRole('tab', { name: `Reconcile ${first}` })).toHaveCount(0);
});

test('bank feeds: review a download, match it to its register twin, add another from its rule', async ({ page }) => {
  await start(page);
  await page.getByRole('menubar').getByText('Banking', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Bank Feeds/ }).click();
  const feeds = page.getByTestId('bank-feeds');
  await expect(feeds.getByTestId('feed-account-row').first()).toBeVisible();
  await feeds.getByRole('button', { name: 'Review' }).first().click();
  const rows = feeds.getByTestId('feed-row');
  await expect(rows.first()).toBeVisible();
  // A download that mirrors a register check (it carries the check number) has a likely match.
  const twin = rows.filter({ hasText: /CHECK \d+/ }).first();
  await twin.getByRole('button', { name: 'Match' }).click();
  const dialog = page.getByRole('dialog', { name: /Match to a transaction/ });
  await expect(dialog.getByTestId('feed-candidate').first()).toHaveAttribute('data-strong', 'true');
  await dialog.getByRole('button', { name: 'Match', exact: true }).first().click();
  await expect(page.getByText(/Matched to /)).toBeVisible();
  // The bank fee: its rule suggests the account; Add previews the postings and writes it.
  const fee = rows.filter({ hasText: 'MONTHLY SERVICE FEE' }).first();
  await fee.getByRole('button', { name: 'Add', exact: true }).click();
  const editor = feeds.getByTestId('feed-add-row');
  await expect(editor.getByRole('combobox', { name: 'Account' })).toHaveValue('Bank Service Charges');
  await editor.getByRole('button', { name: 'Preview' }).click();
  await expect(editor.getByRole('cell', { name: 'Bank Service Charges' })).toBeVisible();
  await editor.getByRole('button', { name: 'Add to register' }).click();
  await expect(page.getByText(/Added as Check/)).toBeVisible();
  // Rules are listed in order with their actions.
  await feeds.getByRole('tab', { name: 'Rules' }).click();
  await expect(feeds.getByTestId('feed-rule').first()).toContainText('Pacific Power');
});

test('saving an empty check shows the problem inline', async ({ page }) => {
  await start(page, '/c/00000000-0000-4000-8000-00000000c0de/checks/new');
  const form = page.getByTestId('write-checks');
  await form.getByRole('button', { name: /Save & Close/ }).click();
  await expect(form.getByRole('alert')).toContainText('Enter at least one expense or item line.');
});

test('QuickFill and the palette match any colon level', async ({ page }) => {
  await start(page);
  await page.keyboard.press('Control+K');
  await expect(page.getByPlaceholder(/Go to a form/)).toBeFocused();
  await page.keyboard.type('mat');
  await expect(page.getByText('Cost of Goods Sold:Materials')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('the shortcut overlay lists the browser keys', async ({ page }) => {
  await start(page);
  await page.locator('body').click();
  await page.keyboard.press('Shift+?');
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('row', { name: /Write Checks/ })).toContainText('Alt+Shift+W');
  await expect(dialog.getByText('Date fields')).toBeVisible();
});

test('windows stay open as tabs and Ctrl+F6 cycles them, keeping unsaved edits', async ({ page }) => {
  await start(page);
  await page.keyboard.press('Alt+Shift+W');
  const memo = page.getByTestId('write-checks').getByRole('textbox', { name: 'Memo', exact: true });
  await memo.fill('half-written');
  await page.locator('body').click();
  await page.getByRole('menubar').getByText('Lists', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Chart of Accounts/ }).click();
  await expect(page.getByTestId('chart-of-accounts')).toBeVisible();
  await expect(page.getByRole('tab', { name: /Write Checks/ })).toBeVisible();
  await page.keyboard.press('Control+F6'); // wraps to Home
  await page.keyboard.press('Control+F6'); // Write Checks
  await expect(memo).toBeVisible();
  await expect(memo).toHaveValue('half-written');
  // The tab, the browser's title and the Window menu follow the windows.
  await expect(page.getByRole('tab', { name: /Write Checks/ }).locator('..').getByLabel('Unsaved changes')).toHaveCount(1);
  await expect(page).toHaveTitle(/^Write Checks · /);
  await page.getByRole('menubar').getByText('Window', { exact: true }).click();
  const list = page.getByRole('menu');
  await expect(list.getByRole('menuitem', { name: /Write Checks •/ })).toBeVisible();
  await expect(list.getByRole('menuitem', { name: /Chart of Accounts/ })).toBeVisible();
  await list.getByRole('menuitem', { name: /Chart of Accounts/ }).click();
  await expect(page.getByTestId('chart-of-accounts')).toBeVisible();
  await expect(page).toHaveTitle(/^Chart of Accounts · /);
});

test('View → Multiple Windows: frames move, tile, minimize and maximize; switching views keeps unsaved edits', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page);
  await page.keyboard.press('Alt+Shift+W');
  const memo = page.getByTestId('write-checks').getByRole('textbox', { name: 'Memo', exact: true });
  await memo.fill('half-written');
  await page.locator('body').click();

  await page.getByRole('menubar').getByText('View', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Multiple Windows' }).click();
  await expect(page.getByRole('tablist', { name: 'Open windows' })).toHaveCount(0);
  await expect(memo).toHaveValue('half-written'); // the window wasn't remounted
  await page.getByRole('menubar').getByText('Lists', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Chart of Accounts/ }).click();

  const checks = page.getByRole('group', { name: /Write Checks/ });
  const accounts = page.getByRole('group', { name: 'Chart of Accounts' });
  const home = page.getByRole('group', { name: 'Home' });
  for (const f of [checks, accounts, home]) await expect(f).toBeVisible();
  await expect(accounts).toHaveAttribute('data-active', 'true');

  // A press anywhere in a frame brings it forward; dragging its title bar moves it.
  const bar = checks.locator('[class*="frameBar"]');
  await bar.click({ position: { x: 120, y: 12 } });
  await expect(checks).toHaveAttribute('data-active', 'true');
  await expect(page).toHaveTitle(/^Write Checks · /);
  const before = (await checks.boundingBox())!;
  await page.mouse.move(before.x + 120, before.y + 12);
  await page.mouse.down();
  await page.mouse.move(before.x + 220, before.y + 72, { steps: 5 });
  await page.mouse.up();
  const after = (await checks.boundingBox())!;
  expect(Math.round(after.x - before.x)).toBe(100);
  expect(Math.round(after.y - before.y)).toBe(60);

  // Window → Tile Vertically: side by side, none overlapping.
  await page.getByRole('menubar').getByText('Window', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Tile Vertically' }).click();
  const boxes = await Promise.all([home, checks, accounts].map(async (f) => (await f.boundingBox())!));
  boxes.sort((a, b) => a.x - b.x);
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.x).toBeGreaterThanOrEqual(boxes[i - 1]!.x + boxes[i - 1]!.width - 1);
  await page.screenshot({ path: test.info().outputPath('multiple-windows-tiled.png') });
  // A third of the screen: Home's workflow wraps rather than clipping, and the check's
  // address runs the face's full width.
  const clipped = await home.locator('section[class*="lane"]').evaluateAll((lanes) => lanes.filter((l) => [...l.querySelectorAll('*')].some((e) => e.getBoundingClientRect().right > l.getBoundingClientRect().right + 1)).map((l) => l.getAttribute('aria-label')));
  expect(clipped).toEqual([]);
  const face = (await checks.locator('[class*="checkFace"]').boundingBox())!;
  const address = (await checks.getByRole('textbox', { name: 'Address' }).boundingBox())!;
  expect(address.width).toBeGreaterThan(face.width * 0.8);
  // The Chart of Accounts' tools wrap instead of crushing its search box.
  expect((await accounts.getByRole('textbox', { name: 'Find an account' }).boundingBox())!.width).toBeGreaterThan(200);

  // Minimize to the bar along the bottom, and back.
  await accounts.getByRole('button', { name: 'Minimize Chart of Accounts' }).click();
  await expect(accounts).toBeHidden();
  await page.getByRole('toolbar', { name: 'Minimized windows' }).getByRole('button', { name: 'Restore Chart of Accounts' }).click();
  await expect(accounts).toBeVisible();
  await expect(accounts).toHaveAttribute('data-active', 'true');

  // Maximize fills the workspace; Restore puts it back.
  await checks.getByRole('button', { name: /Maximize Write Checks/ }).click();
  await expect(checks).toHaveAttribute('data-maximized', 'true');
  await checks.getByRole('button', { name: /Restore Write Checks/ }).click();
  await expect(checks).not.toHaveAttribute('data-maximized');

  // Back to One Window: the tabs return and the check still has its memo.
  await page.getByRole('menubar').getByText('View', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'One Window' }).click();
  await expect(page.getByRole('tablist', { name: 'Open windows' })).toBeVisible();
  await page.getByRole('tab', { name: /Write Checks/ }).click();
  await expect(memo).toHaveValue('half-written');
});

test('Pop Out Window moves a window into a window of its own, but not one with unsaved changes', async ({ page, context }) => {
  await start(page);
  // Unsaved changes stay where they are.
  await page.keyboard.press('Alt+Shift+W');
  await page.getByTestId('write-checks').getByRole('textbox', { name: 'Memo', exact: true }).fill('half-written');
  await page.locator('body').click();
  await page.getByRole('menubar').getByText('Window', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Pop Out Window' }).click();
  await expect(page.getByText('This window has unsaved changes. Save or discard them, then pop it out.')).toBeVisible();
  await expect(page.getByRole('tab', { name: /Write Checks/ })).toBeVisible();

  // A saved window pops out: a new window (a tab here) opens at its place, still in fixture mode, and it leaves this one.
  await page.getByRole('menubar').getByText('Lists', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Chart of Accounts/ }).click();
  await expect(page.getByTestId('chart-of-accounts')).toBeVisible();
  await page.getByRole('menubar').getByText('Window', { exact: true }).click();
  const [popped] = await Promise.all([context.waitForEvent('page'), page.getByRole('menuitem', { name: 'Pop Out Window' }).click()]);
  await popped.waitForLoadState();
  expect(new URL(popped.url()).pathname).toMatch(/\/accounts$/);
  expect(new URL(popped.url()).searchParams.get('fixtures')).toBe('1');
  await expect(popped.getByTestId('chart-of-accounts')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Chart of Accounts' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /Write Checks/ })).toBeVisible();
});

test('the preview pane shows the selected account, register line or found transaction beside the tabs, and hides', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page);
  const pane = page.getByRole('complementary', { name: 'Preview' });
  // Home offers no preview: no pane.
  await expect(pane).toHaveCount(0);

  await page.getByRole('menubar').getByText('Lists', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Chart of Accounts/ }).click();
  await expect(pane).toBeVisible();
  await expect(pane.getByText('Checking', { exact: true })).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Register' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(pane.getByText('Petty Cash', { exact: true })).toBeVisible();

  // A register line: its transaction.
  const checking = '00000000-0000-4000-8000-000000000001';
  await page.goto(`/c/00000000-0000-4000-8000-00000000c0de/accounts/${checking}/register?fixtures=1&latency=0&keymap=browser`);
  await page.getByTestId('register-grid').getByText('Shop rent').last().click();
  await expect(pane.getByText('Check', { exact: true })).toBeVisible();
  await expect(pane.getByText('Shop rent')).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Open' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('preview-pane-register.png') });

  // Hidden from its close button; View → Preview Pane brings it back.
  await pane.getByRole('button', { name: 'Hide the preview pane' }).click();
  await expect(pane).toHaveCount(0);
  await page.getByRole('menubar').getByText('View', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Preview Pane' }).click();
  await expect(pane).toBeVisible();

  // A form offers none.
  await page.keyboard.press('Alt+Shift+W');
  await expect(page.getByTestId('write-checks')).toBeVisible();
  await expect(pane).toHaveCount(0);

  // Find: a click previews the transaction; Enter opens it.
  await page.goto('/c/00000000-0000-4000-8000-00000000c0de/find?fixtures=1&latency=0&keymap=browser');
  await page.getByRole('textbox', { name: 'Memo, number or name contains' }).fill('Shop rent');
  const found = page.getByRole('grid', { name: 'Transactions found' });
  await found.getByText('Shop rent').first().click();
  await expect(pane.getByText('Shop rent')).toBeVisible();
  await expect(page).not.toHaveURL(/\/txns\//);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/txns\//);
});

test('a report collapses and drills down to account detail, then a transaction', async ({ page }) => {
  await start(page, '/c/00000000-0000-4000-8000-00000000c0de/reports/ProfitAndLoss');
  const report = page.getByTestId('report-window');
  await report.getByRole('combobox', { name: 'Dates' }).click();
  await page.getByRole('option', { name: 'This Fiscal Year-to-date' }).click();
  // The month-to-date report stays on screen while the year-to-date one loads; wait for the new
  // period, or the collapse below lands on rows that are about to be replaced (which resets it).
  await expect(page).toHaveURL(/dates=ThisFiscalYearToDate/);
  await expect(report).toHaveAttribute('aria-busy', 'false');
  await expect(report.getByText(/^January 1 through /)).toBeVisible();
  const grid = report.getByTestId('report-grid');
  await expect(grid.getByText('Gross Profit')).toBeVisible();
  await grid.focus();
  await page.keyboard.press('End'); // the virtualized grid renders the bottom on demand
  await expect(grid.getByText('Net Income', { exact: true })).toBeVisible();
  await page.keyboard.press('Home');
  await grid.getByRole('button', { name: 'Collapse Income' }).click();
  await expect(grid.getByText('Total Income')).toBeHidden();
  await grid.getByRole('button', { name: 'Expand Income' }).click();
  // Options: monthly columns add a TOTAL column; % of income adds percent columns.
  await report.getByRole('combobox', { name: 'Columns' }).click();
  await page.getByRole('option', { name: 'Month' }).click();
  await expect(grid.getByRole('columnheader', { name: 'TOTAL' })).toBeVisible();
  await report.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('checkbox', { name: '% of income' }).click();
  await expect(grid.getByRole('columnheader', { name: '% of Income' }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await grid.getByText('Design Services', { exact: true }).dblclick();
  await expect(page.getByRole('tab', { name: /Transaction Detail by Account: Design Services/ })).toBeVisible();
  const detail = page.locator('[data-window^="report:TransactionDetailByAccount"]').getByTestId('report-grid');
  await detail.getByRole('row').nth(2).dblclick();
  await expect(page.getByRole('tab', { name: /Invoice/ })).toBeVisible();
});

test('the Report Center lists QBD categories; memorizing a report keeps it', async ({ page }) => {
  await start(page, '/c/00000000-0000-4000-8000-00000000c0de/reports');
  const center = page.getByTestId('report-center');
  for (const c of ['Company & Financial', 'Customers & Receivables', 'Vendors & Payables', 'Banking', 'Accountant & Taxes', 'Lists']) {
    await expect(center.getByRole('navigation', { name: 'Report categories' }).getByText(c, { exact: true })).toBeVisible();
    await expect(center.getByRole('heading', { name: c, exact: true })).toBeVisible();
  }
  await center.getByRole('button', { name: 'Balance Sheet', exact: true }).click();
  const report = page.getByTestId('report-window');
  await expect(report.getByTestId('report-grid').getByText('TOTAL ASSETS')).toBeVisible();
  await expect(report.getByRole('textbox', { name: 'As of' })).toBeVisible();
  await report.getByRole('button', { name: 'Memorize report' }).click();
  const dialog = page.getByRole('dialog', { name: 'Memorize Report' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Month-end balance sheet');
  await dialog.getByRole('button', { name: 'Memorize' }).click();
  await expect(page.getByRole('tab', { name: 'Month-end balance sheet' })).toBeVisible();
  await page.getByRole('tab', { name: 'Report Center' }).click();
  await expect(center.getByRole('heading', { name: 'Memorized', exact: true })).toBeVisible();
  await expect(center.getByRole('button', { name: 'Month-end balance sheet', exact: true })).toBeVisible();
});

test('a report exports: the menu offers Excel, PDF and CSV; the PDF comes on the chosen paper and Ctrl+E repeats it', async ({ page }) => {
  await start(page, '/c/00000000-0000-4000-8000-00000000c0de/reports/BalanceSheet');
  const report = page.getByTestId('report-window');
  await expect(report.getByTestId('report-grid').getByText('TOTAL ASSETS')).toBeVisible();
  await report.getByRole('button', { name: 'Export' }).click();
  const menu = page.getByRole('menu');
  for (const f of ['Excel workbook (.xlsx)', 'PDF (.pdf)', 'CSV (.csv)']) await expect(menu.getByRole('menuitem', { name: f })).toBeVisible();
  // CSV is the default to begin with: Ctrl+E's hint sits on it.
  await expect(menu.getByRole('menuitem', { name: 'CSV (.csv)' })).toContainText('Ctrl+E');
  await menu.getByRole('menuitem', { name: 'A4' }).click(); // the paper choice keeps the menu open
  await expect(menu).toBeVisible();
  // Esc with the focus inside the menu closes the menu, not the window.
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(report).toBeVisible();
  await report.getByRole('button', { name: 'Export' }).click();
  const pdf = page.waitForEvent('download');
  await menu.getByRole('menuitem', { name: 'PDF (.pdf)' }).click();
  const download = await pdf;
  expect(download.suggestedFilename()).toBe('Balance Sheet.pdf');
  const bytes = readFileSync((await download.path())!, 'latin1');
  expect(bytes.startsWith('%PDF-')).toBe(true);
  expect(bytes).toContain('/MediaBox [0 0 595 842]'); // A4
  // Ctrl+E repeats the last pick.
  const again = page.waitForEvent('download');
  await page.keyboard.press('Control+E');
  expect((await again).suggestedFilename()).toBe('Balance Sheet.pdf');
  await report.getByRole('button', { name: 'Export' }).click();
  await expect(page.getByRole('menuitem', { name: 'PDF (.pdf)' })).toContainText('Ctrl+E');
  await page.keyboard.press('Escape');
  // Print's dropdown offers Save as PDF on the remembered paper.
  await report.getByRole('button', { name: 'Print menu' }).click();
  await expect(page.getByRole('menuitem', { name: 'Save as PDF (A4)' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test("someone else's save shows a banner, and saving over it asks", async ({ page }) => {
  await start(page);
  // Open the first rent check from the Checking register.
  const txnId = await page.evaluate(async () => {
    const lb = (window as unknown as { __librebooks: { txns(co: string, q: object): Promise<Array<{ id: string; txn_type: string; entity_name: string | null }>> } }).__librebooks;
    const list = await lb.txns('00000000-0000-4000-8000-00000000c0de', { types: ['Check'] });
    return list.find((t) => t.entity_name === 'Main Street Properties')!.id;
  });
  await page.goto(`/c/00000000-0000-4000-8000-00000000c0de/txns/${txnId}`);
  const form = page.getByTestId('write-checks');
  const memo = form.getByRole('textbox', { name: 'Memo', exact: true });
  await memo.fill('my edit');
  await page.evaluate((id) => (window as unknown as { __librebooks: { simulateRemoteEdit(id: string): boolean } }).__librebooks.simulateRemoteEdit(id), txnId);
  await expect(page.getByText('Someone else just saved a change to this transaction.')).toBeVisible();
  await form.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByRole('dialog', { name: 'Someone else changed this' })).toBeVisible();
  await page.getByRole('button', { name: 'Save mine anyway' }).click();
  await expect(page.getByText(/saved\./)).toBeVisible();
});

const CO = '/c/00000000-0000-4000-8000-00000000c0de';

test('enrolment links: mint one, shown once as text and a QR code', async ({ page }) => {
  await start(page, `${CO}/admin/enrollments`);
  const win = page.getByTestId('enrollments');
  await expect(win.getByTestId('enrollment-row')).toHaveCount(1);
  await win.getByRole('button', { name: 'New link' }).click();
  const dialog = page.getByRole('dialog', { name: 'New enrolment link' });
  await dialog.getByRole('textbox', { name: 'Their name' }).fill('Pat Quinn');
  await dialog.getByRole('button', { name: 'Mint link' }).click();
  const minted = page.getByTestId('minted-link');
  await expect(minted.getByRole('img', { name: 'Enrolment link as a QR code' })).toBeVisible();
  await expect(minted.getByRole('textbox', { name: 'Enrolment link' })).toHaveValue(/\/enroll#token=/);
  await minted.getByRole('button', { name: 'Done' }).click();
  await expect(win.getByTestId('enrollment-row')).toHaveCount(2);
  await expect(win.getByText('Pat Quinn')).toBeVisible();
});

test('users: change a role from the detail drawer; you cannot demote yourself', async ({ page }) => {
  await start(page, `${CO}/admin/users`);
  const win = page.getByTestId('users');
  await win.getByRole('row', { name: /Maya Okafor/ }).click();
  const detail = page.getByTestId('user-detail');
  await detail.getByRole('combobox', { name: 'Server role' }).click();
  await page.getByRole('option', { name: 'Admin' }).click();
  await detail.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Maya Okafor saved.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(win.getByRole('row', { name: /Maya Okafor, Admin/ })).toBeVisible();
  await win.getByRole('row', { name: /Demo User/ }).click();
  await expect(page.getByTestId('user-detail').getByRole('combobox', { name: 'Server role' })).toBeDisabled();
});

test('server settings: a write-only secret, and the update that is available', async ({ page }) => {
  await start(page, `${CO}/admin/server`);
  const win = page.getByTestId('server-settings');
  await win.getByRole('tab', { name: 'Secrets' }).click();
  await expect(win.getByTestId('secret-row')).toHaveCount(1);
  await win.getByRole('textbox', { name: 'Name' }).fill('s3-secret-key');
  await win.getByLabel('Value').fill('hunter2');
  await win.getByRole('button', { name: 'Add secret' }).click();
  await expect(win.getByTestId('secret-row')).toHaveCount(2);
  await expect(win.getByText('hunter2')).toHaveCount(0);
  await win.getByRole('tab', { name: 'Updates' }).click();
  await expect(win.getByTestId('update-available')).toContainText('0.4.2');
  await win.getByRole('tab', { name: 'Tunnel' }).click();
  await expect(win.getByTestId('tunnel-state')).toHaveText('stopped');
});

test('closing date: set it from Company, then an old transaction refuses to save', async ({ page }) => {
  await start(page, `${CO}/company`);
  const card = page.getByTestId('closing-date');
  await card.getByRole('textbox', { name: 'Closing date' }).fill('12/31/2025');
  await page.keyboard.press('Tab');
  await card.getByRole('button', { name: 'Set' }).click();
  await expect(card.getByText(/closed through 12\/31\/2025/)).toBeVisible();
  // The opening journal entry is dated well inside the closed period.
  const txnId = await page.evaluate(async () => {
    const lb = (window as unknown as { __librebooks: { txns(co: string, q: object): Promise<Array<{ id: string; date: string }>> } }).__librebooks;
    const list = await lb.txns('00000000-0000-4000-8000-00000000c0de', { types: ['Check'] });
    return [...list].sort((a, b) => a.date.localeCompare(b.date))[0]!.id;
  });
  // Open the transaction window in-app (a reload would reset the fixture books).
  await page.evaluate((id) => history.pushState(null, '', `/c/00000000-0000-4000-8000-00000000c0de/txns/${id}`), txnId);
  await page.evaluate(() => dispatchEvent(new PopStateEvent('popstate')));
  const form = page.getByTestId('write-checks');
  await form.getByRole('textbox', { name: 'Memo', exact: true }).fill('late edit');
  await form.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/books are closed through/)).toBeVisible();
});

test('memorize a check with Ctrl+M, find it on the Memorized Transaction List, enter it now', async ({ page }) => {
  await start(page);
  await page.keyboard.press('Alt+Shift+W');
  const form = page.getByTestId('write-checks');
  const payee = form.getByRole('combobox', { name: 'Payee' });
  await payee.pressSequentially('Office D');
  await page.keyboard.press('Tab');
  const amount = form.getByRole('textbox', { name: 'Check amount' });
  await amount.fill('125');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Control+M');
  const dialog = page.getByRole('dialog', { name: 'Memorize Transaction' });
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Office Depot');
  await dialog.getByRole('button', { name: 'Memorize' }).click();
  await expect(page.getByText('Memorized "Office Depot".')).toBeVisible();
  await page.keyboard.press('Alt+Shift+T');
  const list = page.getByTestId('memorized-list');
  const row = list.getByTestId('memorized-row').filter({ hasText: 'Office Depot' });
  await expect(row).toBeVisible();
  await expect(row).toContainText('125.00');
  await row.getByRole('button', { name: 'Enter now' }).click();
  const entered = page.getByTestId('write-checks').last();
  await expect(entered.getByRole('combobox', { name: 'Payee' })).toHaveValue('Office Depot');
  await expect(entered.getByRole('textbox', { name: 'Check amount' })).toHaveValue('125.00');
});

test('attachments: upload to the inbox, then attach to a transaction', async ({ page }) => {
  await start(page, `${CO}/attachments`);
  const win = page.getByTestId('attachments');
  await expect(win.getByTestId('attachment-row')).toHaveCount(2);
  await win.locator('input[type=file]:not([aria-label])').setInputFiles({ name: 'receipt.txt', mimeType: 'text/plain', buffer: Buffer.from('Lumber $54.00') });
  // Notifications render in their own corner, outside the window.
  await expect(page.getByText('Added receipt.txt to the inbox.')).toBeVisible();
  await expect(win.getByTestId('attachment-row')).toHaveCount(3);
  await win.getByTestId('attachment-row').filter({ hasText: 'receipt.txt' }).getByRole('button', { name: 'Attach to…' }).click();
  const dialog = page.getByRole('dialog', { name: /Attach "receipt.txt"/ });
  await dialog.getByRole('textbox', { name: 'Find a transaction' }).fill('Office Depot');
  await expect(dialog.getByTestId('attach-target').first()).toContainText('Office Depot');
  await dialog.getByTestId('attach-target').first().click();
  await expect(page.getByText('Attached.')).toBeVisible();
  await expect(win.getByTestId('attachment-row')).toHaveCount(2);
  // The Attached tab lists what has found its record, with a way into it.
  await win.getByRole('tab', { name: 'Attached' }).click();
  await expect(win.getByTestId('attachment-row')).toHaveCount(1);
  await expect(win.getByTestId('attachment-row')).toContainText('receipt.txt');
  await expect(win.getByRole('button', { name: 'Open transaction' })).toBeVisible();
  await win.getByRole('button', { name: 'Detach' }).click();
  await expect(page.getByText('Moved back to the inbox.')).toBeVisible();
  await expect(win.getByTestId('attachment-row')).toHaveCount(0);
  await win.getByRole('tab', { name: 'Inbox' }).click();
  await expect(win.getByTestId('attachment-row')).toHaveCount(3);
  // Any record kind: attach the same file to a vendor, then follow it into the vendor's editor and back with its paperclip.
  await win.getByTestId('attachment-row').filter({ hasText: 'receipt.txt' }).getByRole('button', { name: 'Attach to…' }).click();
  const toName = page.getByRole('dialog', { name: /Attach "receipt.txt"/ });
  await toName.getByText('Name', { exact: true }).click();
  const who = toName.getByRole('combobox', { name: 'Attach to name' });
  await who.pressSequentially('Office D');
  await page.keyboard.press('Tab');
  await expect(who).toHaveValue('Office Depot');
  await toName.getByRole('button', { name: 'Attach', exact: true }).click();
  await expect(page.getByText('Attached.').last()).toBeVisible();
  await win.getByRole('tab', { name: 'Attached' }).click();
  await win.getByRole('button', { name: 'Open name: Office Depot' }).click();
  await expect(page.getByRole('tab', { name: 'Edit Vendor: Office Depot' })).toBeVisible();
  await page.getByTestId('record-vendor').getByRole('button', { name: 'Attach' }).click();
  await expect(page.getByRole('tab', { name: 'Attachments: Office Depot' })).toBeVisible();
  const mine = page.locator('[data-window^="attachments:entity:"]');
  await expect(mine.getByText('On this name')).toBeVisible();
  await expect(mine.getByTestId('attachment-row').filter({ hasText: 'receipt.txt' }).first()).toBeVisible();
});

test('the Customer Center shows Balance and Balance Total: a job carries its invoice, the customer rolls it up', async ({ page }) => {
  await start(page, `${CO}/customers`);
  const list = page.getByRole('grid', { name: 'Customer list' });
  await expect(list.getByRole('columnheader', { name: 'Balance', exact: true })).toBeVisible();
  await expect(list.getByRole('columnheader', { name: 'Balance Total' })).toBeVisible();
  const cells = (name: string) => list.getByRole('row').filter({ has: page.getByRole('gridcell', { name, exact: true }) }).getByRole('gridcell');
  // Thompson Dental has no invoices of its own; its Reception Desk job has an open one.
  await expect(cells('Thompson Dental').nth(1)).toHaveText('');
  const total = await cells('Thompson Dental').nth(2).innerText();
  expect(total).toMatch(/\d/);
  await expect(cells('Reception Desk').nth(1)).toHaveText(total);
  await expect(cells('Reception Desk').nth(2)).toHaveText(total);
  await list.getByRole('gridcell', { name: 'Thompson Dental', exact: true }).click();
  const card = page.getByTestId('name-balance');
  await expect(card).toContainText('$0.00');
  await expect(card).toContainText(total);
  await expect(card).toContainText('with jobs');
});

test('a customer is created and edited in its own window from the Customer Center', async ({ page }) => {
  await start(page, `${CO}/customers`);
  await page.getByRole('button', { name: 'New Customer' }).click();
  const editor = page.getByTestId('record-customer');
  await expect(editor).toBeVisible();
  await expect(page.getByRole('tab', { name: 'New Customer' })).toBeVisible();
  const name = editor.getByRole('textbox', { name: 'Customer name' });
  await expect(name).toBeFocused();
  await name.fill('Pine Ridge Cabinets');
  // Enter moves on to the next field, as in QBD's dialogs.
  await page.keyboard.press('Enter');
  await expect(editor.getByRole('combobox', { name: 'Job of' })).toBeFocused();
  await editor.getByRole('textbox', { name: 'Company name' }).fill('Pine Ridge Cabinets LLC');
  await editor.getByRole('tab', { name: 'Payment Settings' }).click();
  await editor.getByRole('combobox', { name: 'Payment terms' }).click();
  await page.getByRole('option', { name: 'Net 15' }).click();
  await page.keyboard.press('Alt+A'); // Save & Close
  await expect(page.getByText('Customer "Pine Ridge Cabinets" saved.')).toBeVisible();
  await expect(editor).toBeHidden();
  // Back in the Customer Center: the new name is there; Ctrl+E edits it.
  await page.getByRole('textbox', { name: 'Find a customer' }).fill('Pine Ridge');
  const center = page.getByTestId('center-customers');
  await expect(center.getByRole('heading', { name: 'Pine Ridge Cabinets' })).toBeVisible();
  await expect(center.getByText('Pine Ridge Cabinets LLC')).toBeVisible();
  await page.keyboard.press('Control+E');
  await expect(page.getByRole('tab', { name: 'Edit Customer: Pine Ridge Cabinets' })).toBeVisible();
  const edit = page.getByTestId('record-customer');
  await edit.getByRole('textbox', { name: 'Main phone' }).fill('(555) 010-2020');
  await edit.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText('Customer "Pine Ridge Cabinets" saved.').last()).toBeVisible();
  await expect(center.getByText('(555) 010-2020')).toBeVisible();
  // Add Job opens a job editor under this customer.
  await center.getByRole('button', { name: 'Add job' }).click();
  const job = page.getByTestId('record-customer');
  await expect(job.getByRole('combobox', { name: 'Job of' })).toHaveValue('Pine Ridge Cabinets');
  await expect(page.getByRole('tab', { name: 'New Job' })).toBeVisible();
});

test('an item is created and edited from the Item List; a bad field is refused inline', async ({ page }) => {
  await start(page, `${CO}/lists/items`);
  const list = page.getByTestId('item-list');
  await expect(list).toBeVisible();
  await page.keyboard.press('Alt+Shift+N'); // browser keymap: New
  const editor = page.getByTestId('record-item');
  await expect(editor).toBeVisible();
  await editor.getByRole('combobox', { name: 'Item type' }).click();
  await page.getByRole('option', { name: 'Non-inventory Part' }).click();
  await editor.getByRole('textbox', { name: 'Item name' }).fill('Cherry Board Foot');
  await editor.getByRole('textbox', { name: 'Sales price' }).fill('twelve');
  await editor.getByRole('button', { name: /Save & Close/ }).click();
  await expect(editor.getByText('Not a number')).toBeVisible();
  await expect(editor.getByText('Choose an account.')).toBeVisible();
  await editor.getByRole('textbox', { name: 'Sales price' }).fill('12.50');
  const account = editor.getByRole('combobox', { name: 'Account' });
  await account.click();
  await account.pressSequentially('Design');
  await page.keyboard.press('Tab');
  await expect(account).toHaveValue('Design Services');
  await editor.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText('Item "Cherry Board Foot" saved.')).toBeVisible();
  // The list has it; Ctrl+E opens the editor on it.
  await list.getByRole('textbox', { name: 'Find' }).fill('Cherry');
  await expect(list.getByText('Cherry Board Foot')).toBeVisible();
  await list.getByText('Cherry Board Foot').click();
  await page.keyboard.press('Control+E');
  await expect(page.getByRole('tab', { name: 'Edit Item: Cherry Board Foot' })).toBeVisible();
  const edit = page.getByTestId('record-item');
  await expect(edit.getByRole('combobox', { name: 'Item type' })).toBeDisabled();
  await edit.getByRole('textbox', { name: 'Description' }).fill('Cherry lumber, per board foot');
  await page.keyboard.press('Alt+A');
  await expect(page.getByText('Item "Cherry Board Foot" saved.').last()).toBeVisible();
  await expect(list.getByText('Cherry lumber, per board foot')).toBeVisible();
});

test('a new bank account opens with its balance in one request; a new inventory part opens with its quantity', async ({ page }) => {
  await start(page, `${CO}/accounts`);
  const chart = page.getByTestId('chart-of-accounts');
  await expect(chart).toBeVisible();
  const openingEntries = () =>
    page.evaluate(async () => {
      const lb = (window as unknown as { __librebooks: { txns(co: string, q: object): Promise<Array<{ memo: string | null }>> } }).__librebooks;
      return (await lb.txns('00000000-0000-4000-8000-00000000c0de', { types: ['JournalEntry'] })).filter((t) => t.memo === 'Opening Balance').length;
    });
  const before = await openingEntries();
  await page.keyboard.press('Alt+Shift+N'); // browser keymap: New
  const editor = page.getByTestId('record-account');
  await expect(editor).toBeVisible();
  await editor.getByRole('combobox', { name: 'Account type' }).click();
  await page.getByRole('option', { name: 'Bank', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Account name' }).fill('Money Market');
  await editor.getByRole('textbox', { name: 'Opening balance', exact: true }).fill('1500'); // not its "as of" date
  await editor.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText('Account "Money Market" saved.')).toBeVisible();
  // The balance is there as soon as the account is: the server posted the entry in the same write.
  await expect(chart.getByRole('row').filter({ hasText: 'Money Market' })).toContainText('1,500.00');
  expect(await openingEntries()).toBe(before + 1);
  // An inventory part: On hand, Total value and as of ride with the create; the toast says what the store now holds.
  await page.getByRole('menubar').getByText('Lists', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Item List', exact: true }).click();
  await expect(page.getByTestId('item-list')).toBeVisible();
  await page.keyboard.press('Alt+Shift+N');
  const item = page.getByTestId('record-item');
  await expect(item).toBeVisible();
  await item.getByRole('combobox', { name: 'Item type' }).click();
  await page.getByRole('option', { name: 'Inventory Part', exact: true }).click(); // not "Non-inventory Part"
  await item.getByRole('textbox', { name: 'Item name' }).fill('Walnut Slab');
  const pick = async (name: string, typed: string, expected: string) => {
    const field = item.getByRole('combobox', { name });
    await field.click();
    await field.pressSequentially(typed);
    await page.keyboard.press('Tab');
    await expect(field).toHaveValue(expected);
  };
  await pick('COGS account', 'Cost of Goods Sold', 'Cost of Goods Sold');
  await pick('Income account', 'Design', 'Design Services');
  await pick('Asset account', 'Inventory', 'Inventory Asset');
  await item.getByRole('textbox', { name: 'On hand', exact: true }).fill('12');
  await item.getByRole('textbox', { name: 'Total value' }).fill('300');
  await item.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText('Item "Walnut Slab" saved; 12 on hand.')).toBeVisible();
});

test('deleting an account in use is refused with the reason; terms are edited in their window', async ({ page }) => {
  await start(page, `${CO}/accounts`);
  const chart = page.getByTestId('chart-of-accounts');
  await chart.getByRole('textbox', { name: 'Find an account' }).fill('Checking');
  await page.keyboard.press('Control+E');
  const editor = page.getByTestId('record-account');
  await expect(page.getByRole('tab', { name: 'Edit Account: Checking' })).toBeVisible();
  await editor.getByRole('button', { name: /Delete/ }).click();
  await page.getByRole('dialog', { name: 'Delete this account?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(editor.getByRole('alert')).toContainText('make it inactive instead');
  await page.keyboard.press('Escape');
  // Terms: date-driven fields appear with the kind.
  await page.getByRole('menubar').getByText('Lists', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Customer & Vendor Profile Lists' }).hover();
  await page.getByRole('menuitem', { name: /Terms List/ }).click();
  const terms = page.getByTestId('terms-list');
  await expect(terms.getByText('2% if paid in 10 days')).toBeVisible();
  await terms.getByRole('button', { name: 'New' }).click();
  const t = page.getByTestId('record-terms');
  await t.getByRole('textbox', { name: 'Terms name' }).fill('1st of month');
  await t.getByText('Date driven', { exact: true }).click();
  await expect(t.getByRole('textbox', { name: 'Net due before the (day of month)' })).toHaveValue('1');
  await t.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText('Terms "1st of month" saved.')).toBeVisible();
  await expect(terms.getByText('Due on the 1st')).toBeVisible();
});

test('the company picker: a new company from its information, and a .lbk file, each opens as a new company', async ({ page }) => {
  // `/companies` shows the list even when the one company would open by itself.
  await page.goto('/companies?fixtures=1&latency=0&keymap=browser');
  const picker = page.getByTestId('company-picker');
  await expect(picker.getByRole('button', { name: 'Juniper Hill Woodworks', exact: true })).toBeVisible();
  await picker.getByRole('button', { name: 'New company…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New company' });
  await expect(dialog.getByRole('button', { name: 'Create company' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Company name' }).fill('Second Shop');
  await dialog.getByRole('combobox', { name: 'Fiscal year starts' }).click();
  await page.getByRole('option', { name: 'July' }).click();
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]+\/home/);
  await expect(page).toHaveTitle(/Second Shop/);
  await expect(page.getByText('"Second Shop" is ready.')).toBeVisible();
  // Company → Company Information shows what was entered.
  await page.getByRole('menubar').getByText('Company', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Company Information' }).click();
  await expect(page.getByTestId('company').getByText('July')).toBeVisible();
  // The user menu leads back to the list, which now has both; a .lbk file opens as a third.
  await page.getByRole('button', { name: 'Signed in as Demo User' }).click();
  await page.getByRole('menuitem', { name: 'Open another company', exact: true }).click();
  await expect(picker.getByRole('button', { name: 'Second Shop', exact: true })).toBeVisible();
  await picker.getByRole('button', { name: 'Open a .lbk file…' }).click();
  const open = page.getByRole('dialog', { name: 'Open a company file' });
  await expect(open.getByRole('button', { name: 'Open as a new company' })).toBeDisabled();
  await open.locator('input[type=file]').setInputFiles({ name: 'riverside-cafe.lbk', mimeType: 'application/zip', buffer: Buffer.from('not really a zip, which the fixture accepts') });
  await open.getByRole('button', { name: 'Open as a new company' }).click();
  await expect(page).toHaveTitle(/riverside-cafe/);
  await expect(page.getByText(/"riverside-cafe" is a new company/)).toBeVisible();
});

test('two companies side by side: the picker and the user menu open a new window (a tab here), keeping fixture mode', async ({ page, context }) => {
  await page.goto('/companies?fixtures=1&latency=0&keymap=browser');
  const picker = page.getByTestId('company-picker');
  const [other] = await Promise.all([context.waitForEvent('page'), picker.getByRole('button', { name: 'Open Juniper Hill Woodworks in a new window' }).click()]);
  await expect(other).toHaveURL(/\/c\/[^/]+\/home\?fixtures=1$/);
  await expect(other).toHaveTitle(/Juniper Hill Woodworks/);
  // This window stays where it was.
  await expect(picker).toBeVisible();
  // Shift+click on a company's name does the same.
  const [third] = await Promise.all([context.waitForEvent('page'), picker.getByRole('button', { name: 'Juniper Hill Woodworks', exact: true }).click({ modifiers: ['Shift'] })]);
  await expect(third).toHaveURL(/\/c\/[^/]+\/home\?fixtures=1$/);
  await expect(page).toHaveURL(/\/companies/);
  // From inside a company, the user menu opens the list in a new window.
  await other.getByRole('button', { name: 'Signed in as Demo User' }).click();
  const [list] = await Promise.all([context.waitForEvent('page'), other.getByRole('menuitem', { name: 'Open another company in a new window' }).click()]);
  await expect(list).toHaveURL(/\/companies\?fixtures=1$/);
  await expect(list.getByTestId('company-picker')).toBeVisible();
  await expect(other).toHaveURL(/\/c\/[^/]+\/home/);
});

test('QuickBooks import: a sync runs with progress and lands a report; parity compares balances', async ({ page }) => {
  await start(page, `${CO}/import/qbd`);
  const win = page.getByTestId('qbd-import');
  await expect(win.getByTestId('sync-report')).toContainText('Last sync');
  await win.getByRole('button', { name: 'Full re-sync' }).click();
  await expect(win.getByTestId('sync-progress')).toBeVisible();
  await expect(win.getByTestId('sync-progress')).toBeHidden({ timeout: 15_000 });
  await expect(win.getByTestId('sync-report')).toContainText('Last sync (full)');
  await win.getByRole('tab', { name: 'Parity' }).click();
  await win.getByRole('button', { name: 'Compare now' }).click();
  const table = win.getByTestId('parity-table');
  await expect(table.locator('tr[data-off]')).toHaveCount(2);
  await expect(win.getByText(/2 off by/)).toBeVisible();
  await win.getByRole('tab', { name: 'Connection' }).click();
  await expect(win.getByRole('textbox', { name: 'Bridge URL' })).toHaveValue(/8750/);
});

test('QuickBooks import: the Options disclosures run a limited sync and a dated parity check', async ({ page }) => {
  await start(page, `${CO}/import/qbd`);
  const win = page.getByTestId('qbd-import');
  await expect(win.getByTestId('sync-options')).toBeHidden();
  await win.getByRole('button', { name: 'Options' }).click();
  const options = win.getByTestId('sync-options');
  await expect(options).toBeVisible();
  await options.getByRole('textbox', { name: 'Transaction limit' }).fill('50');
  await options.getByRole('combobox', { name: 'Only these kinds of record' }).click();
  await page.getByRole('option', { name: 'Invoice', exact: true }).click();
  // Escape closes the open dropdown, not the window.
  await page.keyboard.press('Escape');
  await expect(options).toBeVisible();
  await options.getByRole('button', { name: 'Sync with these options' }).click();
  await expect(win.getByTestId('sync-progress')).toBeVisible();
  await expect(win.getByTestId('sync-progress')).toBeHidden({ timeout: 15_000 });
  const report = win.getByTestId('sync-report');
  await expect(report).toContainText('Last sync (partial)');
  await expect(report.getByRole('table').first().getByRole('row')).toHaveCount(2); // the header and Invoice
  await win.getByRole('tab', { name: 'Parity' }).click();
  await win.getByRole('button', { name: 'Options' }).click();
  await win.getByTestId('parity-options').getByRole('textbox', { name: 'Balances as of' }).fill('09/30/2026');
  await page.keyboard.press('Tab');
  await win.getByRole('button', { name: 'Compare now' }).click();
  await expect(win.getByText('Balances as of 2026-09-30.')).toBeVisible();
});

test('merge folds one vendor into another', async ({ page }) => {
  await start(page, `${CO}/merge`);
  const win = page.getByTestId('merge');
  const from = win.getByRole('combobox', { name: 'Record to merge away' });
  await from.pressSequentially('Office D');
  await page.keyboard.press('Tab');
  await expect(from).toHaveValue('Office Depot');
  const into = win.getByRole('combobox', { name: 'Record to keep' });
  await into.pressSequentially('Main Street');
  await page.keyboard.press('Tab');
  await expect(into).toHaveValue('Main Street Properties');
  await win.getByRole('button', { name: 'Merge…' }).click();
  await page.getByRole('dialog', { name: 'Merge these two?' }).getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByText('Merged "Office Depot" into "Main Street Properties".')).toBeVisible();
});

/** Open a saved transaction's window in-app (a page load would reset the fixture books). */
async function openTxn(page: Page, id: string) {
  await page.evaluate((txnId) => history.pushState(null, '', `/c/00000000-0000-4000-8000-00000000c0de/txns/${txnId}`), id);
  await page.evaluate(() => dispatchEvent(new PopStateEvent('popstate')));
}

/** The first transaction of a kind (optionally by number), from the fixture books. */
async function findTxn(page: Page, query: object): Promise<string> {
  return page.evaluate(async (q) => {
    const lb = (window as unknown as { __librebooks: { txns(co: string, q: object): Promise<Array<{ id: string }>> } }).__librebooks;
    return (await lb.txns('00000000-0000-4000-8000-00000000c0de', q))[0]!.id;
  }, query);
}

test("a statement charge is entered in the customer's A/R register, and opens from its row", async ({ page }) => {
  await start(page, `${CO}/statement-charges`);
  const win = page.getByTestId('statement-charges');
  const customer = win.getByRole('combobox', { name: 'Customer:Job' });
  await expect(customer).toBeFocused();
  await customer.pressSequentially('Nguyen');
  await page.keyboard.press('Tab');
  await expect(customer).toHaveValue('Nguyen, David');
  // The seeded charge (two hours of refinishing) is in the register with its open amount.
  const rows = win.getByTestId('ar-row');
  await expect(rows.filter({ hasText: 'STMTCHG' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'STMTCHG' })).toContainText('110.00');
  const balanceBefore = await win.getByTestId('ar-balance').innerText();
  // The new-charge line: the item brings its rate, the quantity makes the amount, Enter records.
  const entry = win.getByTestId('charge-entry');
  const item = entry.getByRole('combobox', { name: 'Item' });
  await item.click();
  await item.pressSequentially('Design');
  await page.keyboard.press('Tab');
  await expect(item).toHaveValue('Design');
  await expect(entry.getByRole('textbox', { name: 'Rate' })).toHaveValue('85.00');
  await expect(entry.getByRole('textbox', { name: 'Due date' })).not.toHaveValue('');
  await entry.getByRole('textbox', { name: 'Qty' }).fill('2');
  await page.keyboard.press('Tab');
  await expect(entry.getByRole('textbox', { name: 'Amount' })).toHaveValue('170.00');
  await entry.getByRole('textbox', { name: 'Description' }).fill('Design consult');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Statement charge for $170.00 saved.')).toBeVisible();
  await expect(rows.filter({ hasText: 'STMTCHG' })).toHaveCount(2);
  await expect(win.getByTestId('ar-balance')).not.toHaveText(balanceBefore);
  await expect(entry.getByRole('combobox', { name: 'Item' })).toHaveValue('');
  // QuickZoom: the row opens the charge in its form.
  await rows.filter({ hasText: 'Design consult' }).dblclick();
  await expect(page.getByRole('tab', { name: 'Statement Charge', exact: true })).toBeVisible();
  const form = page.getByTestId('form-statement-charge');
  await expect(form.getByRole('textbox', { name: 'Qty, line 1' })).toHaveValue('2');
  await expect(form.getByRole('textbox', { name: 'Due date' })).not.toHaveValue('');
  await expect(form.getByText(/Balance due/)).toBeVisible();
});

test('a sales order is invoiced in part: the invoice links to it, the order shows what remains, then closes by hand', async ({ page }) => {
  await start(page, `${CO}/forms/sales-order/new`);
  const so = page.getByTestId('form-sales-order');
  await expect(so.getByText('Non-posting')).toBeVisible();
  const customer = so.getByRole('combobox', { name: 'Customer:Job' });
  await customer.pressSequentially('Baker');
  await page.keyboard.press('Tab');
  await expect(customer).toHaveValue('Baker, Ellen');
  const item = so.getByRole('combobox', { name: 'Item, line 1' });
  await item.click();
  await item.pressSequentially('Walnut');
  await page.keyboard.press('Tab');
  await so.getByRole('textbox', { name: 'Qty, line 1' }).fill('10');
  await page.keyboard.press('Tab');
  await expect(so.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('185.00');
  await so.getByRole('textbox', { name: 'S.O. No.' }).fill('SO-77');
  await so.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Sales order SO-77 for \$185\.00 saved/)).toBeVisible();
  // The saved order: nothing invoiced yet.
  await openTxn(page, await findTxn(page, { types: ['SalesOrder'], number: 'SO-77' }));
  const order = page.getByTestId('form-sales-order');
  const panel = order.getByTestId('order-progress');
  await expect(panel.getByTestId('order-status')).toHaveText('Open');
  await expect(panel.getByTestId('line-remaining')).toHaveText('10');
  // Create Invoice for 4 of the 10.
  await panel.getByRole('button', { name: 'Create Invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Invoice from Sales Order SO-77' });
  await dialog.getByText('Selected items and quantities').click();
  await dialog.getByRole('textbox', { name: 'To invoice, line 1' }).fill('4');
  await expect(dialog.getByTestId('draw-total')).toContainText('74.00');
  await dialog.getByRole('button', { name: 'Create Invoice' }).click();
  const inv = page.getByTestId('form-invoice');
  await expect(inv.getByTestId('drawn-from')).toContainText('From Sales Order SO-77');
  await expect(inv.getByRole('combobox', { name: 'Customer:Job' })).toHaveValue('Baker, Ellen');
  await expect(inv.getByRole('textbox', { name: 'Qty, line 1' })).toHaveValue('4');
  await expect(inv.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('74.00');
  await inv.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Invoice .*saved/)).toBeVisible();
  // Back on the order: 4 invoiced, 6 remaining, the invoice listed; Mark as closed takes the rest off the table.
  await expect(panel.getByTestId('line-fulfilled')).toHaveText('4');
  await expect(panel.getByTestId('line-remaining')).toHaveText('6');
  await expect(panel.getByTestId('order-status')).toHaveText('Partly invoiced');
  await expect(panel.getByRole('button', { name: /^Open Invoice/ })).toBeVisible();
  await panel.getByRole('button', { name: 'Mark as closed' }).click();
  await expect(page.getByText('Sales Order marked as closed.')).toBeVisible();
  await expect(panel.getByTestId('order-status')).toHaveText('Closed');
  await expect(panel.getByRole('button', { name: 'Create Invoice' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Reopen' })).toBeVisible();
});

test('an estimate is progress-invoiced at 50%, and shows the progress to date', async ({ page }) => {
  await start(page);
  await openTxn(page, await findTxn(page, { types: ['Estimate'] }));
  const est = page.getByTestId('form-estimate');
  const panel = est.getByTestId('order-progress');
  // E-118: 10 hours of design at 85 and 240 board feet of white oak at 11.25.
  await expect(panel.getByTestId('order-percent')).toContainText('0.00 of 3,550.00 (0.00%)');
  await panel.getByRole('button', { name: 'Create Invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Invoice from Estimate E-118' });
  await expect(dialog.getByTestId('draw-total')).toContainText('3,550.00');
  await dialog.getByRole('textbox', { name: 'Percent of the estimate' }).fill('50');
  await expect(dialog.getByTestId('draw-total')).toContainText('1,775.00');
  await expect(dialog.getByTestId('draw-total')).toContainText('50.00% of the estimate');
  await dialog.getByRole('button', { name: 'Create Invoice' }).click();
  // The invoice keeps the estimate's quantities and takes half of each line's amount.
  const inv = page.getByTestId('form-invoice');
  await expect(inv.getByTestId('drawn-from')).toContainText('From Estimate E-118');
  await expect(inv.getByRole('textbox', { name: 'Qty, line 2' })).toHaveValue('240');
  await expect(inv.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('425.00');
  await expect(inv.getByRole('textbox', { name: 'Amount, line 2' })).toHaveValue('1,350.00');
  await inv.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Invoice .*saved/)).toBeVisible();
  await expect(panel.getByTestId('order-percent')).toContainText('1,775.00 of 3,550.00 (50.00%)');
  await expect(panel.getByTestId('line-remaining').first()).toHaveText('425.00');
  await expect(panel.getByTestId('order-status')).toHaveText('Partly invoiced');
});

test('a purchase order is received in part against Select PO, then billed for the rest, and closes', async ({ page }) => {
  await start(page, `${CO}/forms/purchase-order/new`);
  const po = page.getByTestId('form-purchase-order');
  const vendor = po.getByRole('combobox', { name: 'Vendor' });
  await vendor.pressSequentially('Rockler');
  await page.keyboard.press('Tab');
  await expect(vendor).toHaveValue('Rockler Hardware');
  const item = po.getByRole('combobox', { name: 'Item, line 1' });
  await item.click();
  await item.pressSequentially('Hinges');
  await page.keyboard.press('Tab');
  await po.getByRole('textbox', { name: 'Qty, line 1' }).fill('20');
  await page.keyboard.press('Tab');
  await expect(po.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('105.00');
  await po.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Purchase order .*for \$105\.00 saved/)).toBeVisible();
  // Receive Items: the vendor has an open PO; Select PO brings its line in, received in part.
  await page.getByRole('menubar').getByText('Vendors', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Receive Items' }).click();
  const rcpt = page.getByTestId('form-receive-items');
  const v2 = rcpt.getByRole('combobox', { name: 'Vendor' });
  await v2.pressSequentially('Rockler');
  await page.keyboard.press('Tab');
  await expect(rcpt.getByTestId('open-purchase-orders')).toContainText('1 open purchase order');
  await rcpt.getByRole('button', { name: 'Select PO' }).click();
  const pick = page.getByRole('dialog', { name: 'Open Purchase Orders' });
  await expect(pick.getByTestId('order-row')).toHaveCount(1);
  await pick.getByTestId('order-row').first().click();
  await pick.getByRole('button', { name: 'Add selected' }).click();
  await expect(rcpt.getByRole('combobox', { name: 'Item, line 1' })).toHaveValue('Hardware:Hinges');
  await expect(rcpt.getByRole('textbox', { name: 'Qty, line 1' })).toHaveValue('20');
  await rcpt.getByRole('textbox', { name: 'Qty, line 1' }).fill('12');
  await page.keyboard.press('Tab');
  await expect(rcpt.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('63.00');
  await rcpt.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Item receipt .*for \$63\.00 saved/)).toBeVisible();
  // Enter Bills for the remaining 8.
  await page.getByRole('menubar').getByText('Vendors', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Enter Bills/ }).click();
  const bill = page.getByTestId('form-bill');
  const v3 = bill.getByRole('combobox', { name: 'Vendor' });
  await v3.pressSequentially('Rockler');
  await page.keyboard.press('Tab');
  await bill.getByRole('button', { name: 'Select PO' }).click();
  const pick2 = page.getByRole('dialog', { name: 'Open Purchase Orders' });
  await expect(pick2.getByTestId('order-row').first()).toContainText('42.00'); // what remains
  await pick2.getByTestId('order-row').first().click();
  await pick2.getByRole('button', { name: 'Add selected' }).click();
  await bill.getByRole('tab', { name: /Items/ }).click();
  await expect(bill.getByRole('textbox', { name: 'Qty, line 1' })).toHaveValue('8');
  await expect(bill.getByRole('textbox', { name: 'Amount Due' })).toHaveValue('42.00');
  await bill.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Bill .*for \$42\.00 saved/)).toBeVisible();
  // The order: 20 of 20 received, closed, with the receipt and the bill listed.
  await openTxn(page, await findTxn(page, { types: ['PurchaseOrder'], entity_id: await page.evaluate(() => (window as unknown as { __librebooks: { find(k: string, n: string): string } }).__librebooks.find('entity', 'Rockler Hardware')) }));
  const panel = page.getByTestId('form-purchase-order').getByTestId('order-progress');
  await expect(panel.getByTestId('line-fulfilled')).toHaveText('20');
  await expect(panel.getByTestId('line-remaining')).toHaveText('0');
  await expect(panel.getByTestId('order-status')).toHaveText('Closed: fully received');
  await expect(panel.getByRole('button', { name: /^Open Item Receipt/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Open Bill/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Create Item Receipt' })).toBeDisabled();
});

test('a sales order line is closed with Clsd: the order shows it, Create Invoice skips it, and an invoice drafted against it is refused', async ({ page }) => {
  await start(page, `${CO}/forms/sales-order/new`);
  const so = page.getByTestId('form-sales-order');
  const customer = so.getByRole('combobox', { name: 'Customer:Job' });
  await customer.pressSequentially('Baker');
  await page.keyboard.press('Tab');
  await expect(customer).toHaveValue('Baker, Ellen');
  const item1 = so.getByRole('combobox', { name: 'Item, line 1' });
  await item1.click();
  await item1.pressSequentially('Walnut');
  await page.keyboard.press('Tab');
  await so.getByRole('textbox', { name: 'Qty, line 1' }).fill('10');
  await page.keyboard.press('Tab');
  const item2 = so.getByRole('combobox', { name: 'Item, line 2' });
  await item2.click();
  await item2.pressSequentially('Design');
  await page.keyboard.press('Tab');
  await so.getByRole('textbox', { name: 'Qty, line 2' }).fill('2');
  await page.keyboard.press('Tab');
  await expect(so.getByRole('textbox', { name: 'Amount, line 2' })).toHaveValue('170.00');
  // The Clsd column is there, unticked.
  await expect(so.getByRole('checkbox', { name: 'Clsd, line 2' })).not.toBeChecked();
  await so.getByRole('textbox', { name: 'S.O. No.' }).fill('SO-78');
  await so.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Sales order SO-78 for \$355\.00 saved/)).toBeVisible();
  const id = await findTxn(page, { types: ['SalesOrder'], number: 'SO-78' });
  await openTxn(page, id);
  const order = page.getByTestId('form-sales-order');
  const panel = order.getByTestId('order-progress');
  await expect(panel.getByTestId('line-closed')).toHaveCount(2);
  await expect(panel.getByTestId('line-closed').nth(1)).toHaveText('');
  // Draft an invoice for 1 of the 2 design hours; it opens unsaved in its own window.
  await panel.getByRole('button', { name: 'Create Invoice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Invoice from Sales Order SO-78' });
  await dialog.getByText('Selected items and quantities').click();
  await dialog.getByRole('textbox', { name: 'To invoice, line 1' }).fill('0');
  await dialog.getByRole('textbox', { name: 'To invoice, line 2' }).fill('1');
  await expect(dialog.getByTestId('draw-total')).toContainText('85.00');
  await dialog.getByRole('button', { name: 'Create Invoice' }).click();
  const inv = page.getByTestId('form-invoice');
  await expect(inv.getByTestId('drawn-from')).toContainText('From Sales Order SO-78');
  // Meanwhile the design line is closed by hand on the order.
  await page.getByRole('tab', { name: /Sales Order/ }).click();
  await order.getByRole('checkbox', { name: 'Clsd, line 2' }).check();
  await order.getByRole('button', { name: /Save & Close/ }).click();
  // Saved and closed: the order's window is gone; reopened, the line reads closed.
  await expect(page.getByRole('tab', { name: /Sales Order/ })).toHaveCount(0);
  await openTxn(page, id);
  const panel2 = page.getByTestId('form-sales-order').getByTestId('order-progress');
  await expect(panel2.getByTestId('line-closed').nth(1)).toHaveText('✓');
  await expect(panel2.getByTestId('line-remaining').nth(1)).toHaveText('0');
  await expect(panel2.getByTestId('line-remaining').nth(0)).toHaveText('10');
  await expect(panel2.getByTestId('order-status')).toHaveText('Open');
  // Create Invoice now offers nothing on the closed line.
  await panel2.getByRole('button', { name: 'Create Invoice' }).click();
  const dialog2 = page.getByRole('dialog', { name: 'Create Invoice from Sales Order SO-78' });
  await expect(dialog2.getByTestId('draw-total')).toContainText('185.00');
  await dialog2.getByText('Selected items and quantities').click();
  await expect(dialog2.getByRole('textbox', { name: 'To invoice, line 2' })).toHaveCount(0);
  await expect(dialog2.getByText('Closed')).toBeVisible();
  await dialog2.getByRole('button', { name: 'Cancel' }).click();
  // The invoice drafted earlier against that line is refused by the server, and the form says why.
  await page.getByRole('tab', { name: /Create Invoices/ }).click();
  await inv.getByRole('button', { name: /Save & Close/ }).click();
  await expect(inv.getByRole('alert').filter({ hasText: 'that line of the Sales Order is closed' })).toBeVisible();
});

test('a bill is entered for received items: Select receipt brings the receipt in linked, and the purchase order does not count it twice', async ({ page }) => {
  await start(page);
  await page.getByRole('menubar').getByText('Vendors', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Enter Bills/ }).click();
  const bill = page.getByTestId('form-bill');
  const vendor = bill.getByRole('combobox', { name: 'Vendor' });
  await vendor.pressSequentially('Hardwood');
  await page.keyboard.press('Tab');
  await expect(vendor).toHaveValue('Hardwood Supply Co');
  await expect(bill.getByTestId('unbilled-receipts')).toContainText('1 item receipt not yet billed');
  await bill.getByRole('button', { name: 'Select receipt' }).click();
  const pick = page.getByRole('dialog', { name: 'Item Receipts to Bill' });
  await expect(pick.getByTestId('receipt-row')).toHaveCount(1);
  await expect(pick.getByTestId('receipt-row').first()).toContainText('HW-RCV-7');
  await pick.getByTestId('receipt-row').first().click();
  await pick.getByRole('button', { name: 'Add selected' }).click();
  await bill.getByRole('tab', { name: /Items/ }).click();
  await expect(bill.getByRole('combobox', { name: 'Item, line 1' })).toHaveValue('Lumber:Walnut');
  await expect(bill.getByRole('textbox', { name: 'Qty, line 1' })).toHaveValue('50');
  await expect(bill.getByRole('textbox', { name: 'Amount Due' })).toHaveValue('637.50');
  await bill.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Bill .*for \$637\.50 saved/)).toBeVisible();
  // The saved bill says what it bills; the receipt is off the list; the PO still shows 50 received, by the receipt alone.
  const hardwood = await page.evaluate(() => (window as unknown as { __librebooks: { find(k: string, n: string): string } }).__librebooks.find('entity', 'Hardwood Supply Co'));
  await openTxn(page, await findTxn(page, { types: ['Bill'], entity_id: hardwood, descending: true }));
  await expect(page.getByTestId('form-bill').getByTestId('drawn-from')).toContainText('From Item Receipt HW-RCV-7');
  await openTxn(page, await findTxn(page, { types: ['PurchaseOrder'], entity_id: hardwood }));
  const panel = page.getByTestId('form-purchase-order').getByTestId('order-progress');
  await expect(panel.getByTestId('line-fulfilled').first()).toHaveText('50');
  await expect(panel.getByRole('button', { name: /^Open Item Receipt/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Open Bill/ })).toHaveCount(0);
  await page.getByRole('menubar').getByText('Vendors', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Enter Bills/ }).click();
  // The saved bill's window stays mounted behind the new one; the new one is the visible form.
  const bill2 = page.getByTestId('form-bill').filter({ visible: true });
  await bill2.getByRole('combobox', { name: 'Vendor' }).pressSequentially('Hardwood');
  await page.keyboard.press('Tab');
  await expect(bill2.getByTestId('open-purchase-orders')).toBeVisible();
  await expect(bill2.getByTestId('unbilled-receipts')).toHaveCount(0);
  await bill2.getByRole('button', { name: 'Select receipt' }).click();
  await expect(page.getByRole('dialog', { name: 'Item Receipts to Bill' })).toContainText('Every item receipt for this vendor has been billed.');
});

test('purchase tabs: a tab is drawn when first shown and keeps its lines; a saved all-item check reopens on Items', async ({ page }) => {
  await start(page, '/c/00000000-0000-4000-8000-00000000c0de/checks/new');
  const form = page.getByTestId('write-checks');
  const panel = (name: 'expenses' | 'items') => form.locator(`[role="tabpanel"][id$="-panel-${name}"]`);
  // The Items grid isn't drawn until its tab is shown.
  await expect(panel('expenses').getByRole('textbox', { name: 'Amount, line 1' })).toBeVisible();
  await expect(panel('items').locator('input')).toHaveCount(0);
  const payee = form.getByRole('combobox', { name: 'Payee' });
  await payee.pressSequentially('Hardwood');
  await expect(payee).toHaveValue('Hardwood Supply Co');
  await page.keyboard.press('Tab');
  // The vendor's last bill is recalled, all items: the label totals the undrawn tab.
  await expect(form.getByRole('tab', { name: /Items/ })).not.toContainText('0.00');
  await expect(panel('items').locator('input')).toHaveCount(0);
  await form.getByRole('tab', { name: /Items/ }).click();
  const item = form.getByRole('combobox', { name: 'Item, line 1' });
  await expect(item).toHaveValue('Lumber:Walnut');
  const qty = form.getByRole('textbox', { name: 'Qty, line 1' });
  await qty.click();
  await qty.fill('2');
  await page.keyboard.press('Tab');
  const cost = form.getByRole('textbox', { name: 'Cost, line 1' });
  await cost.fill('10');
  await page.keyboard.press('Tab');
  await expect(form.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('20.00');
  const total = (await form.getByRole('tab', { name: /Items/ }).innerText()).replace(/^Items\s*/, '');
  await expect(form.getByRole('textbox', { name: 'Check amount' })).toHaveValue(total);
  // Away and back: the grid stayed, with its lines.
  await form.getByRole('tab', { name: /Expenses/ }).click();
  await expect(panel('items')).toBeHidden();
  await form.getByRole('tab', { name: /Items/ }).click();
  await expect(qty).toHaveValue('2');
  await page.keyboard.press('Alt+A'); // Save & Close
  await expect(page.getByText(`for $${total} saved`)).toBeVisible();
  // Reopened, a check with only item lines shows Items, and its Expenses grid waits.
  const hardwood = await page.evaluate(() => (window as unknown as { __librebooks: { find(k: string, n: string): string } }).__librebooks.find('entity', 'Hardwood Supply Co'));
  await openTxn(page, await findTxn(page, { types: ['Check'], entity_id: hardwood, descending: true }));
  const saved = page.getByTestId('write-checks');
  await expect(saved.getByRole('tab', { name: /Items/ })).toHaveAttribute('aria-selected', 'true');
  await expect(saved.getByRole('combobox', { name: 'Item, line 1' })).toHaveValue('Lumber:Walnut');
  await expect(saved.locator('[role="tabpanel"][id$="-panel-expenses"] input')).toHaveCount(0);
});

test('a sales order is created from an estimate: the lines are copied, unlinked, and the estimate keeps its progress', async ({ page }) => {
  await start(page);
  await openTxn(page, await findTxn(page, { types: ['Estimate'] }));
  const est = page.getByTestId('form-estimate');
  const panel = est.getByTestId('order-progress');
  await expect(panel.getByTestId('order-percent')).toContainText('0.00 of 3,550.00 (0.00%)');
  await panel.getByRole('button', { name: 'Create Sales Order' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Sales Order from Estimate E-118' });
  await expect(dialog.getByTestId('draw-total')).toContainText('3,550.00');
  await dialog.getByRole('button', { name: 'Create Sales Order' }).click();
  const so = page.getByTestId('form-sales-order');
  await expect(so.getByRole('combobox', { name: 'Customer:Job' })).toHaveValue('Oak Street Library:Reading Tables');
  await expect(so.getByRole('textbox', { name: 'Qty, line 2' })).toHaveValue('240');
  await expect(so.getByRole('textbox', { name: 'Amount, line 1' })).toHaveValue('850.00');
  await expect(so.getByTestId('drawn-from')).toHaveCount(0);
  await so.getByRole('button', { name: /Save & Close/ }).click();
  await expect(page.getByText(/Sales order .*saved/)).toBeVisible();
  // The estimate is untouched: a sales order doesn't draw on it (only an invoice may).
  await expect(panel.getByTestId('order-percent')).toContainText('0.00 of 3,550.00 (0.00%)');
  await expect(panel.getByTestId('order-status')).toHaveText('Open');
});

test('my account from the avatar menu: passkeys and sessions', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Signed in as Demo User' }).click();
  await page.getByRole('menuitem', { name: 'My Account' }).click();
  const win = page.getByTestId('my-account');
  await expect(win.getByTestId('passkey-row')).toHaveCount(2);
  await expect(win.getByTestId('session-row')).toHaveCount(3);
  await expect(win.getByText('This device')).toBeVisible();
  await win.getByRole('button', { name: 'Rename passkey YubiKey 5C' }).click();
  await page.getByRole('dialog', { name: 'Rename passkey' }).getByRole('textbox', { name: 'Name' }).fill('Blue YubiKey');
  await page.getByRole('dialog', { name: 'Rename passkey' }).getByRole('button', { name: 'Save' }).click();
  await expect(win.getByText('Blue YubiKey')).toBeVisible();
});

test('stress: a 100,000-line register and 5,000 more names stay responsive', async ({ page }) => {
  const stressAccount = '00000000-0000-4000-9fff-000000000001';
  await page.goto(`/c/00000000-0000-4000-8000-00000000c0de/accounts/${stressAccount}/register?fixtures=stress&latency=0&keymap=browser`);
  await expect(page.getByText('100,000 transactions')).toBeVisible({ timeout: 20_000 });
  const grid = page.getByTestId('register-grid');
  // Only a screenful of rows is in the DOM, however long the register.
  expect(await grid.getByRole('row').count()).toBeLessThan(80);
  await grid.focus();
  const t0 = Date.now();
  await page.keyboard.press('Control+Home');
  await expect(grid.locator('#reg-row-0')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+End'); // the new-transaction line, after 100,000 others
  await expect(grid.locator('#reg-row-100000[data-entry]')).toBeVisible();
  expect(Date.now() - t0).toBeLessThan(3_000);
  // QuickFill over every name (5,000+), filtering per keystroke.
  await page.goto('/c/00000000-0000-4000-8000-00000000c0de/checks/new');
  const payee = page.getByTestId('write-checks').getByRole('combobox', { name: 'Payee' });
  await payee.click();
  await payee.pressSequentially('juniper fre');
  await expect(page.getByRole('option', { name: /Juniper Freight/ }).first()).toBeVisible();
});

// A window's code that won't download: in development each window is its own
// module, so failing Find's stands in for a missing hashed chunk.
const FIND_MODULE = /\/src\/screens\/Find\.tsx/;
const openFind = (page: Page) =>
  page.evaluate(() => {
    history.pushState(null, '', '/c/00000000-0000-4000-8000-00000000c0de/find');
    dispatchEvent(new PopStateEvent('popstate'));
  });
const findWindow = (page: Page) => page.locator('[data-window="find"]').getByRole('textbox', { name: 'Memo, number or name contains' });

test("a window whose code doesn't download says so, and Try again loads it once the network is back", async ({ page }) => {
  let fail = true;
  await page.route(FIND_MODULE, (route) => (fail ? route.abort('failed') : route.continue()));
  await start(page);
  // Unsaved work elsewhere: the panel warns before anyone reloads.
  await page.keyboard.press('Alt+Shift+W');
  await page.getByTestId('write-checks').getByRole('textbox', { name: 'Memo', exact: true }).fill('half-written');
  await openFind(page);
  const panel = page.getByTestId('window-code-error');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-kind', 'network');
  await expect(panel.getByRole('heading', { name: "This window couldn't load" })).toBeVisible();
  await expect(panel).toContainText('Another window has unsaved changes');
  const axe = await new AxeBuilder({ page }).include('[data-testid="window-code-error"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await expect(page.getByText(/dynamically imported module/)).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Try again' })).toBeFocused();
  fail = false;
  await panel.getByRole('button', { name: 'Try again' }).click();
  await expect(findWindow(page)).toBeVisible();
  await expect(panel).toHaveCount(0);
  // The other window kept its work.
  await page.getByRole('tab', { name: /Write Checks/ }).click();
  await expect(page.getByTestId('write-checks').getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('half-written');
});

test('a window whose code was replaced by an update offers a reload, which brings it back', async ({ page }) => {
  await page.route(FIND_MODULE, (route) => route.fulfill({ status: 404, body: 'Not found' }));
  // The server's page now starts from a different (hashed) script: a new version.
  await page.route(
    (url) => url.pathname === '/',
    async (route) => {
      if (route.request().resourceType() !== 'fetch') return route.continue();
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace('/src/main.tsx', '/assets/index-NEWBUILD.js') });
    },
  );
  await start(page);
  await openFind(page);
  const panel = page.getByTestId('window-code-error');
  await expect(panel).toHaveAttribute('data-kind', 'updated');
  await expect(panel.getByRole('heading', { name: 'LibreBooks was updated' })).toBeVisible();
  await expect(panel).toContainText('Reload to continue');
  await expect(panel).not.toContainText('unsaved');
  await page.screenshot({ path: test.info().outputPath('window-updated.png') });
  // "Deploy" done: the reload finds the files and reopens the window.
  await page.unrouteAll({ behavior: 'wait' });
  await Promise.all([page.waitForEvent('load'), panel.getByRole('button', { name: 'Reload' }).click()]);
  await expect(findWindow(page)).toBeVisible();
});

test('a failure while the app starts says so instead of leaving a blank page', async ({ page }) => {
  // The bundle throws as it starts, as it did in the desktop app with
  // Object.prototype frozen (plans/desktop.md, Findings).
  await page.route(/\/src\/main\.tsx/, (route) => route.fulfill({ contentType: 'text/javascript', body: "throw new TypeError(\"Cannot assign to read only property 'valueOf'\");" }));
  await page.goto('/?fixtures=1&latency=0');
  const box = page.getByTestId('boot-error');
  await expect(box).toBeVisible();
  await expect(box).toContainText("LibreBooks couldn't start");
  await expect(box).toContainText("TypeError: Cannot assign to read only property 'valueOf'");
});

test('the boot check stays quiet when the app starts', async ({ page }) => {
  await start(page);
  await expect(page.getByTestId('boot-error')).toHaveCount(0);
});

test('QuickBooks import: the company file can be dropped or browsed for in the desktop app, not in a browser', async ({ page }) => {
  // The desktop app's local-mode file helpers, faked: Browse answers a path,
  // and a dropped File resolves to where it lives.
  await page.addInitScript(() => {
    Object.defineProperty(window, '__LIBREBOOKS__', {
      value: Object.freeze({
        mode: 'desktop',
        backend: 'local',
        token: null,
        apiBase: '/api/v1',
        keyboard: 'native',
        shell: Object.freeze({
          version: '0.0.0',
          os: 'windows',
          openSettings() {},
          pickCompanyFile: async () => 'C:\\Old Books\\Shop 2014.QBW',
          pathOf: async (file: File) => `C:\\Dropped\\${file.name}`,
        }),
      }),
    });
  });
  await start(page, `${CO}/import/qbd`);
  const win = page.getByTestId('qbd-import');
  await win.getByRole('tab', { name: 'Connection' }).click();
  await win.getByText('SDK', { exact: true }).click();
  const field = win.getByRole('textbox', { name: /Company file/ });
  await win.getByRole('button', { name: 'Browse…' }).click();
  await expect(field).toHaveValue('C:\\Old Books\\Shop 2014.QBW');

  const drop = win.getByTestId('company-file-drop');
  const qbw = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(['x'], 'Older.QBW'));
    return d;
  });
  await drop.dispatchEvent('dragover', { dataTransfer: qbw });
  await drop.dispatchEvent('drop', { dataTransfer: qbw });
  await expect(field).toHaveValue('C:\\Dropped\\Older.QBW');

  // Anything but a .QBW is refused, and the path stays.
  const other = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(['x'], 'backup.QBB'));
    return d;
  });
  await drop.dispatchEvent('drop', { dataTransfer: other });
  await expect(page.getByText(/backup\.QBB isn't a QuickBooks company file/)).toBeVisible();
  await expect(field).toHaveValue('C:\\Dropped\\Older.QBW');
});

test('QuickBooks import: in a browser a dropped company file asks for its path instead', async ({ page }) => {
  await start(page, `${CO}/import/qbd`);
  const win = page.getByTestId('qbd-import');
  await win.getByRole('tab', { name: 'Connection' }).click();
  await win.getByText('SDK', { exact: true }).click();
  await expect(win.getByRole('button', { name: 'Browse…' })).toHaveCount(0);
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(['x'], 'Shop.QBW'));
    return d;
  });
  await win.getByTestId('company-file-drop').dispatchEvent('drop', { dataTransfer: dt });
  await expect(page.getByText(/A browser doesn't reveal where a dropped file lives/)).toBeVisible();
});

test.describe('the alpha notice', () => {
  // Nothing accepted yet (the other tests start with it accepted).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the first save waits for it: cancel keeps the form, accept saves, and it is remembered', async ({ page }) => {
    await start(page);
    await expect(page.getByTestId('alpha-badge')).toBeVisible();
    const notice = page.getByRole('dialog', { name: /alpha software/ });
    await expect(notice).toBeHidden(); // reading doesn't ask

    await page.keyboard.press('Alt+Shift+W');
    const form = page.getByTestId('write-checks');
    await expect(form).toBeVisible();
    const payee = form.getByRole('combobox', { name: 'Payee' });
    await payee.pressSequentially('Office D');
    await expect(payee).toHaveValue('Office Depot');
    await page.keyboard.press('Tab');
    const amount = form.getByRole('textbox', { name: 'Check amount' });
    await amount.click();
    await amount.fill('40');
    await page.keyboard.press('Alt+A'); // Save & Close

    // Held: the notice asks; cancelling leaves the form and its data alone.
    await expect(notice).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Accept and continue' })).toBeDisabled();
    await page.screenshot({ path: test.info().outputPath('alpha-notice.png') });
    await notice.getByRole('button', { name: 'Cancel the change' }).click();
    await expect(notice).toBeHidden();
    await expect(form).toBeVisible();
    await expect(form.getByText(/its notice wasn't accepted/)).toBeVisible();
    await expect(payee).toHaveValue('Office Depot');

    // Again, and accept: the same save goes ahead.
    await page.keyboard.press('Alt+A');
    await expect(notice).toBeVisible();
    await notice.getByRole('checkbox').check();
    await notice.getByRole('button', { name: 'Accept and continue' }).click();
    await expect(page.getByText(/Check \d+ for \$40\.00 saved/)).toBeVisible();
    await expect(notice).toBeHidden();
    await expect(form).toBeHidden();

    // Remembered after a reload; the badge shows when it was accepted.
    await start(page);
    await page.getByTestId('alpha-badge').click();
    await expect(notice).toBeVisible();
    await expect(notice.getByTestId('alpha-notice-accepted')).toContainText('You accepted this on');
    await notice.getByRole('button', { name: 'Close' }).click();
    await expect(notice).toBeHidden();
  });
});

// ---- Payroll (plans/payroll.md) -----------------------------------------------

const PAYROLL_CO = '/c/00000000-0000-4000-8000-00000000c0de';

test("pay one employee: the paycheck fills in from their last one", async ({ page }) => {
  await start(page, `${PAYROLL_CO}/forms/paycheck/new`);
  const form = page.getByTestId('form-paycheck');
  await expect(form.getByRole('combobox', { name: 'Bank account' })).toHaveValue('Checking');
  const employee = form.getByRole('combobox', { name: 'Employee' });
  await expect(employee).toBeFocused();
  await employee.pressSequentially('Lee, J');
  await page.keyboard.press('Tab');
  await expect(form.getByTestId('paycheck-from-last')).toBeVisible();
  // Last paycheck: 2,400.00 salary less 547.60 taxes and 85.00 health.
  await expect(form.getByTestId('paycheck-net')).toHaveText('$1,767.40');
  await expect(form.getByRole('combobox', { name: 'Item Name, line 1' }).first()).toHaveValue('Salary');
  // A bonus this time: the percent taxes follow the wages.
  const earnings = form.getByRole('table', { name: 'Earnings' });
  await earnings.getByRole('combobox', { name: 'Item Name, line 2' }).pressSequentially('Bonus');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await earnings.getByRole('textbox', { name: 'Amount, line 2' }).fill('100.00');
  await earnings.getByRole('textbox', { name: 'Amount, line 2' }).press('Tab');
  // 2,500.00 wages: Social Security employee 6.2% is now 155.00.
  await expect(form.getByRole('table', { name: 'Employee Taxes' }).getByRole('textbox', { name: 'Amount, line 2' })).toHaveValue('155.00');
  await page.keyboard.press('Alt+A');
  await expect(page.getByText(/Paycheck \d+ for \$1,8\d\d\.\d\d net saved/)).toBeVisible();
  await expect(form).toBeHidden();
});

test('a pay run: hours typed in the row, every paycheck saved together', async ({ page }) => {
  await start(page, `${PAYROLL_CO}/forms/pay-employees/new`);
  const run = page.getByTestId('form-pay-employees');
  await expect(run.getByTestId('pay-run-row-Lee, Jordan')).toBeVisible();
  await expect(run.getByRole('checkbox', { name: 'Pay Lee, Jordan' })).toBeChecked();
  await expect(run.getByRole('checkbox', { name: 'Pay Rivera, Sam' })).toBeChecked();
  const before = await run.getByTestId('pay-run-net').textContent();
  // Sam worked 72 hours this time.
  await run.getByRole('textbox', { name: 'Hours for Rivera, Sam' }).fill('72');
  await expect(run.getByTestId('pay-run-net')).not.toHaveText(before ?? '');
  // Review Jordan's paycheck in place.
  await run.getByRole('button', { name: "Review Lee, Jordan's paycheck" }).click();
  await expect(run.getByTestId('pay-run-review-Lee, Jordan')).toBeVisible();
  await page.getByRole('button', { name: /Create Paychecks/ }).click();
  const done = page.getByRole('dialog', { name: 'Paychecks created' });
  await expect(done).toBeVisible();
  await expect(done.getByRole('row')).toHaveCount(2);
  await done.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('2 paycheck(s) saved.')).toBeVisible();
});

test('pay payroll liabilities: one check per agency for what is owed', async ({ page }) => {
  await start(page, `${PAYROLL_CO}/forms/pay-liabilities/new`);
  const pay = page.getByTestId('form-pay-liabilities');
  await expect(pay.getByRole('table', { name: 'Payroll liabilities' })).toBeVisible();
  await pay.getByRole('checkbox', { name: 'Pay Federal Withholding' }).check();
  await pay.getByRole('checkbox', { name: 'Pay Social Security Employee' }).check();
  await pay.getByRole('checkbox', { name: 'Pay OR - Withholding' }).check();
  await expect(pay.getByText('3 selected · 2 checks')).toBeVisible();
  await page.getByRole('button', { name: /Create Liability Checks/ }).click();
  const done = page.getByRole('dialog', { name: 'Liability checks written' });
  await expect(done).toBeVisible();
  await expect(done.getByText('EFTPS (US Treasury)')).toBeVisible();
  await expect(done.getByText('Oregon Department of Revenue')).toBeVisible();
  // Open one: it's a liability check with the items as lines.
  await done.getByText('EFTPS (US Treasury)').click();
  const check = page.getByTestId('form-liability-check');
  await expect(check).toBeVisible();
  await expect(check.getByRole('combobox', { name: 'Payroll Item, line 1' })).toHaveValue('Federal Withholding');
  await expect(check.getByRole('combobox', { name: 'Payee' })).toHaveValue('EFTPS (US Treasury)');
});

test('the payroll item list: add an item; Home walks Pay Employees to Pay Liabilities', async ({ page }) => {
  await start(page, `${PAYROLL_CO}/home`);
  const flow = page.getByRole('region', { name: 'Workflow' });
  await expect(flow.getByRole('button', { name: /Pay Employees/ })).toBeVisible();
  await expect(flow.getByText('Coming soon')).toHaveCount(0);
  await flow.getByRole('button', { name: /Payroll items/ }).click();
  const list = page.getByTestId('payroll-items-list');
  await expect(list.getByText('Federal Withholding')).toBeVisible();
  await list.getByRole('button', { name: 'New' }).click();
  const editor = page.getByTestId('record-payroll-item');
  await editor.getByRole('textbox', { name: 'Item name' }).fill('Dental');
  await editor.getByRole('textbox', { name: 'Item name' }).press('Tab');
  await editor.getByRole('textbox', { name: 'Item name' }).focus();
  await editor.getByLabel('Payroll item type').click();
  await page.getByRole('option', { name: 'Deduction' }).click();
  await expect(editor.getByRole('combobox', { name: 'Liability account' })).toBeVisible();
  await expect(editor.getByRole('combobox', { name: 'Expense account' })).toHaveCount(0);
  await page.keyboard.press('Alt+A');
  await expect(page.getByText('Payroll item "Dental" saved.')).toBeVisible();
  await expect(list.getByText('Dental')).toBeVisible();
});

test("import a provider's pay run from CSV: columns mapped, paychecks saved", async ({ page }) => {
  await start(page, `${PAYROLL_CO}/forms/payroll-import/new`);
  const form = page.getByTestId('form-payroll-import');
  const csv = [
    'Gusto Payroll Journal',
    'Check Date,Employee,Regular Hours,Regular,Federal Income Tax,Social Security,Medicare,Employer Social Security,Employer Medicare,Net Pay',
    '11/06/2026,"Rivera, Sam",80,"2,240.00",175.00,138.88,32.48,138.88,32.48,"1,893.64"',
    'Totals,,80,"2,240.00",175.00,138.88,32.48,138.88,32.48,"1,893.64"',
  ].join('\n');
  await form.locator('input[type=file]').setInputFiles({ name: 'gusto-journal.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(form.getByText('gusto-journal.csv')).toBeVisible();
  await expect(form.getByLabel('Import column Federal Income Tax as')).toHaveValue('Federal Withholding');
  await expect(form.getByLabel('Import column Employer Social Security as')).toHaveValue('Social Security Company');
  await expect(form.getByLabel('Import column Regular Hours as')).toHaveValue('Hourly Rate (hours)');
  await expect(form.getByLabel('Import column Regular as')).toHaveValue('Hourly Rate');
  await expect(form.getByTestId('payroll-import-row')).toHaveCount(1);
  await expect(form.getByTestId('payroll-import-row').getByText('Ready')).toBeVisible();
  await page.getByRole('button', { name: /Import 1 paycheck \(1,893\.64 net\)/ }).click();
  await expect(page.getByRole('dialog', { name: 'Pay run imported' })).toBeVisible();
});

// Accessibility: every main window passes axe's WCAG 2.2 AA rules, light and dark.
const AXE_SCREENS = [
  '/home',
  '/accounts',
  '/accounts/00000000-0000-4000-8000-000000000001/register',
  '/customers',
  '/checks/new',
  '/forms/invoice/new',
  '/forms/bill/new',
  '/forms/journal/new',
  '/reports',
  '/reports/ProfitAndLoss',
  '/lists/items',
  '/company',
  '/forms/paycheck/new',
  '/forms/pay-employees/new',
  '/forms/pay-liabilities/new',
  '/forms/payroll-import/new',
  '/lists/payroll-items',
  '/lists/payroll-items/new',
];
for (const scheme of ['light', 'dark'] as const) {
  test(`every main window passes axe (WCAG 2.2 AA), ${scheme}`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.emulateMedia({ colorScheme: scheme });
    const failures: string[] = [];
    for (const path of AXE_SCREENS) {
      await start(page, `/c/00000000-0000-4000-8000-00000000c0de${path}`);
      await page.waitForTimeout(400);
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      for (const v of r.violations) failures.push(`${path}: ${v.id} — ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
    }
    expect(failures).toEqual([]);
  });
}

// Mantine's CSS is loaded per component (src/theme/mantineStyles.ts). The unit
// test checks the imports statically; this checks the result: every Mantine
// class (`m_xxxxxxxx`) on screen, in the main windows and in the popups they
// open, has its rules on the page. A missing stylesheet would otherwise only
// show as an unstyled control.
const MANTINE_CLASSES_WITH_RULES = new Set(
  ['core/styles.css', 'dates/styles.css', 'notifications/styles.css', 'spotlight/styles.css'].flatMap((f) =>
    [...readFileSync(new URL(`../node_modules/@mantine/${f}`, import.meta.url), 'utf8').matchAll(/\.(m_[0-9a-f]{8})/g)].map((m) => m[1]!),
  ),
);

/** Mantine classes in the DOM that no loaded stylesheet mentions, with the component each is on. */
async function unstyledMantineClasses(page: Page): Promise<string[]> {
  const { inDom, styled } = await page.evaluate(() => {
    // class → the component's static class beside it (mantine-Tabs-root), to name it in a failure.
    const inDom = new Map<string, string>();
    for (const el of document.querySelectorAll('[class*="m_"]')) {
      const name = [...el.classList].find((c) => c.startsWith('mantine-')) ?? '?';
      for (const c of el.classList) if (/^m_[0-9a-f]{8}$/.test(c) && !inDom.has(c)) inDom.set(c, name);
    }
    const styled = new Set<string>();
    const scan = (rules: CSSRuleList) => {
      for (const r of rules) {
        if (r instanceof CSSStyleRule) for (const m of r.selectorText.matchAll(/\.(m_[0-9a-f]{8})/g)) styled.add(m[1]!);
        if ('cssRules' in r) scan((r as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of document.styleSheets) scan(sheet.cssRules);
    return { inDom: [...inDom], styled: [...styled] };
  });
  const have = new Set(styled);
  return inDom.filter(([c]) => MANTINE_CLASSES_WITH_RULES.has(c) && !have.has(c)).map(([c, name]) => `.${c} (${name})`);
}

test('every Mantine component on screen has its stylesheet', async ({ page }) => {
  test.setTimeout(120_000);
  const failures: string[] = [];
  const check = async (where: string) => {
    for (const c of await unstyledMantineClasses(page)) failures.push(`${where}: ${c}`);
  };
  for (const path of AXE_SCREENS) {
    await start(page, `/c/00000000-0000-4000-8000-00000000c0de${path}`);
    await page.waitForTimeout(300);
    await check(path);
  }
  // Popups: a menu, the command palette, a combobox's list, QuickFill, the date picker, the bill's Items tab.
  await start(page);
  await page.getByRole('menubar').getByText('Vendors', { exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /Enter Bills/ })).toBeVisible();
  await check('Vendors menu');
  await page.getByRole('menuitem', { name: /Enter Bills/ }).click();
  const form = page.getByTestId('form-bill');
  await form.getByRole('combobox', { name: 'Terms' }).click();
  await expect(page.getByRole('option', { name: 'Net 15' })).toBeVisible();
  await check('Terms list');
  await page.getByRole('option', { name: 'Net 15' }).click();
  const vendor = form.getByRole('combobox', { name: 'Vendor' });
  await vendor.click();
  await vendor.pressSequentially('bo');
  await expect(page.getByRole('dialog').getByRole('listbox')).toBeVisible();
  await page.waitForTimeout(200);
  await check('Vendor QuickFill');
  await page.keyboard.press('Tab');
  await form.getByRole('tab', { name: /Items/ }).click();
  await check('Items tab');
  await form.getByRole('button', { name: 'Open calendar' }).first().click();
  const calendar = page.locator('.mantine-Popover-dropdown').filter({ has: page.locator('.mantine-DatePicker-month') });
  await expect(calendar).toBeVisible();
  await check('date picker');
  await form.getByRole('heading', { name: 'Bill' }).click(); // outside: closes the calendar
  await expect(calendar).toBeHidden();
  await page.locator('[aria-label="Close Enter Bills"]').click(); // unsaved: it asks first
  await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toBeVisible();
  await check('unsaved-changes dialog');
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await page.getByRole('button', { name: /^Search/ }).click();
  await expect(page.getByPlaceholder(/Go to a form/)).toBeVisible();
  await check('command palette');
  expect(failures).toEqual([]);
});

test("Esc in a date field's calendar closes the calendar, not the window", async ({ page }) => {
  await start(page, '/c/00000000-0000-4000-8000-00000000c0de/forms/bill/new');
  const form = page.getByTestId('form-bill');
  await form.getByRole('textbox', { name: 'Memo', exact: true }).fill('unsaved');
  // Opened from its button: Esc inside the calendar.
  await form.getByRole('button', { name: 'Open calendar' }).first().click();
  await expect(page.locator('.mantine-DatePicker-calendar, .mantine-DatePicker-levelsGroup').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.mantine-DatePicker-levelsGroup')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toHaveCount(0);
  // Opened from the keyboard (Alt+↓) with the caret in the field.
  const date = form.getByRole('textbox', { name: 'Date', exact: true });
  await date.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.locator('.mantine-DatePicker-levelsGroup')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.mantine-DatePicker-levelsGroup')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toHaveCount(0);
  await expect(form).toBeVisible();
});

test('LibreHours: mint a push token (shown once), revoke it in the app dialog, then pull with a saved key', async ({ page }) => {
  await start(page, `${CO}/librehours`);
  const win = page.getByTestId('librehours');
  await expect(win.getByTestId('pairing')).toContainText('Paired with LibreHours');
  const push = win.getByTestId('push-section');
  await expect(push.getByTestId('token-row')).toHaveCount(1);
  await push.getByRole('button', { name: 'New token' }).click();
  const dialog = page.getByRole('dialog', { name: 'New token for LibreHours' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('LibreHours on the shop PC');
  await dialog.getByRole('button', { name: 'Mint token' }).click();
  const minted = page.getByTestId('minted-token');
  await expect(minted.getByRole('textbox', { name: 'Token' })).toHaveValue(/^lbi_/);
  await expect(minted).toContainText('only time the token is shown');
  await expect(minted).toContainText('LIBREBOOKS_TOKEN');
  await minted.getByRole('button', { name: 'Done' }).click();
  await expect(push.getByTestId('token-row')).toHaveCount(2);
  await push.getByRole('button', { name: 'Revoke LibreHours on the shop PC' }).click();
  const confirm = page.getByTestId('confirm-dialog');
  await expect(confirm).toContainText('Revoke "LibreHours on the shop PC"?');
  await confirm.getByRole('button', { name: 'Revoke' }).click();
  await expect(push.getByTestId('token-row')).toHaveCount(1);

  // Pull: the address is a setting; the key is saved on its own and never shown back.
  await win.getByText('Pull', { exact: true }).click();
  await expect(win.getByTestId('mode-help')).toContainText('Nothing has to reach this server');
  await expect(win.getByTestId('push-section')).toHaveCount(0);
  const pull = win.getByTestId('pull-section');
  await pull.getByRole('textbox', { name: "LibreHours' address" }).fill('https://time.example.com');
  await expect(win.getByRole('button', { name: 'Fetch now' })).toBeDisabled();
  await win.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('LibreHours settings saved.')).toBeVisible();
  await win.getByRole('button', { name: 'Fetch now' }).click();
  await expect(win.getByTestId('fetch-error')).toContainText("LibreHours' key isn't saved");
  await expect(pull.getByTestId('key-state')).toHaveText('Not set');
  await pull.getByLabel(/LibreHours' exchange key/).fill('lhx_0123456789abcdefghijklmnop');
  await pull.getByRole('button', { name: 'Save key' }).click();
  await expect(pull.getByTestId('key-state')).toHaveText('Saved');
  await expect(pull.getByLabel(/LibreHours' exchange key/)).toHaveValue('');
  await win.getByRole('button', { name: 'Fetch now' }).click();
  await expect(win.getByTestId('fetch-result')).toContainText('3 records from LibreHours (1 refused)');
  await page.screenshot({ path: test.info().outputPath('librehours-desktop.png'), fullPage: true });
});

test('time from LibreHours says so, with a link to the entry', async ({ page }) => {
  await start(page, `${CO}/txns/00000000-0000-4000-9e00-00000000a0a5`);
  const note = page.getByTestId('hours-origin');
  await expect(note).toContainText('From LibreHours');
  await expect(note).toContainText('go back to LibreHours');
  await expect(note).toContainText('Approved by Jordan Lee');
  const link = note.getByRole('link', { name: 'Open the entry in LibreHours' });
  await expect(link).toHaveAttribute('href', /time\.juniperhill\.example\/entries\//);
  await expect(link).toHaveAttribute('target', '_blank');
});
