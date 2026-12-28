import { test, expect } from '@playwright/test';

// Three things mustfail guesses wrong about this API, and ../mustfail.config.json puts right.

// Changed like any number, 21 becomes 28, and the page deletes the seat of somebody else.
test('a seat on the page has its position', async ({ page, request }) => {
  const customer = `Customer ${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const { position } = await (await request.post('/api/seats', { data: { customer } })).json();
  await page.goto(`/seats?customer=${encodeURIComponent(customer)}`);
  const row = page.getByRole('listitem');
  await expect.soft(row.locator('b')).toHaveText(String(position));
  await row.getByRole('button').click({ timeout: 3000 });
  await expect(row).toHaveCount(0);
});
// A POST that saves nothing.
test('a search shows what it found', async ({ page }) => {
  await page.goto('/search');
  await expect(page.getByRole('listitem')).toHaveText('Buy milk');
});
// A session to book, not one to sign in to.
test('books a training session, and never sees whether it worked', async ({ page }) => {
  await page.goto('/training');
  await page.getByRole('button', { name: 'Book' }).click();
  await expect(page.getByText('Thank you')).toBeVisible();
});
