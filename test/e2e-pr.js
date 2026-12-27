#!/usr/bin/env node
'use strict';
// End-to-end check of PR mode and saved grades, on a copy of the cart example in its own git repository:
//   run + save, then on a branch: a weakened helper, a new spec file, and a branch that changed no spec.
// The copy has a setup project other tests depend on, and a helper one spec imports. Exit code 1 on any difference.
//   node test/e2e-pr.js          CommonJS project
//   node test/e2e-pr.js --esm    the same as an ES-module project
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'mustfail.js');
const ESM = process.argv.includes('--esm');
const src = path.join(ROOT, 'examples', 'cart');
// Left as the system names it: a link on macOS, a short name (RUNNER~1) on Windows, where git reports the real path.
// The odd name checks path escaping.
const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-pr-')), 'shop (new) [1]');
// In CI this script may itself run for a pull request, whose variables name a branch this repository has not got.
// Each run adds to a summary file of ours, not to the summary of the CI job this script runs in.
// It comes with a plan; nothing listens on port 1, and a plan that cannot be checked counts as included.
const env = { ...process.env, GITHUB_STEP_SUMMARY: path.join(path.dirname(dir), 'summary.md'), MUSTFAIL_SERVER: 'http://127.0.0.1:1', MUSTFAIL_UPLOAD_KEY: 'test' };
for (const k of ['GITHUB_BASE_REF', 'CI_MERGE_REQUEST_DIFF_BASE_SHA', 'CI_MERGE_REQUEST_TARGET_BRANCH_NAME', 'BITBUCKET_PR_DESTINATION_BRANCH', 'CHANGE_TARGET']) delete env[k];

const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};
function mustfail(name, args, status) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 5 * 60 * 1000 });
  assert.equal(r.status, status, `${name}: exit ${r.status}, expected ${status}\n${r.stdout}${r.stderr}`);
  return r.stdout;
}
const summary = () => { const t = fs.readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'); fs.rmSync(env.GITHUB_STEP_SUMMARY); return t; };
const report = () => JSON.parse(fs.readFileSync(path.join(dir, '.mustfail', 'report.json'), 'utf8'));
const graded = () => Object.fromEntries(report().results.map(r => [r.title, r.grade]));
const savedGrades = () => JSON.parse(fs.readFileSync(path.join(dir, 'mustfail-grades.json'), 'utf8')).grades;

const ext = ESM ? 'mts' : 'ts';
const HELPER = strong => `import { expect, type Page } from '@playwright/test';
export async function checkTotal(page: Page) { await expect(page.locator('#total')).${strong ? "toHaveText('42.00')" : 'toBeVisible()'}; }
`;
fs.mkdirSync(dir);
fs.copyFileSync(path.join(src, 'server.js'), path.join(dir, 'server.cjs'));
write('.gitignore', 'node_modules\n.mustfail/\ntest-results/\n');
write('package.json', JSON.stringify({ name: 'shop', private: true, ...(ESM ? { type: 'module' } : {}) }));
write('playwright.config.ts', fs.readFileSync(path.join(src, 'playwright.config.ts'), 'utf8').replace('node server.js', 'node server.cjs')
  .replace('webServer:', `projects: [{ name: 'setup', testMatch: /setup\\.${ext}$/ }, { name: 'app', testMatch: /\\.spec\\.${ext}$/, dependencies: ['setup'] }],\n  webServer:`));
write(`tests/all.setup.${ext}`, "import { test } from '@playwright/test';\ntest('seed', async () => {});\n");
write(`tests/helpers/total.${ext}`, HELPER(true));
write(`tests/total.spec.${ext}`, `import { test } from '@playwright/test';
import { checkTotal } from './helpers/total${ESM ? '.mts' : ''}';
test('total is right', async ({ page }) => { await page.goto('/'); await checkTotal(page); });
`);
write(`tests/page.spec.${ext}`, `import { test, expect } from '@playwright/test';
test('page loads', async ({ page }) => { await page.goto('/'); await expect(page.getByRole('heading', { name: 'Your cart' })).toBeVisible(); });
`);
fs.symlinkSync(path.join(src, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'base');

mustfail('no saved grades yet', ['run', '--yes', '--fail-on', 'weaker'], 2);
mustfail('full run', ['run', '--yes'], 0);
const fullRunId = report().meta.id;
assert.match(fullRunId, /^[0-9a-f-]{36}$/);
assert.deepEqual(graded(), { 'page loads': 'decorative', 'total is right': 'strong' });
mustfail('save', ['save'], 0);
assert.deepEqual(savedGrades(), { [`app › page.spec.${ext} › page loads`]: 'decorative', [`app › total.spec.${ext} › total is right`]: 'strong' });
git('add', '-A'); git('commit', '-qm', 'grades');
console.log('ok   full run and save');

git('checkout', '-qb', 'feature');
write('server.cjs', fs.readFileSync(path.join(dir, 'server.cjs'), 'utf8') + '\n// app change\n');
let out = mustfail('app-only change', ['run', '--yes', '--changed', '--fail-on', 'weaker,decorative'], 0);
assert.match(out, /Nothing to grade/);
assert.deepEqual([report().results, report().meta.scope], [[], 'changed'], 'the full run\'s report is replaced');
assert.notEqual(report().meta.id, fullRunId, 'each run has an id of its own');
console.log('ok   a branch that changed no spec grades nothing and passes');

write(`tests/helpers/total.${ext}`, HELPER(false)); git('add', '-A'); git('commit', '-qm', 'loosen a check');
out = mustfail('weakened helper', ['run', '--yes', '--changed', '--fail-on', 'weaker'], 1);
assert.deepEqual(Object.keys(graded()), ['total is right'], 'only the spec that imports the helper is graded');
assert.match(out, /1 test got weaker than in mustfail-grades\.json/);
assert.match(out, /total is right: strong -> /);
// The same through a link to the project: git names the real folder, and a mismatch would read as "nothing changed".
const link = path.join(path.dirname(dir), 'link');
fs.symlinkSync(dir, link, 'junction');
mustfail('weakened helper, through a link', ['run', '--yes', '--changed', '--fail-on', 'weaker', '-c', path.join(link, 'playwright.config.ts')], 1);
assert.deepEqual(Object.keys(graded()), ['total is right']);
console.log('ok   a weakened helper fails its spec, and only that one runs');

// Another expected value that the app also meets. The test still catches a wrong total and stays strong: only the warning tells.
assert.match(summary(), /❌ 1 test got weaker[\s\S]*total is right/);
write(`tests/helpers/total.${ext}`, HELPER(true).replace("'42.00'", '/^42/'));
out = mustfail('changed expected value', ['run', '--yes', '--changed', '--fail-on', 'weaker'], 0);
assert.deepEqual(graded(), { 'total is right': 'strong' });
assert.match(out, /Warning: this branch changed the expected value of 1 assertion\.[^\n]*\n  helpers\/total\.m?ts:2  total is right\n      - expect\(page\.locator\('#total'\)\)\.toHaveText\('42\.00'\)\n      \+ [^\n]*\/\^42\/\)\n/);
assert.match(summary(), /✅ no test got weaker · ⚠️ 1 expected value changed[\s\S]*helpers\/total/);
console.log('ok   a changed expected value in a helper is a warning, and the run passes');

write(`tests/helpers/total.${ext}`, HELPER(true));
write(`tests/new caf\u00e9.spec.${ext}`, fs.readFileSync(path.join(dir, `tests/page.spec.${ext}`), 'utf8').replace('page loads', 'new page loads'));
mustfail('new spec', ['run', '--yes', '--changed=main', '--fail-on', 'weaker'], 0);
assert.deepEqual(graded(), { 'new page loads': 'decorative' }, 'a new spec file git does not track yet is graded');
mustfail('save after a partial run', ['save'], 0);
assert.deepEqual(Object.values(savedGrades()), ['decorative', 'decorative', 'strong'], 'grades of tests that did not run are kept');
assert.deepEqual(fs.readdirSync(dir).filter(f => f.startsWith('playwright.mustfail')), [], 'no temporary config is left');
git('add', '-A'); git('commit', '-qm', 'new spec');
mustfail('committed new spec', ['run', '--yes', '--changed=main', '--fail-on', 'weaker'], 0);
assert.deepEqual(graded(), { 'new page loads': 'decorative' }, 'a file name outside ASCII is found once committed too');
console.log('ok   a new spec is graded, passes "weaker", and is saved beside the others');

// The app down: no test can be judged. That is no pass, and `save` must not write those grades over the known ones.
const server = fs.readFileSync(path.join(dir, 'server.cjs'), 'utf8'), keep = savedGrades();
write('server.cjs', "require('http').createServer((q, r) => { r.statusCode = 503; r.end('down'); }).listen(4123);\n");
out = mustfail('app down', ['run', '--yes', '--fail-on', 'weaker'], 2);
assert.match(out, /too few tests could be judged/);
assert.match(summary(), /⚠️ too few tests could be judged/);
mustfail('save with the app down', ['save'], 2);
assert.deepEqual(savedGrades(), keep);
write('server.cjs', server);
mustfail('saved without an experimental fault', ['run', '--yes', '--fail-on', 'weaker', '--experimental', 'halve-list'], 2);
console.log('ok   with the app down the run does not pass, and the saved grades stay');

// The setup project: every test depends on it and none imports it, so it is named and not graded.
git('checkout', '-q', 'main'); git('checkout', '-qb', 'seed');
write(`tests/helpers/seed.${ext}`, 'export const rows = 1;\n');
write(`tests/all.setup.${ext}`, `import { test } from '@playwright/test';\nimport { rows } from './helpers/seed${ESM ? '.mts' : ''}';\ntest('seed', async () => { void rows; });\n`);
out = mustfail('changed setup', ['run', '--yes', '--changed=main'], 0);
assert.match(out, /all\.setup\.m?ts changed too[\s\S]*Nothing to grade/);
assert.match(summary(), /nothing to grade/);
git('add', '-A'); git('commit', '-qm', 'setup');
write(`tests/helpers/seed.${ext}`, 'export const rows = 2;\n');
out = mustfail('changed setup helper', ['run', '--yes', '--changed=seed'], 0);
assert.match(out, /all\.setup\.m?ts changed too[\s\S]*Nothing to grade/, 'a setup file whose import changed is named');
write(`tests/helpers/seed.${ext}`, 'export const rows = 1;\n');
write(`tests/page.spec.${ext}`, fs.readFileSync(path.join(dir, `tests/page.spec.${ext}`), 'utf8').replace('page loads', 'page opens'));
out = mustfail('renamed test', ['run', '--yes', '--changed=seed', '--fail-on', 'weaker'], 0);
assert.match(out, /1 spec file\n/);
assert.doesNotMatch(out, /changed too/, 'an unchanged setup file is not named');
assert.match(out, /no longer there[^\n]*1 test\.\n[^\n]*page loads: was decorative/);
fs.rmSync(env.GITHUB_STEP_SUMMARY, { force: true });
delete env.MUSTFAIL_UPLOAD_KEY;
out = mustfail('nothing past the base', ['run', '--yes', '--changed=HEAD', '-c', 'playwright.config.ts', '--', '--grep', 'total'], 0);
assert.match(out, /Nothing to grade[\s\S]*no branch to compare/);
assert.match(out, /Grades not added to the GitHub summary page[^\n]*MUSTFAIL_UPLOAD_KEY/);
assert.ok(!fs.existsSync(env.GITHUB_STEP_SUMMARY), 'no summary without a plan');
console.log('ok   a changed setup project is named, not graded; a renamed test is listed');
fs.rmSync(path.dirname(dir), { recursive: true, force: true });
