'use strict';
// The @survives-outage tag: no run with every API call failing, the other faults as usual.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan } = require('../../lib/plan');
const { grade } = require('../../lib/grade');
const { endpoint, row, twice, faultRow } = require('./helpers');

const list = () => endpoint('GET', '/api/tasks', { body: { tasks: [{ title: 'Write report' }, { title: 'Send it' }] } });
const tagged = (o = {}) => row({ endpoints: [list()], asserted: [{ t: 'Write report', m: 'toHaveText' }], survivesOutage: true, ...o });
const ops = (p, r) => p.tests[r.key].faults.filter(Boolean).map(f => f.op);

test('the plan drops the blackout for a tagged test and keeps its other faults', () => {
  const r = tagged();
  const on = buildPlan({ rows: twice(r) }), off = buildPlan({ rows: twice(r) }, { outageTag: false });
  assert.equal(ops(off, r)[0], 'blackout');
  assert.deepEqual(ops(on, r), ops(off, r).slice(1));
  assert.ok(ops(on, r).includes('change-value'));
});

test('a tagged test no other fault can reach is left out, and says why', () => {
  const r = tagged({ endpoints: [endpoint('GET', '/api/ping')], asserted: [] });
  const p = buildPlan({ rows: twice(r) });
  assert.equal(p.tests[r.key], undefined);
  assert.match(p.excluded[r.key], /Tagged @survives-outage.*no other fault could be aimed/);
});

const KEY = 'chromium › a.spec.ts › t', LIST = 'GET http://app.test/api/tasks';
const run = (rows, extra = {}) => grade({ info: { [KEY]: { title: 't', file: 'a.spec.ts', line: 1, project: 'chromium', expects: ['toHaveText'], visibilityOnly: false,
  sleeps: 0, assertionsLinked: true, survivesOutage: true, ...extra } }, excluded: {}, tests: {} }, { rootDir: '', rows }).results[0];
const value = { op: 'change-value', endpoint: LIST, path: ['tasks', '*', 'title'], linked: true };
const write = { op: 'fail-write', endpoint: 'POST http://app.test/api/tasks', persisting: true };
const ASSERT = { error: 'Error: expect(locator).toHaveText(expected) failed', errorKind: 'assertion' };
const green = { status: 'passed' };

test('strong when an assertion fails on changed data, weak when it does not', () => {
  assert.equal(run([faultRow(KEY, value, ASSERT)]).grade, 'strong');
  const weak = run([faultRow(KEY, value, green)]);
  assert.equal(weak.grade, 'weak');
  assert.equal(weak.reason, 'It stayed green when `tasks[*].title` changed in GET /api/tasks.');
  assert.ok(weak.notes.includes('Tagged @survives-outage: not run with every API call failing.'));
});

test('staying green through a failed write is allowed, noticing one still counts', () => {
  const ok = run([faultRow(KEY, write, green), faultRow(KEY, value, ASSERT)]);
  assert.equal(ok.grade, 'strong');
  assert.ok(ok.notes.some(n => /POST \/api\/tasks returned 500, which its tag allows/.test(n)));
  assert.equal(run([faultRow(KEY, write, green)]).grade, 'not measurable', 'nothing else says anything about it');
  assert.equal(run([faultRow(KEY, write, ASSERT)]).grade, 'strong');
});

test('the tag hides neither an empty test nor data the test mocks itself', () => {
  assert.equal(run([faultRow(KEY, value, green)], { expects: [] }).grade, 'decorative');
  assert.equal(run([faultRow(KEY, value, green)], { checksMockedData: true, mockedEndpoints: [LIST] }).grade, 'not measurable');
  assert.equal(run([faultRow(KEY, value, { ...green, applied: 0 })]).grade, 'not measurable');
  assert.equal(run([]).grade, 'not measurable');
});

test('without a plan the tag is ignored, and the note says so', () => {
  const r = run([faultRow(KEY, { op: 'blackout' }, green)], { survivesOutage: undefined, tagIgnored: true });
  assert.equal(r.grade, 'decorative'); assert.equal(r.tag, 'ignored');
  assert.ok(r.notes.some(n => /tag was not used: that needs a mustfail cloud plan or trial/.test(n)));
});
