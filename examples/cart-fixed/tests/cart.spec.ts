// The cart example with mustfail's fix suggestions applied (docs/phase-2-fix-suggestions.md).
// Each suggested line is copied exactly as mustfail printed it; test/e2e.js checks that, and that every
// test here comes out strong.
import { test, expect } from '@playwright/test';
test('cart page loads', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Your cart' })).toBeVisible();
  await expect(page.locator('#items')).toContainText('Beans');
  await expect(page.locator('#total')).toHaveText('42.00');
});
test('shows cart items', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('listitem').first()).toContainText('Beans');
});
test('shows correct total', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#total')).toHaveText('42.00');
  await expect(page.getByRole('listitem')).toHaveCount(2);
});
test('checkout works', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Checkout' }).click();
  await expect(page.locator('#done')).toHaveText('Order placed');
});
test('coupon can be entered', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Coupon').fill('SAVE10');
  await expect(page.getByLabel('Coupon')).toHaveValue('SAVE10');
  await expect(page.locator('#items')).toContainText('Beans');
  await expect(page.locator('#total')).toHaveText('42.00');
});
test('no assertion at all', async ({ page }) => {
  await page.goto('/');
  const saved = page.waitForResponse(r => r.url().includes('/api/checkout') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Checkout' }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page.locator('#items')).toContainText('Beans');
});
