#!/usr/bin/env node
'use strict';
// Setups that break in the fault runs, end to end. One test leaves state behind whenever it fails, and that breaks the
// setup of every test after it: in beforeEach before a page opens, in beforeAll, and in serial groups. Each must be
// retried and graded. Then a setup that never works again, which must not pass. Uses the app of examples/rates.
const fs = require('fs'), os = require('os'), path = require('path');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..'), RATES = path.join(ROOT, 'examples', 'rates');
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-setup-')));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
fs.symlinkSync(path.join(ROOT, 'examples', 'cart', 'node_modules'), path.join(dir, 'node_modules'), 'junction');
fs.copyFileSync(path.join(RATES, 'server.js'), path.join(dir, 'server.js'));
fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"setups","private":true}');
// One worker: the order of the runs is what breaks them.
fs.writeFileSync(path.join(dir, 'playwright.config.ts'), fs.readFileSync(path.join(RATES, 'playwright.config.ts'), 'utf8').replace(/workers: \d+/, 'workers: 1'));
fs.mkdirSync(path.join(dir, 'tests'));

const FLAG = path.join(dir, 'left-behind');
const HEAD = `import { test, expect } from '@playwright/test';
import fs from 'fs';
const FLAG = ${JSON.stringify(FLAG)};
const clean = () => { if (fs.existsSync(FLAG)) throw new Error('state left behind'); };
const reads = async ({ page }) => { await page.goto('/strict'); await expect(page.locator('#first')).toHaveText('USD'); };
`;
const spec = (name, body) => fs.writeFileSync(path.join(dir, 'tests', name), HEAD + body);
function run(...args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mustfail.js'), 'run', '--yes', ...args], { cwd: dir, encoding: 'utf8', maxBuffer: 1e8 });
  const file = path.join(dir, '.mustfail', 'report.json');
  return { status: r.status, out: r.stdout + r.stderr, report: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
}

spec('a.spec.ts', "test('leaves state behind when it fails', async ({ page }) => { fs.writeFileSync(FLAG, ''); await reads({ page }); fs.rmSync(FLAG); });\n");
spec('b.spec.ts', "test.beforeEach(clean);\ntest('beforeEach', reads);\n");
spec('c.spec.ts', "test.beforeAll(clean);\ntest('beforeAll, first', reads);\ntest.describe('inner', () => { test('beforeAll, second', reads); });\n");
spec('d.spec.ts', "test.describe.configure({ mode: 'serial' });\ntest.beforeEach(clean);\ntest('serial, first', reads);\ntest('serial, second', reads);\n");
let r = run();
assert.equal(r.status, 0, r.out);
assert.deepEqual(r.report.results.map(x => `${x.title}: ${x.grade}`).sort(), ['beforeAll, first', 'beforeAll, second', 'beforeEach', 'leaves state behind when it fails', 'serial, first', 'serial, second'].map(t => `${t}: strong`), r.out);
assert.ok(r.report.lost.lost > 0 && r.report.lost.stillLost === 0, JSON.stringify(r.report.lost));
assert.match(r.report.lost.error, /state left behind/);
console.log(`ok   ${r.report.lost.lost} fault runs broke in setup, in beforeEach, beforeAll and serial groups: all retried and graded`);

for (const f of fs.readdirSync(path.join(dir, 'tests'))) fs.rmSync(path.join(dir, 'tests', f));
fs.rmSync(FLAG, { force: true });
spec('down.spec.ts', "test.beforeAll(() => { if (process.env.MUSTFAIL_MODE === 'fault') throw new Error('the database is down'); });\ntest('one', reads);\n");
r = run('--fail-on', 'decorative');
assert.equal(r.status, 2, r.out);
assert.match(r.out, /Every fault run broke in setup .* Nothing was graded\.\n {2}Error: the database is down/);
console.log('ok   a setup that never works again stops the run with exit code 2, and says why');
