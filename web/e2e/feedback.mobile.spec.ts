import { expect, test } from '@playwright/test';

// Feedback mode on a phone (375px): the header's icon, a tap picks.
test('tap Feedback, tap what it is about, send it', async ({ page }) => {
  await page.goto('/?fixtures=1&latency=0');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.getByTestId('feedback-button').tap();
  const banner = page.getByTestId('feedback-banner');
  await expect(banner).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath('feedback-picking-375.png') });

  await page.getByText('Bank and credit card accounts').tap();
  const dialog = page.getByRole('dialog', { name: 'Send feedback' });
  await expect(dialog).toBeVisible();
  await expect(banner).toBeHidden();
  await dialog.getByRole('textbox', { name: 'What do you think?' }).fill('Hard to read on my phone.');
  await dialog.getByRole('button', { name: 'Send' }).tap();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Thanks: your feedback was sent.')).toBeVisible();
});
