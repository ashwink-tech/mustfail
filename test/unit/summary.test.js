'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { summaryMarkdown, writeSummary } = require('../../lib/summary');
const { check } = require('../../lib/saved');

const res = (title, grade, extra = {}) => ({ key: `app › a.spec.ts › ${title}`, title, grade, file: 'a.spec.ts', line: 3, project: 'app', reason: 'Because `GET /x`.', notes: [], ...extra });
const report = (results, meta = {}) => {
  const counts = {}; for (const r of results) counts[r.grade] = (counts[r.grade] || 0) + 1;
  return { meta: { playwright: '1.60.0', seconds: 5, root: '.', ...meta }, counts, results };
};
const savedAs = o => new Map(Object.entries(o).map(([t, g]) => [`app › a.spec.ts › ${t}`, g]));
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-summary-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('a weakened test leads the summary, with its saved grade and its new one', () => {
  const r = report([res('drop', 'weak'), res('ok', 'strong')]);
  const md = summaryMarkdown(r, { check: check(savedAs({ drop: 'strong', ok: 'strong' }), r), file: 'g.json', failOn: ['weaker'], env: {} });
  assert.match(md, /^## mustfail: ❌ 1 test got weaker\n/);
  assert.match(md, /drop <sub>app<\/sub><br><code>a\.spec\.ts:3<\/code><\/td><td>strong<\/td><td><b>weak<\/b><\/td><td>Because <code>GET \/x<\/code>/);
  assert.ok(md.indexOf('Weaker than in g.json') < md.indexOf('Grades (2 tests)'));
});

test('the heading says how the run ended', () => {
  const head = (r, o) => summaryMarkdown(r, { env: {}, ...o }).split('\n')[0];
  const weak = res('a', 'weak'), r = report([weak]);
  assert.equal(head(r), '## mustfail: 1 test graded');
  assert.equal(head(r, { failOn: ['decorative'] }), '## mustfail: ✅ no test at a grade that fails the run');
  assert.equal(head(r, { failOn: ['weak'], hit: [weak] }), '## mustfail: ❌ 1 test at a grade that fails the run');
  assert.equal(head(r, { check: check(savedAs({ a: 'weak' }), r) }), '## mustfail: ✅ no test got weaker');
  assert.equal(head(r, { failOn: ['weaker', 'weak'], check: check(savedAs({}), r, ['weaker', 'weak']) }), '## mustfail: ❌ 1 test at a grade that fails the run');
  assert.equal(head(r, { failOn: ['weak'], unusable: true }), '## mustfail: ⚠️ too few tests could be judged');
  assert.equal(head(report([])), '## mustfail: nothing to grade');
});

test('a test name cannot break the page', () => {
  const md = summaryMarkdown(report([res('a | b\n\n# <img src=x> **c**', 'weak')]), { env: {} });
  assert.match(md, /a \| b # &lt;img src=x&gt; \*\*c\*\*/);
  assert.doesNotMatch(md, /<img/);
});

test('tests link to the commit that ran; one outside the repository has no link', t => {
  const top = tmp(t);
  fs.mkdirSync(path.join(top, 'web', 'e2e'), { recursive: true });
  const env = { GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r', GITHUB_WORKSPACE: top, GITHUB_SHA: 'a'.repeat(40) };
  const link = file => summaryMarkdown(report([res('x', 'weak', { file })], { root: 'e2e' }), { env, cwd: path.join(top, 'web') });
  assert.ok(link('my [a].spec.ts').includes(`href="https://github.com/o/r/blob/${'a'.repeat(40)}/web/e2e/my%20%5Ba%5D.spec.ts#L3"`));
  assert.doesNotMatch(link('../../../out.spec.ts'), /href/);
});

test('a --changed run says what it left out, and when there was nothing to grade', () => {
  const meta = { scope: 'changed', base: 'origin/main', baseCommit: 'abcdef1234' };
  assert.match(summaryMarkdown(report([res('a', 'strong')], meta), { env: {} }), /<code>origin\/main<\/code> \(abcdef1\)[^\n]*Other tests were not graded/);
  assert.match(summaryMarkdown(report([], meta), { env: {} }), /No spec file changed since/);
});

test('writeSummary: nothing outside GitHub Actions, adds to what the step wrote, never throws', t => {
  const dir = tmp(t), file = path.join(dir, 's.md'), r = report([res('a', 'strong')]);
  assert.equal(writeSummary(r, { env: {} }), null);
  fs.writeFileSync(file, 'before\n');
  assert.equal(writeSummary(r, { env: { GITHUB_STEP_SUMMARY: file } }), null);
  assert.match(fs.readFileSync(file, 'utf8'), /^before\n\n## mustfail/);
  assert.match(writeSummary(r, { env: { GITHUB_STEP_SUMMARY: path.join(dir, 'no', 's.md') } }), /could not write the GitHub summary/);
});

test('a huge run stays under the 1 MiB GitHub allows a step', t => {
  const dir = tmp(t), file = path.join(dir, 's.md'), env = { GITHUB_STEP_SUMMARY: file };
  const grades = ['decorative', 'weak', 'no data check', 'unproven', 'not measurable', 'request check', 'write-gated', 'strong'];
  const r = report(Array.from({ length: 8000 }, (_, i) => res('&'.repeat(300) + i, grades[i % 8], { reason: '<'.repeat(900) })));
  assert.equal(writeSummary(r, { env }), null);
  const md = fs.readFileSync(file, 'utf8');
  assert.ok(Buffer.byteLength(md) < 1024 * 1024);
  assert.match(md, /Grades \(8000 tests\)[\s\S]*Too long to list/);
  fs.writeFileSync(file, 'x'.repeat(1024 * 1024 - 10));
  assert.match(writeSummary(r, { env }), /no room left/);
  assert.equal(fs.statSync(file).size, 1024 * 1024 - 10);
});

test('changed expected values are listed as a warning, and leave the verdict as it is', () => {
  const r = { ...report([res('a', 'strong')]), expectedChanges: [{ file: 'a.spec.ts', line: 3, test: 'a <b>', before: "expect(x).toBe('<1>')", after: "expect(x).toBe('2')" }] };
  const md = summaryMarkdown(r, { env: {}, failOn: ['weak'] });
  assert.match(md, /^## mustfail: ✅ no test at a grade that fails the run · ⚠️ 1 expected value changed\n/);
  assert.match(md, /a &lt;b&gt;<br><code>a\.spec\.ts:3<\/code><\/td><td><code>expect\(x\)\.toBe\('&lt;1&gt;'\)<\/code><\/td><td><code>expect\(x\)\.toBe\('2'\)/);
});
