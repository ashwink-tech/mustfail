'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { printable, pageErrorLine } = require('../../lib/shared');
const { buildPlan } = require('../../lib/plan');
const { grade } = require('../../lib/grade');
const { _internal: { trim } } = require('../../lib/upload');
const { settlePages, _internal: { contexts } } = require('../../lib/fixture');
const { endpoint, row, faultRow } = require('./helpers');

const LIST = 'GET http://app.test/api/tasks', KEY = 'chromium › a.spec.ts › t';
const CRASH = "TypeError: Cannot read properties of undefined (reading '0')";
const down = { op: 'blackout' }, value = { op: 'change-value', endpoint: LIST, path: ['tasks', '*', 'title'], linked: true };
const threw = (r, ...pageErrors) => ({ ...r, fault: { ...r.fault, pageErrors } });
const passed = fault => faultRow(KEY, fault, { status: 'passed' });
const failed = fault => faultRow(KEY, fault, { error: 'Error: expect(locator).toHaveText(expected) failed', errorKind: 'assertion' });
const run = (rows, extra = {}) => grade({ excluded: {}, tests: {}, info: { [KEY]: { title: 't', file: 'a.spec.ts', line: 1, project: 'chromium', expects: ['toHaveText'],
  visibilityOnly: false, sleeps: 0, assertionsLinked: true, ...extra } } }, { rootDir: '', rows }).results[0];

test('printable: drops terminal codes and control characters, keeps the text', () => {
  assert.equal(printable('a\u001b[31mred\u001b[0m\u001b[2K b\tc\nd'), 'ared b c d');
  assert.equal(printable('\u001b]8;;http://evil.test\u001b\\click\u001b]8;;\u0007 me\u0007\u009b'), 'click me');
  assert.equal(printable('Zażółć › 価格 [2K]'), 'Zażółć › 価格 [2K]');
  assert.equal(printable(undefined), '');
});

test('pageErrorLine: the first line with its name, whatever was thrown', () => {
  assert.equal(pageErrorLine(Object.assign(new TypeError("x is\nundefined"))), 'TypeError: x is');
  assert.equal(pageErrorLine(new Error('Request failed')), 'Request failed');
  assert.equal(pageErrorLine({ name: 'TypeError', message: 'TypeError: no' }), 'TypeError: no');
  assert.equal(pageErrorLine(0), '0'); assert.equal(pageErrorLine(undefined), null);
  assert.equal(pageErrorLine(new Error('ResizeObserver loop completed with undelivered notifications.')), null);
  assert.equal(pageErrorLine(new Error('x'.repeat(900))).length, 200);
});

test('a decorative test: the reason says the page threw, and the error stands beside it', () => {
  const r = run([threw(passed(down), CRASH)]);
  assert.equal(r.grade, 'decorative');
  assert.equal(r.reason, 'Stayed green with every API call failing (1 call failed), while the page threw an uncaught error.');
  assert.equal(r.pageError, CRASH);
  assert.equal(run([threw(passed(down), CRASH)], { expects: [] }).reason, 'No assertion ran in this test, and it stayed green with every API call failing, while the page threw an uncaught error.');
  // The error can quote a response, so it is not uploaded.
  assert.ok(!JSON.stringify(trim({ results: [r] })).includes('Cannot read'));
});

test('any other grade gets a note, and only for runs the test stayed green through', () => {
  const r = run([threw(failed(down), 'Error: a'), threw(passed(value), CRASH)]);
  assert.equal(r.grade, 'weak');
  assert.ok(r.notes.includes('Stayed green while the page threw an uncaught error, when `tasks[*].title` changed in GET /api/tasks.'), r.notes.join());
  assert.equal(r.pageError, CRASH);
  const strong = run([threw(failed(down), CRASH), threw(failed(value), CRASH)]);
  assert.equal(strong.grade, 'strong'); assert.equal(strong.pageError, undefined); assert.deepEqual(strong.notes, []);
});

test('an error the page throws with no fault is not put down to the fault, whatever number is in it', () => {
  const r = run([threw(passed(down), 'Widget 12 failed')], { pageErrors: ['Widget 7 failed'] });
  assert.equal(r.reason, 'Stayed green with every API call failing (1 call failed).'); assert.equal(r.pageError, undefined);
  assert.equal(run([threw(passed(down), 'Widget 12 failed', CRASH)], { pageErrors: ['Widget 7 failed'] }).pageError, CRASH);
});

test('the plan keeps what the page threw in either baseline run', () => {
  const at = row({ title: 't', endpoints: [endpoint('GET', '/api/tasks', { body: { tasks: [{ title: 'Milk' }] } })] });
  const plan = buildPlan({ rows: [at, { ...at, repeat: 1, traffic: { ...at.traffic, pageErrors: ['Widget 7 failed'] } }] }, { maxTargeted: 3 });
  assert.deepEqual(plan.info[KEY].pageErrors, ['Widget 7 failed']);
  assert.equal(buildPlan({ rows: [at, { ...at, repeat: 1 }] }, { maxTargeted: 3 }).info[KEY].pageErrors, undefined);
});

test('the end of a test waits for what each open page already threw, and never for a page that cannot answer', async () => {
  const asked = [], info = {};
  const page = (name, answer, closed = false) => ({ isClosed: () => closed, evaluate: () => { asked.push(name); return answer; } });
  contexts.set(info, [{ pages: () => [page('one', Promise.resolve()), page('closed', null, true)] }, { pages: () => [page('gone', Promise.reject(new Error('page closed')))] }]);
  await settlePages(info);
  assert.deepEqual(asked, ['one', 'gone']);
  contexts.set(info, [{ pages: () => [page('dialog', new Promise(() => {}))] }]);
  const t0 = Date.now(); await settlePages(info);
  assert.ok(Date.now() - t0 < 2000);
  await settlePages({}); // an API-only test has no pages
});
