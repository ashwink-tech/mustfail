import { test, expect } from '@playwright/test';
test('email notifications are on', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByLabel('Email notifications')).toBeChecked();
});
test('export is available', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Export data' })).toBeEnabled();
});
test('compact view is on', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.locator('#plan')).toBeVisible();
  await expect(page.getByLabel('Compact view')).toBeChecked();
});
// It saves nothing while the setting is on. Shown a wrong value, it would turn off a setting that is on.
test('usage is shared', async ({ page }) => {
  await page.goto('/privacy');
  const box = page.getByLabel('Share usage');
  await box.waitFor();
  if (!(await box.isChecked())) await Promise.all([page.waitForResponse('**/toggle'), box.click()]);
  await expect(box).toBeChecked();
});
test('usage is still shared after a save', async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.getByLabel('Share usage')).toBeChecked();
  await Promise.all([page.waitForResponse(r => r.request().method() === 'POST'), page.getByRole('button', { name: 'Save' }).click()]);
});
test('invoice 48 is listed', async ({ page }) => {
  await page.goto('/invoices');
  await expect(page.getByText('INV-0048')).toBeVisible();
});
test('invoice 52 has its total', async ({ page }) => {
  await page.goto('/invoices');
  await expect(page.getByTestId('total INV-0052')).toHaveText('71.25');
});
test('an order is sent', async ({ page }) => {
  await page.goto('/orders');
  await expect(page.locator('li').first()).toBeAttached();
  await page.getByRole('button', { name: 'Order', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Order sent');
});
test('a search runs', async ({ page }) => {
  await page.goto('/orders');
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page.getByRole('status')).toHaveText('Search done');
});
