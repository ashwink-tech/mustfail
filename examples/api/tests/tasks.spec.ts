import { test as base, expect, request as api, type APIRequestContext } from '@playwright/test';

// A client of the suite's own, made once per worker, as larger API suites have.
const test = base.extend<{ made: number[] }, { client: APIRequestContext }>({
  client: [async ({}, use) => {
    const context = await api.newContext({ baseURL: 'http://localhost:4129', extraHTTPHeaders: { accept: 'application/json' } });
    await use(context);
    await context.dispose();
  }, { scope: 'worker' }],
  // Deletes what a test made, by the id the API gave it.
  made: async ({ request }, use) => {
    const ids: number[] = [];
    await use(ids);
    for (const id of ids) await request.delete(`/api/tasks/${id}`);
  },
});

test('lists the tasks', async ({ request }) => {
  const res = await request.get('/api/tasks');
  await expect(res).toBeOK();
  expect((await res.json()).tasks[0]).toMatchObject({ title: 'Buy milk', points: 3 });
});
test('the list answers 200', async ({ request }) => {
  expect((await request.get('/api/tasks')).status()).toBe(200);
});
test('the list can be read', async ({ request }) => {
  const res = await request.get('/api/tasks');
  await res.json();
});
test('every task has a title', async ({ client }) => {
  const res = await client.get('/api/tasks', { params: { page: 1 } });
  for (const task of (await res.json()).tasks) expect(task.title).toBeTruthy();
});
test('there are tasks', async ({ client }) => {
  const { tasks } = await (await client.get('/api/tasks')).json();
  expect(tasks.length).toBeGreaterThan(0);
});
test('creates a task', async ({ request, made }) => {
  const res = await request.post('/api/tasks', { data: { title: 'Call home', points: 2 } });
  expect(res.status()).toBe(201);
  const task = await res.json();
  made.push(task.id);
  expect(task.title).toBe('Call home');
  const again = await (await request.get(`/api/tasks/${task.id}`)).json();
  expect(again.title).toBe('Call home');
});
test('creates a task, and checks only that it answered', async ({ request, made }) => {
  const res = await request.post('/api/tasks', { data: { title: 'Water plants' } });
  expect(res.ok()).toBe(true);
  made.push((await res.json()).id);
});
test('marks a task done, and never looks', async ({ request, made }) => {
  const task = await (await request.post('/api/tasks', { data: { title: 'Sweep' } })).json();
  made.push(task.id);
  await request.patch(`/api/tasks/${task.id}`, { data: { done: true } });
  expect((await request.get(`/api/tasks/${task.id}`)).status()).toBe(200);
});
test('a task needs a title', async ({ request }) => {
  const res = await request.post('/api/tasks', { data: {} });
  expect(res.status()).toBe(422);
});
test.describe('with a task of its own', () => {
  let id: number;
  // Setup, not the test: it stays real in every run.
  test.beforeEach(async ({ request }) => { id = (await (await request.post('/api/tasks', { data: { title: 'Old' } })).json()).id; });
  test('deletes it', async ({ request }) => {
    expect((await request.delete(`/api/tasks/${id}`)).status()).toBe(204);
  });
});
// An id called `orderid`: changed like any other number, it would be another order's, and cleanup would delete that one.
test.describe('orders', () => {
  let orderid: number | undefined;
  test.afterEach(async ({ request }) => { if (orderid) await request.delete(`/api/orders/${orderid}`); orderid = undefined; });
  test('creates an order', async ({ request }) => {
    const order = await (await request.post('/api/orders', { data: { customer: 'Asha' } })).json();
    orderid = order.orderid;
    expect(order.customer).toBe('Asha');
  });
  test('lists the order it made', async ({ request }) => {
    orderid = (await (await request.post('/api/orders', { data: { customer: 'Ravi' } })).json()).orderid;
    const all = await (await request.get('/api/orders')).json();
    expect(all.map((o: { orderid: number }) => o.orderid)).toContain(orderid);
  });
  test('a deleted order is gone', async ({ request }) => {
    const order = await (await request.post('/api/orders', { data: { customer: 'Mira' } })).json();
    expect((await request.delete(`/api/orders/${order.orderid}`)).status()).toBe(204);
    expect((await request.get(`/api/orders/${order.orderid}`)).status()).toBe(404);
  });
});
// Deleted by a number, in the query, and once where mustfail cannot see it: in afterAll.
test.describe('invoices', () => {
  const later: number[] = [];
  let number: number | undefined;
  test.afterEach(async ({ request }) => { if (number) await request.delete('/api/invoices', { params: { number } }); number = undefined; });
  test.afterAll(async () => {
    const context = await api.newContext({ baseURL: 'http://localhost:4129' });
    for (const n of later.splice(0)) await context.delete('/api/invoices', { params: { number: n } });
    await context.dispose();
  });
  test('creates an invoice', async ({ request }) => {
    const invoice = await (await request.post('/api/invoices', { data: { customer: 'Asha' } })).json();
    number = invoice.number;
    expect(invoice.customer).toBe('Asha');
  });
  test('creates an invoice that afterAll deletes', async ({ request }) => {
    const invoice = await (await request.post('/api/invoices', { data: { customer: 'Ravi' } })).json();
    later.push(invoice.number);
    expect(invoice.customer).toBe('Ravi');
  });
});
// The page deletes by the number it was given, also after the check of a wrong number failed.
test('an invoice on the page has its number', async ({ page, request }) => {
  const customer = `Customer ${Date.now()}-${Math.random().toString(36).slice(2)}`; // fault runs can leave their row behind
  const { number } = await (await request.post('/api/invoices', { data: { customer } })).json();
  await page.goto('/invoices');
  const row = page.getByRole('listitem').filter({ hasText: customer });
  await expect.soft(row.locator('b')).toHaveText(String(number));
  await row.getByRole('button').click({ timeout: 3000 });
  await expect(row).toHaveCount(0);
});
test('a browser test that sets up through the API', async ({ page, request, made }, testInfo) => {
  // A name of its own: mustfail runs the test several times at once, and two rows with one name would match the locator.
  const title = `Seen on the page, run ${testInfo.repeatEachIndex}`;
  const task = await (await request.post('/api/tasks', { data: { title } })).json();
  made.push(task.id);
  await page.goto('/');
  await expect(page.getByRole('listitem').filter({ hasText: title })).toBeVisible();
});
