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

test('the planner adds halve-list only when asked for, on the list the test reads', () => {
  const r = listRow();
  const off = buildPlan({ rows: twice(r), setupProjects: [] }, { maxTargeted: 3 });
  assert.ok(!off.tests[r.key].faults.some(f => f.op === 'halve-list'), 'off by default');
  const on = buildPlan({ rows: twice(r), setupProjects: [] }, { maxTargeted: 3, experimental: ['halve-list'] });
  const f = on.tests[r.key].faults.find(x => x.op === 'halve-list');
  assert.ok(f);
  assert.deepEqual(f.path, ['tasks']);
  assert.equal(f.of, 3);
  assert.equal(f.touched, true);
  assert.deepEqual(on.info[r.key].halveList, { endpoint: 'GET http://app.test/api/tasks', path: ['tasks'] });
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
const halve = { op: 'halve-list', endpoint: LIST, path: ['tasks'], of: 3, touched: true };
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
  const r = run([blackout(), faultRow(KEY, value, { error: ASSERT, errorKind: 'assertion' }), faultRow(KEY, { ...halve, touched: undefined }, { status: 'passed' })]);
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
const suggestFor = (halveList, extra = {}, expects = ['toBeVisible']) => {
  const p = { info: { [KEY]: { fixes: { lists }, mainList: halveList, halveList, expects } }, tests: { [KEY]: { faults: [{ op: 'blackout' }] } } };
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

// ---- which list halve-list cuts (it picks its own, apart from the main list) ----
const { _internal: { isConfigList } } = require('../../lib/plan');
const pick = (endpoints, asserted, others = []) => {
  const r = row({ title: 'subject', endpoints, asserted });
  const rest = others.map((eps, i) => row({ title: `other ${i}`, endpoints: eps, asserted: [] }));
  const p = buildPlan({ rows: [r, ...rest].flatMap(twice), setupProjects: [] }, { maxTargeted: 3, experimental: ['halve-list'] });
  return p.tests[r.key].faults.find(f => f.op === 'halve-list');
};
const names = (...n) => n.map(title => ({ title }));

test('lists that describe the app (content types, layouts, settings, locales) are never cut', () => {
  const at = path => ({ url: 'http://app.test' + path });
  assert.ok(isConfigList(at('/content-manager/init'), ['data', 'contentTypes']));
  assert.ok(isConfigList(at('/content-manager/content-types/api::article.article/configuration'), ['data', 'contentType', 'layouts', 'list']));
  assert.ok(isConfigList(at('/content-manager/content-types-settings'), ['data']));
  assert.ok(isConfigList(at('/admin/guided-tour-meta'), ['data', 'schemas']));
  assert.ok(isConfigList(at('/i18n/locales'), []));
  assert.ok(!isConfigList(at('/api/places'), ['features']), 'GeoJSON rows are data');
  assert.ok(!isConfigList(at('/api/menu'), ['items']), 'so is a restaurant menu');
  assert.ok(!isConfigList(at('/content-manager/collection-types/api::author.author'), ['results']));
  assert.ok(!isConfigList(at('/api/tasks'), ['tasks']), 'a word inside a longer segment does not count');
  assert.ok(!isConfigList(at('/api/settings-history/entries'), ['entries']));
  const f = pick([endpoint('GET', '/api/init', { body: { contentTypes: names('Article', 'Author', 'Tag', 'Page') } }),
    endpoint('GET', '/api/articles', { body: { results: names('Roy Kent', 'Jamie Tartt') } })], [{ t: 'Roy Kent', m: 'toBeVisible' }]);
  assert.equal(f.endpoint, 'GET http://app.test/api/articles', 'the larger config list is skipped');
});

test('when the same rows show on the home page and the page under test, it cuts the list fetched in the test body', () => {
  const rows = names('Roy Kent', 'Jamie Tartt', 'Sam Obisanya', 'Dani Rojas');
  const home = { body: { data: rows }, inBody: 0 };
  const f = pick([endpoint('GET', '/admin/recent-documents', home), endpoint('GET', '/api/authors', { body: { results: rows } })],
    [{ t: 'Roy Kent', m: 'toBeVisible' }]);
  assert.equal(f.endpoint, 'GET http://app.test/api/authors');
});

test('when both lists are fetched in the body, it cuts the one fewer tests see', () => {
  const rows = names('Roy Kent', 'Jamie Tartt', 'Sam Obisanya', 'Dani Rojas');
  const home = () => endpoint('GET', '/admin/recent-documents', { body: { data: rows } });
  const f = pick([home(), endpoint('GET', '/api/authors', { body: { results: rows } })], [{ t: 'Roy Kent', m: 'toBeVisible' }],
    [[home()], [home()], [home()]]);
  assert.equal(f.endpoint, 'GET http://app.test/api/authors', 'every test sees the home list: it is the frame, not the subject');
});

test('a list whose rows the assertions read beats a larger one they do not', () => {
  const f = pick([endpoint('GET', '/api/tags', { body: { tags: names('a', 'b', 'c', 'd', 'e', 'f') } }),
    endpoint('GET', '/api/tasks', { body: { tasks: names('Write report', 'Pay rent') } })], [{ t: 'Write report', m: 'toHaveText' }]);
  assert.equal(f.endpoint, 'GET http://app.test/api/tasks');
});

test('a value read only from the rows it drops is marked, so a green run there is not taken as a missing count', () => {
  const f = pick([endpoint('GET', '/api/tasks', { body: { tasks: names('Write report', 'Pay rent', 'Call mum', 'Book train') } })],
    [{ t: 'Book train', m: 'toBeVisible' }]);
  assert.equal(f.readsDropped, true);
  const g = pick([endpoint('GET', '/api/tasks', { body: { tasks: names('Write report', 'Pay rent', 'Call mum', 'Book train') } })],
    [{ t: 'Write report', m: 'toBeVisible' }]);
  assert.equal(g.readsDropped, undefined);
});

const own = extra => ({ op: 'halve-list', endpoint: LIST, path: ['tasks'], of: 3, ...extra });
const HALVE_LIST = { halveList: { endpoint: LIST, path: ['tasks'] } };
test('the note follows the list halve-list cut, not the main list', () => {
  const ok = run([blackout(), faultRow(KEY, value, { error: ASSERT, errorKind: 'assertion' }), faultRow(KEY, own({ touched: true }), { status: 'passed' })],
    { ...HALVE_LIST, mainList: { endpoint: 'GET http://app.test/api/home', path: ['data'], touched: false, checked: false } });
  assert.ok(ok.notes.some(n => /second half/.test(n)), 'its own list is read: note, even though the main list is not');
  const no = run([blackout(), faultRow(KEY, value, { error: ASSERT, errorKind: 'assertion' }), faultRow(KEY, own({}), { status: 'passed' })],
    { ...HALVE_LIST, ...READS_LIST });
  assert.ok(!no.notes.some(n => /second half/.test(n)), 'its own list is not read: no note, even though the main list is');
});

test('no note when the test stayed green without the only rows holding a value it reads', () => {
  const r = run([blackout(), faultRow(KEY, value, { error: ASSERT, errorKind: 'assertion' }), faultRow(KEY, own({ touched: true, readsDropped: true }), { status: 'passed' })],
    HALVE_LIST);
  assert.equal(r.grade, 'strong');
  assert.ok(!r.notes.some(n => /second half/.test(n)));
  assert.equal(r.halveSurvived, undefined);
});

test('the toHaveCount suggestion uses the list halve-list cut', () => {
  const p = { info: { [KEY]: { fixes: { lists }, mainList: { endpoint: TASKS, path: ['tasks'] },
    halveList: { endpoint: 'GET http://app.test/api/menu', path: ['items'] }, expects: ['toBeVisible'] } }, tests: { [KEY]: { faults: [{ op: 'blackout' }] } } };
  const r = { key: KEY, title: 't', file: 'a.spec.ts', line: 1, grade: 'unproven', reason: '', notes: [], halveSurvived: true };
  suggest({ results: [r] }, p, '');
  assert.equal(r.suggestions.find(s => s.kind === 'check-row-count').code, "await expect(page.getByTestId('nav-item')).toHaveCount(4);");
});

test('a list inside one row (rich-text blocks) is not cut', () => {
  const f = pick([endpoint('GET', '/api/articles', { body: { results: [{ title: 'A', content: names('p1', 'p2', 'p3', 'p4', 'p5', 'p6') }, { title: 'B', content: [] }] } })], []);
  assert.deepEqual(f.path, ['results']);
});

test('between two lists alike in every other way, it cuts the one the test fetched more often', () => {
  const rows = names('Roy Kent', 'Jamie Tartt', 'Sam Obisanya', 'Dani Rojas');
  const f = pick([endpoint('GET', '/admin/recent-documents', { body: { data: rows }, inBody: 1 }),
    endpoint('GET', '/api/authors', { body: { results: rows.slice(0, 2) }, inBody: 3 })], [{ t: 'Roy Kent', m: 'toBeVisible' }]);
  assert.equal(f.endpoint, 'GET http://app.test/api/authors', 'the table it filters is fetched again each time');
});

test('no note for a test that already has a count assertion: the list it counts may not have been shortened', () => {
  const r = run([blackout(), faultRow(KEY, value, { error: ASSERT, errorKind: 'assertion' }), faultRow(KEY, own({ touched: true }), { status: 'passed' })],
    { ...HALVE_LIST, expects: ['toBeVisible', 'toHaveCount'], countsRows: true });
  assert.ok(!r.notes.some(n => /second half/.test(n)), 'a filtered result of one row is not halved, so its toHaveCount(2) stays green');
  assert.equal(r.halveSurvived, undefined);
});

test('the planner marks a count of rows that are there, not a check that something is gone or not empty', () => {
  const plan = asserted => {
    const r = row({ title: 'counts', endpoints: [endpoint('GET', '/api/tasks', { body: { tasks: names('a', 'b') } })], asserted });
    return buildPlan({ rows: twice(r), setupProjects: [] }, { maxTargeted: 3, experimental: ['halve-list'] }).info[r.key];
  };
  assert.equal(plan([{ t: '2', m: 'toHaveCount', k: 'count' }]).countsRows, true);
  assert.equal(plan([{ t: '3', m: 'not.toHaveCount', k: 'count' }]).countsRows, undefined);
  assert.equal(plan([{ t: 'a', m: 'toHaveCount' }]).countsRows, undefined, 'the text of a counted row is no count');
});

test('a counted number is not taken for a value the test reads', () => {
  const r = row({ title: 'n', endpoints: [endpoint('GET', '/api/tasks', { body: { tasks: [{ id: 7, title: 'x' }, { id: 8, title: 'y' }] } })],
    asserted: [{ t: '7', m: 'toHaveCount', k: 'count' }] });
  const p = buildPlan({ rows: twice(r), setupProjects: [] }, { maxTargeted: 3, experimental: ['halve-list'] });
  assert.equal(p.tests[r.key].faults.find(f => f.op === 'halve-list').touched, undefined);
});

test('a settings or permissions list is cut only by a test that reads it in its body, and when no data list is there', () => {
  const perms = o => endpoint('GET', '/api/permissions', { body: { permissions: names('Can edit', 'Can publish', 'Can delete') }, ...o });
  const reads = [{ t: 'Can edit', m: 'toBeVisible', at: 'a.spec.ts:3', loc: 'x' }];
  assert.equal(pick([perms()], reads).endpoint, 'GET http://app.test/api/permissions');
  assert.equal(pick([perms({ inBody: 0 })], reads), undefined, 'loaded in setup: the frame of the app');
  assert.equal(pick([perms()], []), undefined, 'not read');
  assert.equal(pick([perms(), endpoint('GET', '/api/users', { body: { users: names('Ann', 'Bob') } })], reads).endpoint, 'GET http://app.test/api/users');
});

test('two value checks without a place are two checks, not one', () => {
  const tasks = names('Write report', 'Pay rent', 'Call mum', 'Book train');
  const f = pick([endpoint('GET', '/api/tasks', { body: { tasks } })],
    [{ t: 'Write report', m: 'toBe', k: 'value' }, { t: 'Book train', m: 'toBe', k: 'value' }]);
  assert.equal(f.readsDropped, true, 'the second one reads only a dropped row');
});

test('a test that checks the list is not empty still gets the exact-count suggestion', () => {
  assert.ok(suggestFor({ endpoint: TASKS, path: ['tasks'] }, {}, ['toHaveCount']));
});

test('a raise by a text check does not claim the test counts rows', () => {
  const r = run([blackout(), faultRow(KEY, value, { status: 'passed' }), faultRow(KEY, halve, { error: 'Error: expect(locator).toHaveText(expected) failed', errorKind: 'assertion' })]);
  assert.equal(r.grade, 'strong');
  assert.match(r.reason, /dropped in GET \/api\/tasks: an assertion failed without the missing rows\.$/);
});

test('a check on the whole table reads kept rows too, so it never marks the dropped rows as read', () => {
  const tasks = names('Write report', 'Pay rent', 'Call mum', 'Book train');
  const f = pick([endpoint('GET', '/api/tasks', { body: { tasks } })],
    [{ t: 'Write report\tPay rent\tCall mum\tBook train', m: 'toBeVisible', loc: "locator('table')" }]);
  assert.equal(f.touched, true);
  assert.equal(f.readsDropped, undefined);
});

test('a locator that matches every row records one text per row, and still counts as one check on kept rows', () => {
  const tasks = names('Write report', 'Pay rent', 'Call mum', 'Book train');
  const each = tasks.map(t => ({ t: t.title, m: 'not.toHaveCount', loc: "getByTestId('task-row')", at: 'a.spec.ts:3' }));
  const f = pick([endpoint('GET', '/api/tasks', { body: { tasks } })], each);
  assert.equal(f.readsDropped, undefined);
});
