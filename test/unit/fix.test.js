'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { fixAll, stampEdits, _internal: { testBodyEnd } } = require('../../lib/fix');
const { suggest } = require('../../lib/suggest');

const suite = files => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-fix-'));
  for (const [f, src] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), src); }
  return dir;
};
const SPEC = [
  "import { test, expect } from '@playwright/test';",
  "test('loads', async ({ page }) => {",
  "  const name = `Project-${Date.now()}`; // a } in a comment",
  "  await page.goto('/{not a brace}');",
  '  await expect(page.getByRole(\'heading\')).toBeVisible();',
  '});',
  "test('second', async ({ page }) => {",
  '  await page.goto("/");',
  '});', ''].join('\n');

test('testBodyEnd: braces in strings, template literals and comments do not count', () => {
  const lines = SPEC.split('\n');
  assert.deepEqual(testBodyEnd(lines, 2), { idx: 5, shared: false });
  assert.deepEqual(testBodyEnd(lines, 7), { idx: 8, shared: false });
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
  const src = ['    const pending = this.page.waitForResponse(', '      (res) =>', "        res.url().endsWith('/api/settings') &&", '        res.ok(),',
    '    );', '    await this.saveButton.click();', '    const saved = await pending;', '    return saved.json();', ''].join('\n');
  const dir = suite({ 'b.ts': src });
  const { _internal: { stopFix } } = require('../../lib/suggest');
  const f = stopFix({ at: 'b.ts:1', kind: 'action', error: 'TimeoutError' }, dir);
  fixAll([{ title: 't', file: 'x.spec.ts', suggestions: [{ kind: 'assert-not-wait', why: f.why, edits: f.edits }] }], dir);
  const out = fs.readFileSync(path.join(dir, 'b.ts'), 'utf8').split('\n');
  assert.equal(out[2], "        res.url().endsWith('/api/settings'),");
  assert.equal(out[3], '    );');
  assert.equal(out[5], '    const saved = await pending;');
  assert.equal(out[6], '    expect(saved.ok()).toBe(true);');
});

const CHECK = 'await expect(page).toHaveURL("/x");';
const addTo = (src, line = 1) => {
  const dir = suite({ 'a.spec.ts': src });
  const r = fixAll([{ title: 't', file: 'a.spec.ts', suggestions: [{ kind: 'add-check', why: 'w', edits: [{ op: 'insert-end-of-test', file: 'a.spec.ts', line, text: CHECK }] }] }], dir);
  return { ...r, out: fs.readFileSync(path.join(dir, 'a.spec.ts'), 'utf8') };
};

test('fixAll: a file with Windows line endings keeps them, on the added line too', () => {
  const { out } = addTo("test('a', async ({ page }) => {\r\n  await page.goto('/');\r\n});\r\n");
  assert.equal(out, `test('a', async ({ page }) => {\r\n  await page.goto('/');\r\n  ${CHECK}\r\n});\r\n`);
  // A file that mixes endings: every line that was there stays byte for byte as it was.
  assert.equal(addTo("test('a', async ({ page }) => {\r\n  await page.goto('/');\n});\r\n").out, `test('a', async ({ page }) => {\r\n  await page.goto('/');\n  ${CHECK}\n});\r\n`);
});

test('fixAll: a test that ends on a line with other code is left to the user, never given a check outside its body', () => {
  for (const src of ["test('a', async ({ page }) => { await page.goto('/'); });\n", "test('a', async ({ page }) => {\n  await page.goto('/'); });\n"]) {
    const { out, applied, skipped } = addTo(src);
    assert.equal(out, src); assert.equal(applied.length, 0); assert.match(skipped[0].reason, /ends on a line with other code/);
  }
});

test('fixAll: quotes, braces and slashes in regular expressions, and an arrow in the title, do not move the end', () => {
  for (const line of ["await expect(page).toHaveTitle(/It's/);", 'await expect(page).toHaveTitle(/a}/);', 'await expect(page).toHaveURL(/[/}]x/);', 'const half = 10 / 2; const s = "}" ; // }', 'const t = `${[1].map(x => { return `${x}}`; })}`;']) {
    const src = `test('a => { b', async ({ page }) => {\n  ${line}\n});\ntest('c', async () => {\n  x('it');\n});\n`;
    assert.equal(addTo(src).out, src.replace(`${line}\n`, `${line}\n  ${CHECK}\n`), line);
  }
});

// Tests as alike as real ones: each checks its heading with the very same line.
const alike = (...names) => `import { test, expect } from '@playwright/test';\n${names.map(n => `test('${n}', async ({ page }) => {\n  await page.goto('/${n}');\n  await expect(page.locator('h1')).toBeVisible();\n});\n`).join('')}`;
// The fixes a run suggests for the test `name`: its heading's text, and a check at its end.
const suggested = (dir, name, since) => {
  const line = fs.readFileSync(path.join(dir, 'a.spec.ts'), 'utf8').split(/\r?\n/).findIndex(l => l.startsWith(`test('${name}'`)) + 1;
  const r = { key: name, title: name, file: 'a.spec.ts', line, grade: 'decorative' };
  const at = (value, more) => ({ value, endpoint: 'GET http://app.test/api/x', path: ['x'], to: 'toHaveText', ...more });
  const fixes = { upgrades: [at(`Text of ${name}`, { at: `a.spec.ts:${line + 2}`, from: 'toBeVisible', loc: "locator('h1')" })], shown: [at(`Total of ${name}`, { loc: "locator('#total')" })] };
  suggest({ results: [r] }, { info: { [name]: { fixes, expects: ['toBeVisible'] } }, tests: {} }, dir, since);
  assert.deepEqual(r.suggestions.map(s => s.kind), ['check-value', 'add-check']);
  return r;
};
const source = dir => fs.readFileSync(path.join(dir, 'a.spec.ts'), 'utf8');
// Which test each check ended up in.
const landed = src => { let t; const out = []; for (const l of src.split(/\r?\n/)) { t = (/^test\('(.*?)'/.exec(l) || [])[1] || t; const m = /'(?:Text|Total) of (.*)'/.exec(l); if (m) out.push(`${m[1]} in ${t}`); } return out; };

test('fixAll: a test added above since the run never gets another test\'s fixes', () => {
  const dir = suite({ 'a.spec.ts': alike('cart', 'login') });
  const results = [suggested(dir, 'cart'), suggested(dir, 'login')];
  const now = alike('new', 'cart', 'login');
  fs.writeFileSync(path.join(dir, 'a.spec.ts'), now);
  const r = fixAll(results, dir);
  assert.deepEqual(landed(source(dir)), []);
  assert.equal(source(dir), now);
  assert.equal(r.applied.length, 0);
  for (const s of r.skipped) assert.match(s.reason, /a\.spec\.ts.* changed since the run.*run mustfail again/);
});

test('fixAll: with the file as the run saw it, every fix is applied, however alike the tests are', () => {
  const dir = suite({ 'a.spec.ts': alike('cart', 'login') });
  const results = [suggested(dir, 'cart'), suggested(dir, 'login')];
  // The same file with Windows line endings, as another checkout can have it.
  for (const src of [alike('cart', 'login'), alike('cart', 'login').replace(/\n/g, '\r\n')]) {
    fs.writeFileSync(path.join(dir, 'a.spec.ts'), src);
    assert.equal(fixAll(results, dir).applied.length, 4);
    assert.deepEqual(landed(source(dir)), ['cart in cart', 'cart in cart', 'login in login', 'login in login']);
  }
});

test('fixAll: in a file that changed elsewhere, what is still in its place and like no other line is applied', () => {
  const dir = suite({ 'a.spec.ts': alike('cart', 'login') });
  const results = [suggested(dir, 'cart')];
  fs.appendFileSync(path.join(dir, 'a.spec.ts'), alike('new').split('\n').slice(1).join('\n'));
  const r = fixAll(results, dir);
  assert.deepEqual(r.applied.map(a => a.kind), ['add-check'], 'its test starts where it did; its heading line is one of three');
  assert.deepEqual(landed(source(dir)), ['cart in cart']);
});

test('fixAll: two tests that start with the same line are told apart only in an unchanged file', () => {
  const src = "test(title, async ({ page }) => {\n  a();\n});\ntest(title, async ({ page }) => {\n  b();\n});\n";
  const dir = suite({ 'a.spec.ts': src });
  const edit = { op: 'insert-end-of-test', file: 'a.spec.ts', line: 4, text: 'c();' };
  const r = { key: 'k', title: 'two', file: 'a.spec.ts', line: 4, suggestions: [{ kind: 'add-check', why: 'w', edits: [edit] }] };
  stampEdits([r], dir);
  fs.writeFileSync(path.join(dir, 'a.spec.ts'), `${src}// more\n`);
  assert.equal(fixAll([r], dir).applied.length, 0);
  fs.writeFileSync(path.join(dir, 'a.spec.ts'), src);
  assert.equal(fixAll([r], dir).applied.length, 1);
  assert.equal(source(dir), src.replace('  b();\n', '  b();\n  c();\n'));
});

test('fixAll: a report from before edits said which file they were made from', () => {
  const old = (title, line) => [{ title, file: 'a.spec.ts', suggestions: [{ kind: 'add-check', why: 'w', edits: [{ op: 'insert-end-of-test', file: 'a.spec.ts', line, text: 'c();' }] }] }];
  const dir = suite({ 'a.spec.ts': alike('cart', 'login') });
  assert.equal(fixAll(old('login', 2), dir).applied.length, 0, 'the test on that line has another title');
  assert.equal(fixAll(old('login', 6), dir).applied.length, 1);
});

test('fixAll: a file edited while mustfail ran gets no fix, since its lines may not be the ones that ran', () => {
  const dir = suite({ 'a.spec.ts': alike('cart') });
  const r = suggested(dir, 'cart', Date.now() - 60_000);
  assert.ok(r.suggestions.every(s => !s.edits && s.code), 'still shown in the report');
  const { applied, skipped } = fixAll([r], dir);
  assert.equal(applied.length, 0);
  for (const s of skipped) assert.match(s.reason, /changed while mustfail ran/);
  assert.ok(suggested(dir, 'cart', Date.now() + 60_000).suggestions.every(s => s.edits));
});
