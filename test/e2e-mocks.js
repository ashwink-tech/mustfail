#!/usr/bin/env node
'use strict';
// Stale mocks, end to end: tests that mock calls beside tests that make them for real. The page and one mock agree on a
// field the API does not send. Then the same with the real calls made by API tests. The server logs every request, to
// show that a call the tests only mock never reaches it.
const fs = require('fs'), os = require('os'), path = require('path');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-mocks-')));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
fs.symlinkSync(path.join(ROOT, 'examples', 'cart', 'node_modules'), path.join(dir, 'node_modules'), 'junction');
const LOG = path.join(dir, 'requests.log');
const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
write('package.json', '{"name":"mocks","private":true}');
write('playwright.config.ts', fs.readFileSync(path.join(ROOT, 'examples', 'rates', 'playwright.config.ts'), 'utf8').replaceAll('4128', '4132'));
write('server.js', `const http = require('http'), fs = require('fs');
const page = \`<h1></h1><p id="price"></p><button>Delete</button><script>
fetch('/api/profile').then(r => r.json()).then(d => { document.querySelector('h1').textContent = d.user.full_name || 'Guest'; });
fetch('/api/plan').then(r => r.json()).then(d => { document.getElementById('price').textContent = d.price; });
document.querySelector('button').onclick = () => fetch('/api/plan', { method: 'DELETE' }).then(r => r.json()).then(d => { document.getElementById('price').textContent = d.status; });
</script>\`;
http.createServer((q, s) => {
  if (q.url.startsWith('/api/')) fs.appendFileSync(${JSON.stringify(LOG)}, q.method + ' ' + q.url + '\\n');
  const json = o => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(o)); };
  if (q.url === '/api/profile') return json({ user: { id: 1, fullName: 'Ann', visits: 3 } });
  if (q.url === '/api/plan') return json({ price: 42, seats: null });
  s.setHeader('content-type', 'text/html'); s.end(page);
}).listen(4132);
`);
write('tests/mocked.spec.ts', `import { test, expect } from '@playwright/test';
test('shows the name', async ({ page }) => {
  await page.route('**/api/profile', r => r.fulfill({ json: { user: { id: 9, full_name: 'Test User', visits: '3' } } }));
  await page.route('**/api/plan', r => (r.request().method() === 'DELETE' ? r.fulfill({ json: { status: 'deleted' } }) : r.fulfill({ json: { price: 10 } })));
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('Test User');
  await page.getByRole('button').click();
  await expect(page.locator('#price')).toHaveText('deleted');
});
`);
const REAL = { browser: `import { test, expect } from '@playwright/test';
test('shows the price', async ({ page }) => { await page.goto('/'); await expect(page.locator('#price')).toHaveText('42'); await expect(page.locator('h1')).toHaveText('Guest'); });
`, api: `import { test, expect } from '@playwright/test';
test('answers', async ({ request }) => { expect((await (await request.get('/api/profile')).json()).user.id).toBe(1); expect((await (await request.get('/api/plan')).json()).price).toBe(42); });
` };
function run(...args) {
  fs.rmSync(LOG, { force: true });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mustfail.js'), 'run', '--yes', ...args], { cwd: dir, encoding: 'utf8', maxBuffer: 1e8 });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  const requests = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n') : [];
  return { out, requests, report: JSON.parse(fs.readFileSync(path.join(dir, '.mustfail', 'report.json'), 'utf8')), html: fs.readFileSync(path.join(dir, '.mustfail', 'report.html'), 'utf8') };
}
const FIELDS = [
  { path: 'user.full_name', problem: 'missing', apiOnly: ['fullName'] },
  { path: 'user.visits', problem: 'type', mock: ['string'], api: ['number'] },
];

for (const [kind, args] of [['browser', []], ['api', ['--experimental', 'api-tests']]]) {
  write('tests/real.spec.ts', REAL[kind]);
  const { out, requests, report, html } = run(...args);
  assert.deepEqual(report.mocks.stale.map(s => [s.endpoint, s.fields]), [['GET /api/profile', FIELDS]], out);
  assert.deepEqual([report.mocks.matching, report.mocks.uncompared], [1, ['DELETE /api/plan']], out);
  assert.match(out, /STALE MOCKS[^]*`user\.full_name` is in the mock, but in no response the API sent\. The API sent `fullName`/);
  assert.match(html, /Stale mocks[^]*<code>user\.full_name<\/code>/);
  assert.ok(requests.length && requests.every(r => r.startsWith('GET ')), `a mocked delete must never reach the server: ${requests}`);
  assert.ok(!JSON.stringify(report.mocks).includes('Ann'), 'no values in the report');
  console.log(`ok   real calls from ${kind} tests: both differences found, and only GET requests reached the server (${requests.length})`);
}

fs.rmSync(path.join(dir, 'tests', 'real.spec.ts'));
const alone = run();
assert.deepEqual(alone.report.mocks, { stale: [], matching: 0, uncompared: ['GET /api/profile', 'GET /api/plan', 'DELETE /api/plan'] }, alone.out);
assert.deepEqual(alone.requests, [], 'a suite that mocks everything still sends nothing');
console.log('ok   every call mocked: the report names what it could not check, and no request reached the server');
