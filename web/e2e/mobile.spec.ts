import { expect, test, type Page } from '@playwright/test';

const CO = '/c/00000000-0000-4000-8000-00000000c0de';

async function start(page: Page, path = '/') {
  await page.goto(`${path}?fixtures=1&latency=0`);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

/** Nothing on the page may be wider than the phone. */
async function expectNoSideways(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test('home at 375px: bottom tabs, no sideways scrolling', async ({ page }) => {
  await start(page);
  await expect(page.getByText('Bank and credit card accounts')).toBeVisible();
  for (const label of ['Home', 'Customers', 'Banking', 'More']) {
    await expect(page.getByRole('navigation', { name: 'Main' }).getByText(label, { exact: true })).toBeVisible();
  }
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('home-375.png'), fullPage: true });
});

test('the + sheet starts a check; lines are cards', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Create' }).tap();
  await page.getByText('Write Check', { exact: true }).tap();
  const form = page.getByTestId('write-checks');
  await expect(form).toBeVisible();
  const expenses = form.getByRole('tabpanel', { name: 'Expenses' });
  await expect(expenses.getByText('Line 1')).toBeVisible();
  await expect(expenses.getByRole('button', { name: 'Add line' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Save & Close/ })).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('check-375.png') });
  // Back closes the window and returns to Home.
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await expect(page.getByText('Bank and credit card accounts')).toBeVisible();
});

test('the + sheet starts a bill; the header stacks and the lines are cards', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Create' }).tap();
  await page.getByText('Enter Bill', { exact: true }).tap();
  const form = page.getByTestId('form-bill');
  await expect(form).toBeVisible();
  await expect(form.getByRole('combobox', { name: 'Vendor' })).toBeVisible();
  await expect(form.getByRole('textbox', { name: 'Bill due' })).toBeVisible();
  await expect(form.getByRole('tabpanel', { name: 'Expenses' }).getByText('Line 1')).toBeVisible();
  await expect(page.getByRole('button', { name: /Save & Close/ })).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('bill-375.png') });
});

test('an invoice at 375px: customer, item cards and the totals fit', async ({ page }) => {
  await start(page, `${CO}/forms/invoice/new`);
  const form = page.getByTestId('form-invoice');
  await expect(form.getByRole('combobox', { name: 'Customer:Job' })).toBeVisible();
  await expect(form.getByText('Line 1')).toBeVisible();
  await expect(form.getByTestId('sales-totals').getByLabel('Total')).toHaveText('0.00');
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('invoice-375.png') });
});

test('a journal entry and a transfer at 375px', async ({ page }) => {
  await start(page, `${CO}/forms/journal/new`);
  const journal = page.getByTestId('form-journal');
  await expect(journal.getByTestId('journal-difference')).toHaveText('Balanced');
  await expect(journal.getByText('Line 1')).toBeVisible();
  await expectNoSideways(page);
  await page.goto(`${CO}/forms/transfer/new?fixtures=1&latency=0`);
  const transfer = page.getByTestId('form-transfer');
  await expect(transfer.getByRole('combobox', { name: 'Transfer from' })).toBeVisible();
  await expect(transfer.getByRole('textbox', { name: 'Transfer amount' })).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('transfer-375.png') });
});

test('reconcile at 375px: one column at a time, the difference stays in view', async ({ page }) => {
  const checking = '00000000-0000-4000-8000-000000000001';
  await start(page, `${CO}/accounts/${checking}/reconcile`);
  const begin = page.getByTestId('reconcile-begin');
  await begin.getByRole('textbox', { name: 'Ending balance' }).fill('1000');
  await page.keyboard.press('Tab');
  await begin.getByRole('button', { name: 'Continue' }).tap();
  const rec = page.getByTestId('reconcile');
  await expect(rec.getByTestId('reconcile-payments')).toBeVisible();
  await expect(rec.getByTestId('reconcile-deposits')).toHaveCount(0);
  await rec.getByText(/^Deposits \(\d+\)/).tap();
  await expect(rec.getByTestId('reconcile-deposits')).toBeVisible();
  await expect(rec.getByTestId('reconcile-summary').getByLabel('Difference')).toBeInViewport();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('reconcile-375.png') });
});

test('bank feeds at 375px: downloads as cards with Match / Add / Ignore', async ({ page }) => {
  await start(page, `${CO}/feeds?tab=queue`);
  const feeds = page.getByTestId('bank-feeds');
  const first = feeds.getByTestId('feed-row').first();
  await expect(first).toBeVisible();
  await expect(first.getByRole('button', { name: 'Match' })).toBeVisible();
  await expect(first.getByRole('button', { name: 'Ignore' })).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('feeds-375.png') });
});

test('banking → a register as a tappable list', async ({ page }) => {
  await start(page);
  await page.getByRole('navigation', { name: 'Main' }).getByText('Banking', { exact: true }).tap();
  await page.locator('[data-window="banking"]').getByText('Checking', { exact: true }).tap();
  const list = page.getByTestId('register-list');
  await expect(list).toBeVisible();
  await expect(list.getByRole('button', { name: /cleared/i }).first()).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('register-375.png') });
});

test('customers list → detail with transactions', async ({ page }) => {
  await start(page, `${CO}/customers`);
  await page.getByText('Acme Corp', { exact: true }).tap();
  await expect(page.getByRole('heading', { name: 'Acme Corp' })).toBeVisible();
  await expect(page.getByText('Transactions')).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('customer-375.png') });
  // The header's Back steps back to the list inside the window, then closes it.
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await expect(page.getByRole('textbox', { name: 'Find a customer' })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await expect(page.getByText('Bank and credit card accounts')).toBeVisible();
});

test('my account at 375px: passkeys and sessions fit', async ({ page }) => {
  await start(page, `${CO}/account`);
  const win = page.getByTestId('my-account');
  await expect(win.getByTestId('passkey-row')).toHaveCount(2);
  await expect(win.getByTestId('session-row')).toHaveCount(3);
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('account-375.png'), fullPage: true });
});

test('attachments at 375px: a camera button and the inbox as cards', async ({ page }) => {
  await start(page, `${CO}/attachments`);
  const win = page.getByTestId('attachments');
  await expect(win.getByRole('button', { name: 'Take a photo' })).toBeVisible();
  await expect(win.locator('input[type=file][capture]')).toHaveAttribute('accept', 'image/*');
  await expect(win.getByTestId('attachment-row')).toHaveCount(2);
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('attachments-375.png') });
});

test('users at 375px: the detail drawer fills the screen', async ({ page }) => {
  await start(page, `${CO}/admin/users`);
  await page.getByTestId('users').getByRole('row', { name: /Maya Okafor/ }).tap();
  await expect(page.getByTestId('user-detail')).toBeVisible();
  await expect(page.getByTestId('user-detail').getByRole('combobox', { name: 'Server role' })).toHaveValue('Bookkeeper');
  await expectNoSideways(page);
});

test('memorized list and server settings at 375px', async ({ page }) => {
  await start(page, `${CO}/memorized`);
  await expect(page.getByText('Nothing memorized yet')).toBeVisible();
  await expectNoSideways(page);
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await page.getByRole('navigation', { name: 'Main' }).getByText('More', { exact: true }).tap();
  await page.getByText('My Account', { exact: true }).tap();
  await expect(page.getByTestId('my-account')).toBeVisible();
});

test('a vendor editor at 375px: tabs, stacked fields, the sticky Save bar', async ({ page }) => {
  await start(page, `${CO}/lists/entities/new?kind=Vendor`);
  const editor = page.getByTestId('record-vendor');
  await expect(editor).toBeVisible();
  await editor.getByRole('textbox', { name: 'Vendor name' }).fill('Cascade Hardware');
  await editor.getByRole('tab', { name: 'Payment Settings' }).tap();
  await editor.getByRole('checkbox', { name: 'Vendor is eligible for a 1099' }).tap();
  await expect(page.getByRole('button', { name: /Save & Close/ })).toBeInViewport();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('vendor-editor-375.png') });
  await page.getByRole('button', { name: /Save & Close/ }).tap();
  await expect(page.getByText('Vendor "Cascade Hardware" saved.')).toBeVisible();
  await expect(editor).toBeHidden();
});

test('statement charges and a sales order at 375px: stacked fields, cards, no sideways scrolling', async ({ page }) => {
  await start(page, `${CO}/statement-charges`);
  const win = page.getByTestId('statement-charges');
  const customer = win.getByRole('combobox', { name: 'Customer:Job' });
  await customer.tap();
  await customer.pressSequentially('Nguyen');
  await page.getByRole('option', { name: /Nguyen, David/ }).tap();
  await expect(customer).toHaveValue('Nguyen, David');
  await expect(win.getByTestId('ar-row').first()).toBeVisible();
  await expect(win.getByTestId('charge-entry').getByRole('button', { name: 'Record' })).toBeVisible();
  // The customer field still has the focus, so its QuickFill list is open: it must fit the phone too.
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('statement-charges-375.png'), fullPage: true });
  await page.goto(`${CO}/forms/sales-order/new?fixtures=1&latency=0`);
  const so = page.getByTestId('form-sales-order');
  await expect(so.getByText('Non-posting')).toBeVisible();
  await expect(so.getByText('Line 1')).toBeVisible();
  await expectNoSideways(page);
});

test('a report scrolls sideways inside itself, not the page', async ({ page }) => {
  await start(page, `${CO}/reports/ProfitAndLoss`);
  await page.getByRole('combobox', { name: 'Dates' }).tap();
  await page.getByRole('option', { name: 'This Fiscal Year-to-date' }).tap();
  await expect(page.getByRole('combobox', { name: 'Dates' })).toHaveValue('This Fiscal Year-to-date');
  await expect(page.getByTestId('report-grid').getByText('Gross Profit')).toBeVisible();
  // The figures are on screen at 375px, not pushed off to the right.
  const amount = page.getByTestId('report-grid').getByRole('columnheader').nth(1);
  const box = await amount.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('report-375.png') });
});

test('a report at 375px exports from its overflow menu', async ({ page }) => {
  await start(page, `${CO}/reports/BalanceSheet`);
  await expect(page.getByTestId('report-grid').getByText('TOTAL ASSETS')).toBeVisible();
  await page.getByTestId('report-window').getByRole('button', { name: 'More actions' }).tap();
  const menu = page.getByRole('menu');
  for (const f of ['Excel workbook (.xlsx)', 'PDF (.pdf)', 'CSV (.csv)']) await expect(menu.getByRole('menuitem', { name: f })).toBeVisible();
  const pdf = page.waitForEvent('download');
  await menu.getByRole('menuitem', { name: 'PDF (.pdf)' }).tap();
  expect((await pdf).suggestedFilename()).toBe('Balance Sheet.pdf');
  await expectNoSideways(page);
});

test('payroll at 375px: a pay run and a paycheck fit the phone', async ({ page }) => {
  await start(page, `${CO}/forms/pay-employees/new`);
  const run = page.getByTestId('form-pay-employees');
  await expect(run.getByTestId('pay-run-row-Rivera, Sam')).toBeVisible();
  await expectNoSideways(page);
  await run.getByRole('textbox', { name: 'Hours for Rivera, Sam' }).fill('76');
  await run.getByTestId('pay-run-row-Lee, Jordan').getByRole('button', { name: 'Review' }).tap();
  await expect(run.getByTestId('pay-run-review-Lee, Jordan')).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('pay-run-375.png'), fullPage: true });
  await page.getByRole('button', { name: /Create Paychecks/ }).tap();
  await expect(page.getByRole('dialog', { name: 'Paychecks created' })).toBeVisible();

  await start(page, `${CO}/forms/paycheck/new`);
  const form = page.getByTestId('form-paycheck');
  await expect(form.getByRole('combobox', { name: 'Employee' })).toBeVisible();
  await expectNoSideways(page);
  await start(page, `${CO}/forms/pay-liabilities/new`);
  await expect(page.getByTestId('form-pay-liabilities').getByText('Federal Withholding')).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('pay-liabilities-375.png'), fullPage: true });
});

test('LibreHours at 375px: the settings and the token list fit', async ({ page }) => {
  await start(page, `${CO}/librehours`);
  const win = page.getByTestId('librehours');
  await expect(win.getByTestId('push-section').getByTestId('token-row')).toHaveCount(1);
  await win.getByText('Both', { exact: true }).tap();
  await expect(win.getByTestId('pull-section')).toBeVisible();
  await expectNoSideways(page);
  await page.screenshot({ path: test.info().outputPath('librehours-375.png'), fullPage: true });
});
