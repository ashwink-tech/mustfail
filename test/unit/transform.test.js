'use strict';
// What a data fault does to one JSON response, including a list or value that is the whole response.
const test = require('node:test');
const assert = require('node:assert/strict');
const { _internal: { transform } } = require('../../lib/fixture');
const { grade } = require('../../lib/grade');
const { faultRow } = require('./helpers');

const bare = () => [{ title: 'Write report', done: true }, { title: 'Pay rent', done: false }, { title: 'Call mum', done: true }];

test('list faults reach a list that is the whole response (GET /items answering [...])', () => {
  const e = transform(bare(), { op: 'empty-list', path: [] });
  assert.deepEqual(e.json, []); assert.equal(e.changed, 1);
  const c = transform(bare(), { op: 'change-rows', path: [] });
  assert.ok(c.json.every(x => x.title.startsWith('mustfail-'))); assert.equal(c.changed, 1);
  const f = transform(bare(), { op: 'flip-booleans', path: [] });
  assert.deepEqual(f.json.map(x => x.done), [false, true, false]); assert.equal(f.changed, 1);
  const v = transform(bare(), { op: 'change-value', path: ['*', 'title'], sameInRow: true });
  assert.ok(v.json.every(x => x.title.startsWith('mustfail-')));
});

test('list faults on a list inside an object work as before', () => {
  const e = transform({ tasks: bare(), total: 3 }, { op: 'empty-list', path: ['tasks'] });
  assert.deepEqual(e.json, { tasks: [], total: 3 });
  assert.equal(transform({ tasks: bare() }, { op: 'empty-list', path: ['missing'] }).changed, 0, 'a path that is not there changes nothing');
});

test('change-value reaches a single value that is the whole response (GET /count answering 42)', () => {
  for (const v of [42, 'Active', false, 0]) {
    for (const sameInRow of [false, true]) {
      const out = transform(v, { op: 'change-value', path: [], ...(sameInRow ? { sameInRow } : {}) });
      assert.notEqual(out.json, v, `${JSON.stringify(v)} changed (sameInRow ${sameInRow})`);
      assert.equal(out.changed, 1);
    }
  }
  assert.equal(transform({ a: 1 }, { op: 'change-value', path: [] }).changed, 0, 'an object as a whole is not a value to change');
  assert.equal(transform(null, { op: 'change-value', path: [] }).changed, 0);
});

const LIST = 'GET http://app.test/api/tasks';
const KEY = 'chromium › a.spec.ts › t';
const info = { [KEY]: { title: 't', file: 'a.spec.ts', line: 1, project: 'chromium', expects: ['toHaveText'], visibilityOnly: false, sleeps: 0, assertionsLinked: true } };
const reason = fault => grade({ info, excluded: {}, tests: {} }, { rootDir: '', rows: [
  faultRow(KEY, { op: 'blackout' }, { applied: 5, error: 'Error: expect(locator).toHaveText() failed', errorKind: 'assertion' }),
  faultRow(KEY, { endpoint: LIST, path: [], linked: true, ...fault }, { error: 'Error: expect(locator).toHaveText(expected) failed', errorKind: 'assertion' })] }).results[0].reason;

test('a list or value that is the whole response is described by its call, not as `(root)`', () => {
  assert.equal(reason({ op: 'change-value' }), 'Failed when the value GET /api/tasks returns changed.');
  assert.equal(reason({ op: 'empty-list' }), 'Failed when GET /api/tasks returned an empty list.');
  assert.match(reason({ op: 'change-rows' }), /the text fields in every row of GET \/api\/tasks changed/);
  assert.match(reason({ op: 'flip-booleans' }), /the true\/false fields in every row of GET \/api\/tasks flipped/);
});

test('a number changed in every row is never the right one of another row', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ number: 1001 + i }));
  const { json, changed } = transform(rows.map(x => ({ ...x })), { op: 'change-value', path: ['*', 'number'] });
  assert.equal(changed, 12);
  assert.ok(json.every(x => !rows.some(y => y.number === x.number)));
});

const change = (rows, field) => transform(structuredClone(rows), { op: 'change-value', path: ['*', field], sameInRow: true }).json;
test('a changed number never reaches an id or an order number that happens to be the same', () => {
  assert.deepEqual(change([{ id: 21, points: 21, shown: 21, owner: { userId: 21 }, tagIds: [21] }], 'points'), [{ id: 21, points: 28, shown: 28, owner: { userId: 21 }, tagIds: [21] }]);
  assert.deepEqual(change([{ number: 21, points: 21 }], 'points'), [{ number: 1_000_000_028, points: 28 }]);
  assert.deepEqual(transform({ id: 5, count: 5 }, { op: 'change-value', path: ['count'], sameInRow: true }).json, { id: 5, count: 12 });
});
test('a wrong order number is one no record has, in every copy, and does not contain the right one', () => {
  for (const sameInRow of [true, false]) assert.deepEqual(transform([{ orderNumber: 21, total: 40 }], { op: 'change-value', path: ['*', 'orderNumber'], sameInRow }).json, [{ orderNumber: 1_000_000_028, total: 40 }]);
  assert.deepEqual(change([{ number: 21, label: 21 }], 'number'), [{ number: 1_000_000_028, label: 1_000_000_028 }]);
  const { nobodys } = require('../../lib/shared');
  for (let v = 0; v < 20000; v++) { const n = nobodys(v); assert.ok(n > 1e9 && n < 2 ** 31 && !String(n).includes(String(v)), `${v} -> ${n}`); }
  for (const v of [99_999_999, 1e8, 999_999_999]) assert.ok(nobodys(v) > 1e9 && nobodys(v) < 2 ** 31, String(v));
  assert.ok(nobodys(9e12) < 0 && nobodys(-3) < 0);
});
test('a number changed in its row is never the right one of another row', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: i, position: i + 1 }));
  assert.ok(change(rows, 'position').every(x => !rows.some(y => y.position === x.position)));
});
