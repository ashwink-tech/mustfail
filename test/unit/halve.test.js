'use strict';
// The experimental halve-list fault (--experimental halve-list): planned only when asked for, applied to the
// main list, and read by the grader apart from the other faults so it can raise a grade but never lower one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan } = require('../../lib/plan');
const { grade } = require('../../lib/grade');
const { _internal: { halveList, halveAt } } = require('../../lib/fixture');
const { endpoint, row, twice, faultRow } = require('./helpers');

test('halveList keeps the first half (at least one row) and leaves short lists alone', () => {
  assert.deepEqual(halveList([1, 2, 3, 4]), [1, 2]);
  assert.deepEqual(halveList([1, 2, 3]), [1]);
  assert.deepEqual(halveList([1, 2]), [1]);
  const one = [1];
  assert.equal(halveList(one), one, 'a single row is not changed');
  assert.equal(halveList('x'), 'x');
});

test('halveAt counts only the lists it shortened, so a one-row list does not count as applied', () => {
  const json = { tasks: [{ t: 'a' }, { t: 'b' }, { t: 'c' }, { t: 'd' }] };
  assert.equal(halveAt(json, ['tasks']), 1);
  assert.deepEqual(json.tasks.map(x => x.t), ['a', 'b']);
  assert.equal(halveAt({ tasks: [{ t: 'a' }] }, ['tasks']), 0);
  assert.equal(halveAt({ other: [] }, ['tasks']), 0);
});

const listRow = () => row({ title: 'lists tasks', endpoints: [endpoint('GET', '/api/tasks', { body: { tasks: [{ title: 'Write report' }, { title: 'Pay rent' }, { title: 'Call mum' }] } })],
  asserted: [{ t: 'Write report', m: 'toHaveText' }] });

test('the planner adds halve-list on the main list only when asked for', () => {
  const r = listRow();
  const off = buildPlan({ rows: twice(r), setupProjects: [] }, { maxTargeted: 3 });
  assert.ok(!off.tests[r.key].faults.some(f => f.op === 'halve-list'), 'off by default');
  const on = buildPlan({ rows: twice(r), setupProjects: [] }, { maxTargeted: 3, experimental: ['halve-list'] });
  const f = on.tests[r.key].faults.find(x => x.op === 'halve-list');
  assert.ok(f);
  assert.deepEqual(f.path, ['tasks']);
  assert.equal(f.of, 3);
  assert.equal(f.mainList, true);
});

test('no halve-list for a list of one row: there is nothing to drop', () => {
  const r = row({ title: 'one row', endpoints: [endpoint('GET', '/api/tasks', { body: { tasks: [{ title: 'Write report' }] } })],
    asserted: [{ t: 'Write report', m: 'toHaveText' }] });
  const p = buildPlan({ rows: twice(r), setupProjects: [] }, { maxTargeted: 3, experimental: ['halve-list'] });
  assert.ok(!p.tests[r.key].faults.some(f => f.op === 'halve-list'));
});

const LIST = 'GET http://app.test/api/tasks';
const KEY = 'chromium › a.spec.ts › t';
const info = (extra = {}) => ({ [KEY]: { title: 't', file: 'a.spec.ts', line: 1, project: 'chromium', expects: ['toHaveText'],
  visibilityOnly: false, sleeps: 0, assertionsLinked: true, ...extra } });
const run = (rows, extra) => grade({ info: info(extra), excluded: {}, tests: {} }, { rootDir: '', rows }).results[0];
const blackout = () => faultRow(KEY, { op: 'blackout' }, { applied: 5, error: 'Error: expect(locator).toHaveText() failed', errorKind: 'assertion' });
const value = { op: 'change-value', endpoint: LIST, path: ['tasks', '*', 'title'], linked: true };
const halve = { op: 'halve-list', endpoint: LIST, path: ['tasks'], mainList: true, of: 3 };
const ASSERT = 'Error: expect(locator).toHaveText(expected) failed';
const COUNT = 'Error: expect(locator).toHaveCount(expected) failed';

const READS_LIST = { mainList: { endpoint: LIST, path: ['tasks'], touched: true, checked: true } };
test('a test that reads the list and stays green with half the rows gone keeps its grade and gets a note', () => {
  const r = run([blackout(), faultRow(KEY, value, { error: ASSERT, errorKind: 'assertion' }), faultRow(KEY, halve, { status: 'passed' })], READS_LIST);
  assert.equal(r.grade, 'strong', 'checking the first row is a real check: halve-list never lowers it');
  assert.equal(r.reason, 'Failed when `tasks[*].title` changed in GET /api/tasks.');
  assert.ok(r.notes.some(n => /Stayed green when the second half of the `tasks` rows dropped in GET \/api\/tasks: no assertion checks how many rows/.test(n)));
  assert.equal(r.halveSurvived, true);
});

test('no note for a test whose assertions do not read the list', () => {
  const r = run([blackout(), faultRow(KEY, value, { error: ASSERT, errorKind: 'assertion' }), faultRow(KEY, halve, { status: 'passed' })],
    { mainList: { endpoint: LIST, path: ['tasks'], touched: false, checked: false } });
  assert.equal(r.grade, 'strong');
  assert.ok(!r.notes.some(n => /second half/.test(n)));
  assert.equal(r.halveSurvived, undefined);
});

test('halve-list survival is not counted as a fault the test missed', () => {
  // Without halve-list this test is weak (a linked value changed and it stayed green). With halve-list also
  // surviving, the reason lists only the other fault.
  const r = run([blackout(), faultRow(KEY, value, { status: 'passed' }), faultRow(KEY, halve, { status: 'passed' })]);
  assert.equal(r.grade, 'weak');
  assert.doesNotMatch(r.reason, /second half/);
});

test('a count assertion failing under halve-list raises a weak test to strong', () => {
  const r = run([blackout(), faultRow(KEY, value, { status: 'passed' }), faultRow(KEY, halve, { error: COUNT, errorKind: 'assertion' })]);
  assert.equal(r.grade, 'strong');
  assert.equal(r.reason, 'Failed when the second half of the `tasks` rows dropped in GET /api/tasks: it checks how many rows the page shows.');
  assert.ok(r.notes.some(n => /^Graded weak on the other faults/.test(n)));
  assert.equal(r.decidedBy, 2);
});

test('a timed-out wait or a visibility check under halve-list is no proof', () => {
  const wait = run([blackout(), faultRow(KEY, value, { status: 'passed' }), faultRow(KEY, halve, { error: 'TimeoutError: locator.click: Timeout 5000ms exceeded.', errorKind: 'action' })]);
  assert.equal(wait.grade, 'weak');
  const visible = run([blackout(), faultRow(KEY, value, { status: 'passed' }), faultRow(KEY, halve, { error: 'Error: expect(locator).toBeVisible() failed', errorKind: 'assertion' })]);
  assert.equal(visible.grade, 'weak');
});

test('a repeated halve-list run that came out differently is noted, and the weaker result counts', () => {
  const second = faultRow(KEY, halve, { status: 'passed' });
  second.wavered = { first: 2, second: 0 };
  const r = run([blackout(), faultRow(KEY, value, { status: 'passed' }), second], READS_LIST);
  assert.equal(r.grade, 'weak', 'the weaker repeat stayed green: no raise');
  assert.ok(r.notes.some(n => /second half of the `tasks` rows dropped in GET \/api\/tasks was repeated and came out differently/.test(n)));
});

// ---- the toHaveCount suggestion ----
const { suggest } = require('../../lib/suggest');
const TASKS = 'GET http://app.test/api/tasks';
const lists = [{ loc: "getByTestId('nav-item')", n: 4, endpoint: 'GET http://app.test/api/menu', path: ['items'] },
  { loc: "getByTestId('task-row')", n: 3, endpoint: TASKS, path: ['tasks'] }];
const suggestFor = (mainList, extra = {}) => {
  const p = { info: { [KEY]: { fixes: { lists }, mainList, expects: ['toBeVisible'] } }, tests: { [KEY]: { faults: [{ op: 'blackout' }] } } };
  const r = { key: KEY, title: 't', file: 'a.spec.ts', line: 1, grade: 'unproven', reason: '', notes: [], halveSurvived: true, ...extra };
  suggest({ results: [r] }, p, '');
  return (r.suggestions || []).find(s => s.kind === 'check-row-count');
};

test('the toHaveCount suggestion names the list that was halved, and mustfail fix leaves it to the user', () => {
  const s = suggestFor({ endpoint: TASKS, path: ['tasks'] });
  assert.equal(s.code, "await expect(page.getByTestId('task-row')).toHaveCount(3);");
  assert.match(s.why, /half the rows of `tasks` in GET \/api\/tasks missing/);
  assert.equal(s.edits, undefined);
});

test('no toHaveCount suggestion when the halved list has no locator mustfail found', () => {
  assert.equal(suggestFor({ endpoint: 'GET http://app.test/api/other', path: ['rows'] }), undefined);
});

// ---- halve-list on a list that is the whole response ----
const { _internal: { transform } } = require('../../lib/fixture');
const bare = () => [{ title: 'Write report' }, { title: 'Pay rent' }, { title: 'Call mum' }, { title: 'Book train' }];

test('halve-list reaches a list that is the whole response, and a list inside an object', () => {
  const h = transform(bare(), { op: 'halve-list', path: [] });
  assert.deepEqual(h.json.map(x => x.title), ['Write report', 'Pay rent']); assert.equal(h.changed, 1);
  const n = transform({ tasks: bare(), total: 4 }, { op: 'halve-list', path: ['tasks'] });
  assert.equal(n.json.tasks.length, 2); assert.equal(n.json.total, 4);
});

test('halve-list on a list that is the whole response is described by its call', () => {
  const top = { endpoint: LIST, path: [] };
  const h = run([blackout(), faultRow(KEY, value, { status: 'passed' }), faultRow(KEY, { op: 'halve-list', ...top }, { error: COUNT, errorKind: 'assertion' })]);
  assert.equal(h.reason, 'Failed when the second half of the rows of GET /api/tasks dropped: it checks how many rows the page shows.');
});

test('a test that also stayed green with the list emptied gets the not-empty check, which mustfail fix can apply', () => {
  const s = suggestFor({ endpoint: TASKS, path: ['tasks'] }, { emptyListSurvived: true });
  assert.equal(s, undefined, 'no exact-count suggestion then');
  const p = { info: { [KEY]: { fixes: { lists }, mainList: { endpoint: TASKS, path: ['tasks'] }, expects: ['toBeVisible'] } }, tests: { [KEY]: { faults: [{ op: 'blackout' }] } } };
  const r = { key: KEY, title: 't', file: 'a.spec.ts', line: 1, grade: 'unproven', reason: '', notes: [], halveSurvived: true, emptyListSurvived: true };
  suggest({ results: [r] }, p, '');
  const c = r.suggestions.find(x => x.kind === 'check-count');
  assert.equal(c.code, "await expect(page.getByTestId('task-row')).not.toHaveCount(0);");
  assert.ok(c.edits, 'applied by mustfail fix');
});
