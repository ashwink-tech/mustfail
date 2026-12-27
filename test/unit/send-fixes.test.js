'use strict';
// `mustfail upload --send-fixes`: the edits sent for decorative and weak tests, and that nothing is sent unasked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { fixesOf } = require('../../lib/send-fixes');
const { fixAll } = require('../../lib/fix');
const { upload } = require('../../lib/upload');

const SPEC = [
  "import { test, expect } from '@playwright/test';",
  "test('total', async ({ page }) => {",
  "  await page.goto('/');",
  "  await expect(page.locator('#total')).toBeVisible();",
  '});',
  "test('name', async ({ page }) => {",
  "  await page.goto('/');",
  '});', ''].join('\n');
const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
function repo(spec = SPEC) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-send-'));
  fs.mkdirSync(path.join(dir, 'web', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'web', 'tests', 'a.spec.ts'), spec);
  git(dir, 'init', '-q');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  return dir;
}
const rewrite = { kind: 'check-value', why: 'w', code: 'c', edits: [{ op: 'replace', at: 'a.spec.ts:4', before: "  await expect(page.locator('#total')).toBeVisible();", after: "  await expect(page.locator('#total')).toHaveText('42.00');" }] };
const added = line => ({ kind: 'add-check', why: 'w', code: 'c', edits: [{ op: 'insert-end-of-test', file: 'a.spec.ts', line, text: "await expect(page.locator('#name')).toHaveText('Asha');" }] });
const result = (title, grade, line, suggestions) => ({ key: title, title, file: 'a.spec.ts', line, grade, reason: 'r', suggestions });
const RESULTS = [
  result('total', 'weak', 2, [rewrite, added(2)]),
  result('name', 'decorative', 6, [added(6)]),
  result('judgment', 'weak', 6, [{ kind: 'check-write', why: 'w', code: 'c' }]),
  result('other', 'no data check', 6, [added(6)]),
];

test('fixesOf: decorative and weak tests only, with paths from the repository, line by line edits and the file\'s blob', () => {
  const dir = repo();
  const { found, weak } = fixesOf(RESULTS, { cwd: path.join(dir, 'web'), root: 'tests' });
  assert.equal(weak, 2, 'a fix that needs judgment is not counted');
  assert.deepEqual([...found.keys()], ['total', 'name']);
  const blob = git(dir, 'rev-parse', 'HEAD:web/tests/a.spec.ts');
  assert.deepEqual(found.get('total'), { kinds: ['check-value', 'add-check'], files: [{ path: 'web/tests/a.spec.ts', blob, edits: [
    { op: 'replace', line: 4, before: rewrite.edits[0].before, text: rewrite.edits[0].after },
    { op: 'insert', line: 5, before: '});', text: "  await expect(page.locator('#name')).toHaveText('Asha');" }] }] });
  assert.equal(fs.readFileSync(path.join(dir, 'web', 'tests', 'a.spec.ts'), 'utf8'), SPEC, 'nothing is written');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the edits, applied bottom up, give what `mustfail fix` writes', () => {
  const dir = repo();
  const { changed, edits } = fixAll([RESULTS[0]], path.join(dir, 'web', 'tests'), { write: false });
  const lines = SPEC.split('\n');
  for (const e of edits['a.spec.ts'].slice().reverse()) {
    assert.equal(lines[e.line - 1], e.before);
    lines.splice(e.line - 1, e.op === 'insert' ? 0 : 1, ...(e.op === 'delete' ? [] : e.text.split('\n')));
  }
  assert.equal(lines.join('\n'), changed['a.spec.ts']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fixesOf: nothing for a file git does not have as it is on disk, or outside a repository', () => {
  const dir = repo();
  fs.appendFileSync(path.join(dir, 'web', 'tests', 'a.spec.ts'), '// changed\n');
  assert.equal(fixesOf(RESULTS, { cwd: path.join(dir, 'web'), root: 'tests' }).found.size, 0);
  fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
  assert.equal(fixesOf(RESULTS, { cwd: path.join(dir, 'web'), root: 'tests' }).found.size, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('upload: fix code leaves the machine only with --send-fixes or MUSTFAIL_SEND_FIXES', async () => {
  const dir = repo();
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push(init.body); return Response.json({ run: 1 }, { status: 201 }); };
  const send = (env = {}, more = {}) => upload({ report: { meta: { root: 'web/tests' }, results: RESULTS }, server: 'https://cloud.test', key: 'k', env: { MUSTFAIL_PROJECT: 'shop', ...env }, cwd: dir, fetchImpl, ...more });
  assert.equal((await send()).fixes, null);
  assert.equal((await send({ MUSTFAIL_SEND_FIXES: '0' })).fixes, null);
  for (const body of sent) assert.ok(!/toHaveText|Asha|toBeVisible/.test(body));
  const r = await send({}, { sendFixes: true });
  assert.equal(r.fixes, 'Fixes: sent the code for 2 of 2 decorative or weak tests.');
  await send({ MUSTFAIL_SEND_FIXES: '1' });
  for (const body of sent.slice(2)) assert.deepEqual(JSON.parse(body).report.results.map(x => !!x.fix), [true, true, false, false]);
  fs.rmSync(dir, { recursive: true, force: true });
});
