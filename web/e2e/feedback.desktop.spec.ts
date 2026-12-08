import { expect, test, type Page } from '@playwright/test';

// Feedback mode (plans/feedback.md), in fixture mode (which collects feedback).
async function start(page: Page, path = '/') {
  await page.goto(`${path}?fixtures=1&latency=0&keymap=browser`);
  await expect(page.getByRole('menubar', { name: 'Main menu' })).toBeVisible();
}

test('point at a button, say something, see it in My Feedback', async ({ page }) => {
  await start(page);
  const button = page.getByTestId('feedback-button');
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('feedback-banner')).toBeVisible();

  // Pointing at Enter Bills outlines it; clicking picks it instead of opening the form.
  const enterBills = page.getByRole('region', { name: 'Workflow' }).getByRole('button', { name: 'Enter Bills' });
  await enterBills.hover();
  await expect(page.locator('.lb-feedback-outline')).toContainText('Enter Bills');
  await enterBills.click();
  const dialog = page.getByRole('dialog', { name: 'Send feedback' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('“Enter Bills” in Home');
  await expect(page.getByRole('tab', { name: /Enter Bills/ })).toHaveCount(0);
  await expect(page.getByTestId('feedback-banner')).toBeHidden();
  await expect(dialog.getByRole('img', { name: 'The screenshot that will be sent' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('feedback-dialog.png') });

  const send = dialog.getByRole('button', { name: 'Send' });
  await expect(send).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'What do you think?' }).fill('I expected this to remember my last vendor.');
  await send.click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'See My Feedback' }).click();

  const mine = page.getByTestId('my-feedback');
  await expect(mine).toBeVisible();
  const item = mine.getByTestId('feedback-item').first();
  await expect(item).toContainText('I expected this to remember my last vendor.');
  await expect(item).toContainText('“Enter Bills” in Home');
  await expect(item.getByTestId('feedback-status')).toHaveText('Open');
  await expect(item.getByRole('img', { name: 'The screenshot sent with it' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('my-feedback.png') });
});

test('Esc leaves feedback mode, and the page works again', async ({ page }) => {
  await start(page);
  await page.getByTestId('feedback-button').click();
  await expect(page.getByTestId('feedback-banner')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('feedback-banner')).toBeHidden();
  await page.getByRole('region', { name: 'Workflow' }).getByRole('button', { name: 'Enter Bills' }).click();
  await expect(page.getByRole('tab', { name: /Enter Bills/ })).toBeVisible();
});

test('feedback about the whole page, without the screenshot', async ({ page }) => {
  await start(page);
  await page.getByTestId('feedback-button').click();
  await page.getByTestId('feedback-banner').getByRole('button', { name: 'The whole page' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send feedback' });
  await expect(dialog).toContainText('About this page');
  await dialog.getByRole('checkbox', { name: 'Include this screenshot' }).uncheck();
  await expect(dialog.getByRole('img', { name: 'The screenshot that will be sent' })).toHaveCount(0);
  await dialog.getByRole('textbox', { name: 'What do you think?' }).fill('Too many menus.');
  await dialog.getByRole('button', { name: 'Send' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: /signed in as/ }).click();
  await page.getByRole('menuitem', { name: 'My Feedback' }).click();
  const item = page.getByTestId('feedback-item').first();
  await expect(item).toContainText('Too many menus.');
  await expect(item.getByRole('img', { name: 'The screenshot sent with it' })).toHaveCount(0);
});
