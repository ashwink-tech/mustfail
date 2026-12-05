'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { fixAll, _internal: { testBodyEnd } } = require('../../lib/fix');

const suite = files => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-fix-'));
  for (const [f, src] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), src); }
  return dir;
};
const SPEC = [
  "import { test, expect } from '@playwright/test';",
  "test('loads', async ({ page }) => {",
  "  const name = `Attr-${Date.now()}`; // a } in a comment",
  "  await page.goto('/{not a brace}');",
  '  await expect(page.getByRole(\'heading\')).toBeVisible();',
  '});',
  "test('second', async ({ page }) => {",
  '  await page.goto("/");',
  '});', ''].join('\n');

test('testBodyEnd: braces in strings, template literals and comments do not count', () => {
  const lines = SPEC.split('\n');
  assert.equal(testBodyEnd(lines, 2), 5);
  assert.equal(testBodyEnd(lines, 7), 8);
});

test('fixAll: inserts at the end of the right test and rewrites lines in place', () => {
  const dir = suite({ 'a.spec.ts': SPEC });
  const results = [
    { title: 'loads', file: 'a.spec.ts', suggestions: [
      { kind: 'check-value', why: 'w', edits: [{ op: 'replace', at: 'a.spec.ts:5', before: "  await expect(page.getByRole('heading')).toBeVisible();", after: "  await expect(page.getByRole('heading')).toHaveText('Cart');" }] },
      { kind: 'add-check', why: 'w', edits: [{ op: 'insert-end-of-test', file: 'a.spec.ts', line: 2, text: "await expect(page.locator('#total')).toHaveText('42.00');" }] }] },
    { title: 'second', file: 'a.spec.ts', suggestions: [
      { kind: 'check-write', why: 'w', code: 'x' },
      { kind: 'add-check', why: 'w', edits: [{ op: 'insert-end-of-test', file: 'a.spec.ts', line: 7, text: "await expect(page.locator('#total')).toHaveText('42.00');" }] }] }];
  const { applied, skipped } = fixAll(results, dir);
  const out = fs.readFileSync(path.join(dir, 'a.spec.ts'), 'utf8').split('\n');
  assert.equal(out[4], "  await expect(page.getByRole('heading')).toHaveText('Cart');");
  assert.equal(out[5], "  await expect(page.locator('#total')).toHaveText('42.00');");
  assert.equal(out[6], '});');
  assert.equal(out[9], "  await expect(page.locator('#total')).toHaveText('42.00');");
  assert.equal(applied.length, 3);
  assert.deepEqual(skipped.map(s => [s.kind, s.reason]), [['check-write', 'needs your judgment']]);
});

test('fixAll: a line that changed since the run is skipped, and the file is left alone', () => {
  const dir = suite({ 'a.spec.ts': SPEC });
  const { applied, skipped, changed } = fixAll([{ title: 'loads', file: 'a.spec.ts', suggestions: [
    { kind: 'assert-not-wait', why: 'w', edits: [{ op: 'replace', at: 'a.spec.ts:5', before: '  await toast.waitFor();', after: '  await expect(toast).toBeVisible();' }] }] }], dir);
  assert.equal(applied.length, 0);
  assert.equal(skipped[0].reason, 'a.spec.ts:5 changed since the run');
  assert.deepEqual(changed, {});
  assert.equal(fs.readFileSync(path.join(dir, 'a.spec.ts'), 'utf8'), SPEC);
});

test('fixAll: a suggestion is applied whole or not at all', () => {
  const dir = suite({ 'a.spec.ts': SPEC });
  const { applied } = fixAll([{ title: 'loads', file: 'a.spec.ts', suggestions: [
    { kind: 'assert-not-wait', why: 'w', edits: [
      { op: 'replace', at: 'a.spec.ts:4', before: "  await page.goto('/{not a brace}');", after: '  changed' },
      { op: 'insert-after', at: 'a.spec.ts:5', before: 'something else', text: 'expect(x).toBe(true);' }] }] }], dir);
  assert.equal(applied.length, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'a.spec.ts'), 'utf8'), SPEC);
});

test('fixAll: running it twice adds nothing the second time', () => {
  const dir = suite({ 'a.spec.ts': SPEC });
  const results = [{ title: 'second', file: 'a.spec.ts', suggestions: [
    { kind: 'add-check', why: 'w', edits: [{ op: 'insert-end-of-test', file: 'a.spec.ts', line: 7, text: "await expect(page.locator('#total')).toHaveText('42.00');" }] }] }];
  fixAll(results, dir);
  const once = fs.readFileSync(path.join(dir, 'a.spec.ts'), 'utf8');
  const second = fixAll(results, dir);
  assert.equal(second.skipped[0].reason, 'already in the test');
  assert.equal(fs.readFileSync(path.join(dir, 'a.spec.ts'), 'utf8'), once);
});

test('fixAll: the same helper line suggested for two tests is changed once', () => {
  const dir = suite({ 'p.ts': 'class P {\n  async save() {\n    await this.toast.waitFor({ timeout: 15000 });\n  }\n}\n' });
  const sug = { kind: 'assert-not-wait', why: 'w', edits: [{ op: 'replace', at: 'p.ts:3', before: '    await this.toast.waitFor({ timeout: 15000 });', after: '    await expect(this.toast).toBeVisible({ timeout: 15000 });' }] };
  const { applied } = fixAll([{ title: 'a', file: 'a.spec.ts', suggestions: [sug] }, { title: 'b', file: 'b.spec.ts', suggestions: [sug] }], dir);
  assert.equal(applied.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'p.ts'), 'utf8').split('\n')[2], '    await expect(this.toast).toBeVisible({ timeout: 15000 });');
});

test('fixAll: a multi-line waitForResponse predicate loses ok() and the response gets checked', () => {
  const src = ['    const responsePromise = this.page.waitForResponse(', '      (resp) =>', "        names.some((n) => body.includes(n)) &&", '        resp.ok(),',
    '      { timeout: 1000 }', '    );', '    try {', '      const resp = await responsePromise;', '      return resp;', '    } catch {}', ''].join('\n');
  const dir = suite({ 'b.ts': src });
  const { _internal: { stopFix } } = require('../../lib/suggest');
  const f = stopFix({ at: 'b.ts:1', kind: 'action', error: 'TimeoutError' }, dir);
  fixAll([{ title: 't', file: 'x.spec.ts', suggestions: [{ kind: 'assert-not-wait', why: f.why, edits: f.edits }] }], dir);
  const out = fs.readFileSync(path.join(dir, 'b.ts'), 'utf8').split('\n');
  assert.equal(out[2], '        names.some((n) => body.includes(n)),');
  assert.equal(out[3], '      { timeout: 1000 }');
  assert.equal(out[6], '      const resp = await responsePromise;');
  assert.equal(out[7], '      expect(resp.ok()).toBe(true);');
});
