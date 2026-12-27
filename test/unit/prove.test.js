'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { proof, requiredCode, originOf, _internal: { judge } } = require('../../lib/prove');
const { editedSince, _internal: { editedTests } } = require('../../lib/edited');
const { visitor } = require('../../lib/visited');

const urls = { before: 'http://localhost:4000', after: 'http://localhost:3000' };
const at = (port, o = {}) => ({ status: 'passed', visited: { origins: [`http://localhost:${port}`], bodyStarted: true }, ...o });
const red = (port, o = {}) => at(port, { status: 'failed', errorKind: 'assertion', error: 'Error: expect failed', errorAt: 'a.spec.ts:3', ...o });
const old = (...rows) => judge(rows, [at(3000), at(3000)], urls);

test('judge: proof is failing every time without the change and passing every time with it', () => {
  assert.deepEqual([old(red(4000), red(4000)).verdict, old(red(4000), red(4000)).by], ['fails', 'assertion']);
  assert.match(old(red(4000), red(4000)).reason, /A check failed .* at a\.spec\.ts:3: Error: expect failed/);
  assert.equal(old(red(4000, { errorKind: 'action' }), red(4000)).by, 'step');
  assert.equal(old(at(4000), at(4000)).verdict, 'passes');
});

test('judge: no verdict when the runs cannot tell the copies apart', () => {
  const cases = [
    [old(red(4000), at(4000)), /only some of the time on the app without/],
    [judge([red(4000), red(4000)], [red(3000), red(3000)], urls), /with the change too/],
    [judge([red(4000), red(4000)], [red(3000), at(3000)], urls), /only some of the time on the app with the/],
    [old(at(3000), at(3000)), /Used http:\/\/localhost:3000, the app with the change, in both runs/],
    [old(red(3000), red(3000)), /in both runs/],
    [judge([at(4000), at(4000)], [at(4000), at(4000)], urls), /the app without the change, in both runs/],
    [old(red(4000, { error: 'Error: page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:4000/' }), red(4000)), /did not answer/],
    [old(red(4000, { visited: { origins: [], bodyStarted: false } }), red(4000)), /in its setup/],
    [old(red(4000, { visited: undefined }), red(4000)), /in its setup/],
    [old(at(4000, { visited: undefined }), at(4000)), /could not see which copy/],
    [old(at(4000, { status: 'skipped', serial: true }), at(4000)), /serial group/],
    [old(red(4000, { expectedFail: true }), red(4000)), /test\.fail/],
    [judge([at(4000)], [], urls), /Skipped on the app with/],
  ];
  for (const [r, why] of cases) { assert.equal(r.verdict, 'unclear', r.reason); assert.match(r.reason, why); }
  // Playwright's internals moved, so nobody knows whether the body began: not a reason to throw the result away.
  assert.equal(old(red(4000, { visited: { origins: [] } }), red(4000, { visited: { origins: [] } })).verdict, 'fails');
});

test('originOf: the names of this machine are one', () => {
  assert.equal(originOf('http://127.0.0.1:3000/a'), originOf('http://localhost:3000'));
  assert.notEqual(originOf('http://localhost:3000'), originOf('http://localhost:4000'));
});

test('proof: setup projects are left out, and the notes name what makes the result doubtful', () => {
  const row = (key, r) => ({ key, project: 'app', title: key, file: 'a.spec.ts', line: key === 'one' ? 2 : 9, ...r });
  const api = port => ({ visited: { origins: [`http://localhost:${port}`, 'http://localhost:5000', 'https://cdn.example.com'], bodyStarted: true } });
  const run = (...rows) => ({ setupProjects: ['login'], rows: [{ key: 'in', project: 'login', status: 'passed' }, ...rows] });
  const p = proof(run(row('two', red(4000, api(4000))), row('one', red(4000))), run(row('two', at(3000, api(3000))), row('one', at(3000))), { urls, edited: r => r.line === 2 });
  assert.deepEqual(p.results.map(r => [r.key, r.verdict, r.edited]), [['one', 'fails', true], ['two', 'fails', false]]);
  assert.match(p.notes[0], /No test passed on the app without the change/);
  assert.match(p.notes[1], /Both copies used http:\/\/localhost:5000\. /);
  assert.equal(p.notes.length, 2);
});

test('requiredCode: one proof is enough, none is 1, and 2 when no new test could be judged', () => {
  const r = (verdict, edited = true) => ({ verdict, edited });
  assert.equal(requiredCode([r('fails', false), r('passes')]), 0);
  assert.equal(requiredCode([r('passes'), r('unclear')]), 1);
  assert.equal(requiredCode([r('passes', false)]), 1);
  assert.equal(requiredCode([r('unclear'), r('passes', false)]), 2);
});

const SPEC = ["import { test } from 'x';", '', "test('a', async () => {", '  one();', '});', 'const n = 1;', "test('b', async () => {", '  two();', '});', "test('c', async () => three());", "test('d', async () => {", '  four();', '});'].join('\n');
test('editedTests: only the tests whose own lines changed', () => {
  const edited = (...changes) => [...editedTests(SPEC, [3, 7, 10, 11], changes)];
  assert.deepEqual(edited({ first: 4, last: 4 }), [3]);
  assert.deepEqual(edited({ first: 1, last: 1 }, { first: 6, last: 6 }), [], 'an import and a constant');
  assert.deepEqual(edited({ first: 4, last: 8 }), [3, 7]);
  assert.deepEqual(edited({ first: 10, last: 10 }), [10], 'a body without braces does not reach into the next test');
  assert.deepEqual(edited({ first: 8, last: 9, gap: true }), [7], 'a line taken out of a test');
  assert.deepEqual(edited({ first: 9, last: 10, gap: true }), [], 'a test deleted between two others');
});

test('editedSince: against git, with new, renamed and indented files', t => {
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mf-edited-')));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const file = path.join(cwd, 'tests', '[id] a.spec.ts'), starts = [3, 7, 10, 11];
  const edited = f => [...editedSince(first, f, starts)];
  fs.mkdirSync(path.dirname(file));
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(file, SPEC); git('add', '-A'); git('commit', '-qm', 'a');
  const first = git('rev-parse', 'HEAD');
  assert.deepEqual(edited(file), []);
  fs.writeFileSync(file, SPEC.replace('  one();', '      one();'));
  assert.deepEqual(edited(file), [], 'only indented');
  fs.writeFileSync(file, SPEC.replace('two()', 'too()'));
  assert.deepEqual(edited(file), [7]);
  const moved = path.join(cwd, 'b.spec.ts');
  fs.renameSync(file, moved);
  assert.deepEqual(edited(moved), starts, 'not tracked yet: all new');
  git('add', '-A');
  assert.deepEqual(edited(moved), [7], 'renamed: only the edited test');
});

test('visitor: pages and calls count, images do not, and `request` is seen too', async () => {
  const v = visitor(), on = {};
  const request = { fetch: async url => ({ url: () => url }) };
  v.watch({ on: (name, fn) => { on[name] = fn; }, request });
  const sent = (type, url) => on.request({ resourceType: () => type, url: () => url });
  sent('document', 'http://localhost:1/a'); sent('fetch', 'http://localhost:2/b'); sent('image', 'http://localhost:3/c'); sent('document', 'about:blank');
  v.watchRequest(request);
  await request.fetch('http://localhost:4/d');
  assert.deepEqual(v.origins(), ['http://localhost:1', 'http://localhost:2', 'http://localhost:4']);
});
