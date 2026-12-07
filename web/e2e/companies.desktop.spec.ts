// A company's theme colour, and New company → From QuickBooks
// (plans/company-theme-and-new-from-qbd.md), in fixture mode.

import { expect, test, type Page } from '@playwright/test';

const primary = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mantine-primary-color-filled').trim());

test("a company's theme colour marks its windows and its row in the picker", async ({ page }) => {
  await page.goto('/?fixtures=1&latency=0&keymap=browser');
  await expect(page.getByRole('menubar', { name: 'Main menu' })).toBeVisible();
  const green = await primary(page);
  await expect(page.locator('html')).not.toHaveAttribute('data-company-color');

  await page.getByRole('menubar').getByText('Company', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Company Information' }).click();
  await page.getByRole('button', { name: 'Edit company information' }).click();
  const dialog = page.getByRole('dialog', { name: 'Company information' });
  const colours = dialog.getByRole('radiogroup', { name: 'Theme colour' });
  await expect(colours.getByRole('radio', { name: 'Green (LibreBooks)' })).toHaveAttribute('aria-checked', 'true');
  // Arrow keys move the choice, as in any radio group.
  await colours.getByRole('radio', { name: 'Green (LibreBooks)' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(colours.getByRole('radio', { name: 'Blue' })).toHaveAttribute('aria-checked', 'true');
  await colours.getByRole('radio', { name: 'Indigo' }).click();
  await expect(colours.getByRole('radio', { name: 'Indigo' })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Company information saved.')).toBeVisible();

  await expect(page.locator('html')).toHaveAttribute('data-company-color', 'indigo');
  await expect.poll(() => primary(page)).not.toBe(green);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml,/);
  await page.screenshot({ path: test.info().outputPath('company-indigo.png') });

  // Leaving the company drops its colour; the picker shows each company in its own.
  await page.getByRole('button', { name: 'Signed in as Demo User' }).click();
  await page.getByRole('menuitem', { name: 'Open another company', exact: true }).click();
  await expect(page.getByTestId('company-picker')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-company-color');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/icon.svg');
});

test('New company → From QuickBooks reads the company, makes it with its connection, and starts the import', async ({ page }) => {
  await page.goto('/companies?fixtures=1&latency=0&keymap=browser');
  const picker = page.getByTestId('company-picker');
  await picker.getByRole('button', { name: 'New company…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New company' });
  await dialog.getByText('From QuickBooks', { exact: true }).click();
  // Fixture mode has no SDK, so the bridge is the way in; nothing to read until it's filled in.
  const read = dialog.getByRole('button', { name: 'Read from QuickBooks' });
  await expect(read).toBeDisabled();
  await expect(dialog.getByRole('textbox', { name: 'Company name' })).toHaveCount(0);
  await dialog.getByRole('textbox', { name: 'Bridge URL' }).fill('http://192.168.1.40:8750');
  await dialog.getByLabel('Bridge key').fill('sk-test-123');
  await read.click();
  await expect(dialog.getByTestId('qbd-read')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Company name' })).toHaveValue('Harbor Light Studio');
  await expect(dialog.getByRole('textbox', { name: 'Legal name' })).toHaveValue('Harbor Light Studio LLC');
  await expect(dialog.getByRole('textbox', { name: 'EIN' })).toHaveValue('94-1234567');
  // The colour is chosen here; QuickBooks has none.
  await dialog.getByRole('radiogroup', { name: 'Theme colour' }).getByRole('radio', { name: 'Orange' }).click();
  await expect(dialog.getByRole('checkbox', { name: 'Import the lists and transactions now' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Create company' }).click();

  await expect(page).toHaveURL(/\/c\/[0-9a-f-]+\/import\/qbd/);
  await expect(page).toHaveTitle(/Harbor Light Studio/);
  await expect(page.getByText(/"Harbor Light Studio" is ready, and its lists and transactions are coming in from QuickBooks/)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-company-color', 'orange');
});

test('New company → From QuickBooks with the Web Connector names the company and opens its set-up', async ({ page }) => {
  await page.goto('/companies?fixtures=1&latency=0&keymap=browser');
  await page.getByTestId('company-picker').getByRole('button', { name: 'New company…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New company' });
  await dialog.getByText('From QuickBooks', { exact: true }).click();
  await dialog.getByText('Web Connector', { exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Read from QuickBooks' })).toHaveCount(0);
  await dialog.getByRole('textbox', { name: 'Company name' }).fill('Polled Co');
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]+\/import\/qbd\?tab=settings/);
  await expect(page.getByText(/"Polled Co" is ready\. Download its \.qwc file/)).toBeVisible();
});
