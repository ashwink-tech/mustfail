#!/usr/bin/env node
'use strict';
// End-to-end check of `mustfail prove`: a copy of the cart example in its own git repository, whose cart shows a wrong
// total, and a branch that fixes it. Both copies of the app run at once. Exit code 1 on any difference.
//   node test/e2e-prove.js          CommonJS project
//   node test/e2e-prove.js --esm    the same as an ES-module project
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..'), CART = path.join(ROOT, 'examples', 'cart');
const ESM = process.argv.includes('--esm'), ext = ESM ? 'mts' : 'ts';
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-prove-')), dir = path.join(top, 'shop');
const OLD = 'http://localhost:4140', DOWN = 'http://localhost:4141', BROKEN = 'http://localhost:4142';
const env = { ...process.env };
for (const k of ['GITHUB_BASE_REF', 'CI_MERGE_REQUEST_DIFF_BASE_SHA', 'CI_MERGE_REQUEST_TARGET_BRANCH_NAME', 'BITBUCKET_PR_DESTINATION_BRANCH', 'CHANGE_TARGET']) delete env[k];

const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};
function prove(name, args, status) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mustfail.js'), 'prove', ...args], { cwd: dir, env, encoding: 'utf8', timeout: 5 * 60 * 1000 });
  assert.equal(r.status, status, `${name}: exit ${r.status}, expected ${status}\n${r.stdout}${r.stderr}`);
  return r.stdout + r.stderr;
}
const verdicts = () => Object.fromEntries(JSON.parse(fs.readFileSync(path.join(dir, '.mustfail', 'proof.json'), 'utf8')).results.map(r => [r.title, r.edited ? r.verdict : `${r.verdict}, not edited`]));

const app = fs.readFileSync(path.join(CART, 'server.js'), 'utf8').replace('.listen(4123)', '.listen(process.env.PORT || 4123)');
const head = "import { test, expect } from '@playwright/test';\n";
const OLD_TEST = "test('page loads', async ({ page }) => { await page.goto('/'); await expect(page.getByRole('heading', { name: 'Your cart' })).toBeVisible(); });\n";
fs.mkdirSync(dir);
write('.gitignore', 'node_modules\n.mustfail/\ntest-results/\nsigned-in.json\n');
write('package.json', JSON.stringify({ name: 'shop', private: true, ...(ESM ? { type: 'module' } : {}) }));
write('server.cjs', app.replace('total:42', 'total:40'));
// A project that signs in first, as many suites have. It fails unless it is sent to the same copy as the tests.
write('playwright.config.ts', fs.readFileSync(path.join(CART, 'playwright.config.ts'), 'utf8').replace('node server.js', 'node server.cjs')
  .replace('webServer:', `projects: [{ name: 'setup', testMatch: /setup\\.${ext}$/ }, { name: 'app', testMatch: /\\.spec\\.${ext}$/, dependencies: ['setup'], use: { storageState: 'signed-in.json' } }],\n  webServer:`));
write(`tests/all.setup.${ext}`, "import { test } from '@playwright/test';\ntest('sign in', async ({ page }) => { await page.goto('/'); await page.evaluate(() => localStorage.setItem('in', '1')); await page.context().storageState({ path: 'signed-in.json' }); });\n");
write(`tests/cart.spec.${ext}`, head + OLD_TEST);
fs.symlinkSync(path.join(CART, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'base');

// The app without the change, kept running from its own file, and a server that is up but broken.
fs.copyFileSync(path.join(dir, 'server.cjs'), path.join(top, 'old.cjs'));
fs.writeFileSync(path.join(top, 'broken.cjs'), "require('http').createServer((q, r) => { r.statusCode = 503; r.end('down'); }).listen(process.env.PORT);");
const servers = [['old.cjs', OLD], ['broken.cjs', BROKEN]].map(([f, url]) => spawn(process.execPath, [path.join(top, f)], { env: { ...process.env, PORT: new URL(url).port }, stdio: 'inherit' }));
process.on('exit', () => { for (const s of servers) s.kill(); fs.rmSync(top, { recursive: true, force: true, maxRetries: 5 }); });

async function main() {
  for (let i = 0; ; i++) { try { await fetch(OLD); await fetch(BROKEN); break; } catch (e) { if (i > 50) throw e; await new Promise(r => setTimeout(r, 100)); } }

  git('checkout', '-qb', 'fix');
  write('server.cjs', app);
  let out = prove('no test', ['--before', OLD, '--require-proof'], 1);
  assert.match(out, /No spec file changed since main/);

  write(`tests/cart.spec.${ext}`, `${head}${OLD_TEST}
test('total is right', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(() => localStorage.getItem('in'))).toBe('1');
  await expect(page.locator('#total')).toHaveText('42.00');
});
test('total is shown', async ({ page }) => { await page.goto('/'); await expect(page.locator('#total')).toBeVisible(); });
test('api total', async ({ request }) => { expect((await (await request.get('/api/cart')).json()).total).toBe(42); });
test('full address', async ({ page }) => { await page.goto('http://127.0.0.1:4123/'); await expect(page.locator('#total')).toHaveText('42.00'); });
test('api at a full address', async ({ request }) => { expect((await (await request.get('http://localhost:4123/api/cart')).json()).total).toBe(42); });
test('wrong everywhere', async ({ page }) => { await page.goto('/'); await expect(page.locator('#total')).toHaveText('1.00', { timeout: 500 }); });
test('new picture', async ({ page }) => { await page.goto('/'); await expect(page).toHaveScreenshot('cart.png', { timeout: 1000 }); });
`);
  out = prove('fix', ['--before', OLD, '--require-proof'], 0);
  assert.deepEqual(verdicts(), { 'page loads': 'passes, not edited', 'total is right': 'fails', 'total is shown': 'passes', 'api total': 'fails',
    'full address': 'unclear', 'api at a full address': 'unclear', 'wrong everywhere': 'unclear', 'new picture': 'unclear' }, out);
  assert.match(out, /2 fail without the change · 1 passes without it too · 4 not judged/);
  assert.match(out, /1 other test in these files passes both times/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'tests')).sort(), [`all.setup.${ext}`, `cart.spec.${ext}`], 'no snapshot is written from either copy');
  console.log('ok   a test of the fix fails without it; one that agrees with the bug, or never left the new copy, is named');

  out = prove('only a test that agrees with the bug', ['--before', OLD, '--require-proof', '--', '--grep', 'is shown'], 1);
  assert.match(out, /--require-proof: no test fails without the change/);
  prove('the same without --require-proof', ['--before', OLD, '--', '--grep', 'is shown'], 0);
  prove('none could be judged', ['--before', OLD, '--require-proof', '--', '--grep', 'full address'], 2);
  console.log('ok   --require-proof fails a branch with no proof');

  assert.match(prove('copy not started', ['--before', DOWN], 2), /Nothing answers at http:\/\/localhost:4141/);
  assert.match(prove('copy broken', ['--before', BROKEN], 2), /answers with an error \(503\)/);
  assert.match(prove('the same copy', ['--before', 'http://127.0.0.1:4123'], 2), /address your tests already use/);
  assert.match(prove('no address', [], 2), /needs --before/);
  console.log('ok   a copy that is down, broken or the same one stops the run');
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { for (const s of servers) s.kill(); });
