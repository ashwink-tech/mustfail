'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { editedAssertions, expectedChanges, expectedLines, clipPair } = require('../../lib/expected');

const spec = (body, title = 'total') => `import { test, expect } from '@playwright/test';\ntest('${title}', async ({ page }) => {\n  await page.goto('/cart');\n${body}\n});\n`;
const edits = (before, after) => editedAssertions(before, after).map(e => [e.before, e.after]);
const inTest = (before, after) => edits(spec(before), spec(after));
const T = "expect(page.locator('#total'))";

test('an edited expected value is found, with its line, its test and both values', () => {
  assert.deepEqual(editedAssertions(spec(`  await ${T}.toHaveText('42.00');`), spec(`  await page.reload();\n  await ${T}.toHaveText('43.00');`)),
    [{ line: 5, endLine: 5, test: 'total', before: `${T}.toHaveText('42.00')`, after: `${T}.toHaveText('43.00')` }]);
});

test('each kind of expected value counts', () => {
  for (const [a, b] of [
    [`expect(n).toBe(42)`, `expect(n).toBe(43)`],
    [`expect(n).toBe(1.5)`, `expect(n).toBe(-1.5)`],
    [`expect(n).toBe(42)`, `expect(n).toBeGreaterThan(0)`],
    [`expect(ok).toBe(true)`, `expect(ok).toBe(false)`],
    [`expect(rows).toEqual([{ id: 1, name: 'a' }])`, `expect(rows).toEqual([{ id: 1, name: 'b' }])`],
    [`expect(n).toBe(42)`, `expect(n).toBe(total)`],
    [`expect.soft(n).toBe(42)`, `expect.soft(n).toBe(43)`],
    [`expect.poll(() => count(), { timeout: 1 }).toBe(3)`, `expect.poll(() => count(), { timeout: 1 }).toBe(4)`],
    [`${T}.toHaveText(/total: 42/i)`, `${T}.toHaveText(/total: 43/i)`],
    ['expect(x).toBe(`a ${b} c`)', 'expect(x).toBe(`a ${b} d`)'],
    [`${T}.toBeVisible()`, `${T}.not.toBeVisible()`],
    [`${T}.toBeVisible()`, `${T}.toBeHidden()`],
    [`${T}.toBeEnabled()`, `${T}.toBeDisabled()`],
    [`${T}.toBeChecked()`, `${T}.toBeChecked({ checked: false })`],
    [`expect(page.getByText('Paid')).toBeVisible()`, `expect(page.getByText('Due')).toBeVisible()`],
    [`expect(page.getByRole('row', { name: 'Total 42' })).toBeVisible()`, `expect(page.getByRole('row', { name: 'Total 43' })).toBeVisible()`],
  ]) assert.deepEqual(inTest(a, b), [[a, b]]);
});

test('an edit that leaves the expected value alone is not one', () => {
  for (const [a, b] of [
    [`expect(n).toBe('a')`, `expect( n )\n    .toBe("a"); // was 'b'`],
    [`expect(n).toEqual([1, 2])`, `expect(n).toEqual([\n 1,\n 2,\n])`],
    [`${T}.toHaveText('42')`, `${T}.toHaveText('42', { timeout: 9000 })`],
    [`expect(n, 'the total').toBe(1)`, `expect(n, 'total').toBe(1)`],
    [`expect(n).toBe(total)`, `expect(n).toBe(sum)`],
    [`expect(page.getByTestId('a')).toBeVisible()`, `expect(page.getByTestId('b')).toBeVisible()`],
    [`${T}.toHaveText('42')`, `${T}.toBeVisible()`],
    [`${T}.toHaveText('42')`, ''],
    ['', `${T}.toHaveText('42')`],
    [`${T}.toHaveText('42')`, `// ${T}.toHaveText('43')\n${T}.toHaveText('42')`],
    [`expect(page).toHaveScreenshot('a.png')`, `expect(page).toHaveScreenshot('b.png')`],
    ['expect(x).toMatchAriaSnapshot(`\n    - list:\n      - item\n  `)', 'expect(x).toMatchAriaSnapshot(`\n      - list:\n        - item\n    `)'],
    [`${T}.toHaveText('1');\n${T}.toHaveText('2');`, `${T}.toHaveText('2');\n${T}.toHaveText('1');`],
  ]) assert.deepEqual(inTest(a, b), [], b);
  assert.deepEqual(edits(spec(`${T}.toBe(\`a\nb\`)`), spec(`${T}.toBe(\`a\nb\`)`).replace(/\n/g, '\r\n')), []);
});

test('an added check is not taken for the edit of one beside it', () => {
  assert.deepEqual(inTest(`${T}.toHaveText('0');\nadd();\n${T}.toHaveText('42');`, `${T}.toHaveText('0');\nadd();\n${T}.toHaveText('42');\nadd();\n${T}.toHaveText('84');`), []);
  assert.deepEqual(inTest(`${T}.toHaveText('0');\nadd();\n${T}.toHaveText('42');\ndone();`, `${T}.toHaveText('0');\nopen();\n${T}.toHaveText('7');\nadd();\n${T}.toHaveText('43');\ndone();`),
    [[`${T}.toHaveText('42')`, `${T}.toHaveText('43')`]]);
  // Deleted before a check that stayed, added after it.
  assert.deepEqual(inTest(`${T}.toHaveText('1');\nexpect(a).toBe(1);`, `expect(a).toBe(1);\n${T}.toHaveText('2');`), []);
});

test('a constant is followed when only assertions use it', () => {
  const file = (v, more = '') => `const TOTAL = '${v}';\n${spec(`  ${more}\n  await ${T}.toHaveText(TOTAL);`)}`;
  assert.deepEqual(edits(file('42'), file('43')), [[`${T}.toHaveText(TOTAL) with TOTAL = '42'`, `${T}.toHaveText(TOTAL) with TOTAL = '43'`]]);
  assert.deepEqual(edits(spec(`await ${T}.toHaveText('42');`), file('42')), [], 'the same value, given a name');
  const typed = "await page.fill('#total', TOTAL);";
  assert.deepEqual(edits(file('42', typed), file('43', typed)), [], 'the test types it: it is the input');
  assert.deepEqual(edits(spec(`${typed.replace('TOTAL', "'42'")}\nawait ${T}.toHaveText('42');`), file('42', typed)), []);
});

test('tests keep apart; a renamed test is followed, a replaced one is not', () => {
  const two = (a, b) => spec(`  await ${T}.toHaveText('${a}');`, 'one') + spec(`  await ${T}.toHaveText('${b}');`, 'two');
  assert.deepEqual(editedAssertions(two(1, 2), two(1, 3)).map(e => e.test), ['two']);
  assert.deepEqual(edits(two(1, 2), two(1, 2) + spec(`  await ${T}.toHaveText('3');`, 'three')), []);
  assert.equal(edits(spec(`  await ${T}.toHaveText('42');`, 'is 42'), spec(`  await ${T}.toHaveText('43');`, 'is 43')).length, 1);
  const other = `test('login', async ({ page }) => {\n  await page.goto('/login');\n  await page.click('#go');\n  await ${T}.toHaveText('43');\n});`;
  assert.deepEqual(edits(spec(`  await ${T}.toHaveText('42');`), other), []);
});

test('a page object has no tests of its own', () => {
  const po = v => `export class Cart {\n  async expectTotal() {\n    await expect(this.total).toHaveText('${v}');\n  }\n}\n`;
  assert.deepEqual(editedAssertions(po(1), po(2)).map(e => [e.line, e.test]), [[3, null]]);
});

test('broken or odd source says nothing and does not throw', () => {
  for (const s of ['', 'expect(', "expect(a).toBe('", 'expect().toBe(1)', 'expect(a).toBe', '`${`${', 'a / b / c', 'expect(a).not']) assert.deepEqual(editedAssertions(s, spec('expect(a).toBe(1)')), []);
});

test('expectedChanges: committed, uncommitted and renamed files of this run, and no others', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-expected-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, s) => { fs.mkdirSync(path.join(cwd, 'e2e', 'unit'), { recursive: true }); fs.writeFileSync(path.join(cwd, 'e2e', f), s); };
  const all = v => { write('caf\u00e9 a.spec.ts', spec(`  await ${T}.toHaveText('${v}');`)); write('unit/sum.test.ts', spec(`expect(sum()).toBe(${v})`)); };
  const helper = v => `export const check = page => ${T}.toHaveText('${v}');\n// one\n// two\n// three\n// four\n`;
  git('init', '-q'); all(1); write('old.ts', helper(1)); git('add', '-A'); git('commit', '-qm', 'a');
  const commit = git('rev-parse', 'HEAD');
  all(2); git('commit', '-qam', 'b');
  git('mv', 'e2e/old.ts', 'e2e/new.ts'); write('new.ts', helper(2)); write('added.spec.ts', spec('expect(1).toBe(2)'));
  const row = (title, at) => ({ title, file: 'caf\u00e9 a.spec.ts', ...(title === 'x' ? { traffic: { asserted: [{ at }] } } : { expects: [{ at }, {}] }) });
  const run = { rootDir: path.join(cwd, 'e2e'), rows: [row('total', 'caf\u00e9 a.spec.ts:4'), row('x', 'new.ts:1'), row('y', 'new.ts:1'), row('y', 'new.ts:1')] };
  assert.deepEqual(expectedChanges({ commit, cwd: run.rootDir, ...run }).map(c => [c.file, c.line, c.test, c.after]), [
    ['caf\u00e9 a.spec.ts', 4, 'total', `${T}.toHaveText('2')`],
    ['new.ts', 1, '2 tests', `${T}.toHaveText('2')`]]);
});

test('the log shows both values, where they differ', () => {
  const long = v => `expect(x).toEqual(['${'a'.repeat(300)}', '${v}'])`;
  const [a, b] = clipPair(long('old'), long('new'));
  assert.match(a, /^….*'old'\]\)$/); assert.match(b, /'new'\]\)$/); assert.ok(a.length < 170);
  assert.deepEqual(clipPair('ab', 'ac'), ['ab', 'ac']);
  assert.deepEqual(expectedLines([]), []);
  const many = expectedLines(Array.from({ length: 25 }, (_, i) => ({ file: 'a.ts', line: i, test: null, before: '1', after: '2' })));
  assert.match(many[0], /^Warning: .* 25 assertions\..*does not fail the run/);
  assert.equal(many.at(-1), '  and 5 more, in report.json');
});
