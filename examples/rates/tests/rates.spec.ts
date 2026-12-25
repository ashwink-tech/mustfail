import { test, expect } from '@playwright/test';
test('shows the dollar rate', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('USD').locator('.rate')).toHaveText('83.2');
});
test('shows the dollar rate, in an outage too', { tag: '@survives-outage' }, async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('USD').locator('.rate')).toHaveText('83.2');
});
test('page opens @survives-outage', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Exchange rates' })).toBeVisible();
});
test.describe('alerts', { tag: '@survives-outage' }, () => {
  test('an alert is queued', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('EUR').locator('.rate')).toHaveText('90.5');
    await page.getByRole('button', { name: 'Alert me' }).click();
    await expect(page.getByRole('status')).toHaveText('Alert set');
  });
  test('checks nothing', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Alert me' }).click();
  });
});
test('opens the page with no fallback', async ({ page }) => {
  await page.goto('/strict');
  await expect(page.getByRole('heading', { name: "Today's rates" })).toBeVisible();
});
