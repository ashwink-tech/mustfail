'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { addUnstarted, suspects, retryPlan, mergeRetry } = require('../../lib/lost');
const { isLost } = require('../../lib/runs');

let t = 0;
const run = (key, status, fault, extra = {}) => ({ key, title: key, status, started: ++t, error: status === 'passed' ? '' : 'Error: boom', fault, ...extra });
const lostFault = (op = 'fail-write') => ({ op, endpoint: 'POST http://app.test/save', applied: 0, handlerErrors: 0, bodyStarted: false });
const realFault = (op = 'blackout') => ({ op, applied: 3, handlerErrors: 0, bodyStarted: true });

test('a run that broke in setup before its fault touched anything is lost', () => {
  assert.equal(isLost(run('a', 'failed', lostFault())), true);
});

test('a setup break the fault caused (it touched calls) is not lost', () => {
  assert.equal(isLost(run('a', 'failed', { ...lostFault('blackout'), applied: 4 })), false);
});

test('passing, body-started and expected-fail runs are not lost', () => {
  assert.equal(isLost(run('a', 'passed', lostFault())), false);
  assert.equal(isLost(run('a', 'failed', { ...lostFault(), bodyStarted: true })), false);
  assert.equal(isLost(run('a', 'failed', lostFault(), { expectedFail: true })), false);
  assert.equal(isLost(run('a', 'failed', { op: 'alone', applied: 0, bodyStarted: false })), false);
});

test('suspects are the tests that failed just before a stretch of lost runs', () => {
  const rows = [
    run('fine', 'passed', realFault()),
    run('leaker', 'failed', realFault()),
    run('setup-only', 'failed', { ...realFault(), bodyStarted: false }),
    run('x', 'failed', lostFault()),
    run('y', 'failed', lostFault()),
  ];
  assert.deepEqual(suspects(rows), ['leaker']);
});

test('retry plan runs suspects clean at repeat 0 and lost runs from repeat 1', () => {
  const rows = [run('leaker', 'failed', realFault()), run('x', 'failed', lostFault()), run('x', 'failed', lostFault('empty-list'))];
  const r = retryPlan({ tests: {}, info: {}, setupProjects: [] }, rows);
  assert.equal(r.lost, 2);
  assert.deepEqual(r.plan.tests.leaker.faults, [{ op: 'clean' }]);
  assert.equal(r.plan.tests.x.faults[0], null);
  assert.deepEqual(r.plan.tests.x.faults.slice(1).map(f => [f.op, f.retryOf]), [['fail-write', 1], ['empty-list', 2]]);
  assert.equal(r.plan.tests.x.faults[1].applied, undefined);
  assert.equal(r.plan.maxFaults, 3);
});

test('no lost runs, no retry', () => {
  assert.equal(retryPlan({ tests: {} }, [run('a', 'failed', realFault())]), null);
});

test('a recovered retry replaces its lost run; one lost again stays lost', () => {
  const rows = [run('x', 'failed', lostFault()), run('y', 'failed', lostFault())];
  const retried = [
    run('x', 'failed', { ...lostFault(), applied: 1, bodyStarted: true, retryOf: 0 }),
    run('y', 'failed', { ...lostFault(), retryOf: 1 }),
    run('leaker', 'passed', { op: 'clean', applied: 1, bodyStarted: true }),
  ];
  const m = mergeRetry(rows, retried, ['leaker']);
  assert.equal(m.rows.length, 2);
  assert.equal(isLost(m.rows[0]), false);
  assert.equal(m.rows[0].retried, true);
  assert.equal(isLost(m.rows[1]), true);
  assert.deepEqual([m.info.lost, m.info.recovered, m.info.stillLost], [2, 1, 1]);
});

test('a run whose body start is unknown (body tracking off) is never lost', () => {
  assert.equal(isLost(run('a', 'failed', { ...lostFault(), bodyStarted: undefined })), false);
});

// A beforeAll hook that fails: Playwright fails the first test and skips the others, and mustfail's fixtures never start.
const row = (key, file, status, repeat, error = '') => ({ key, title: key, project: '', file, status, repeat, started: ++t, error });
const planned = (...ops) => ({ faults: ops.map(op => op && { op, endpoint: 'GET http://app.test/x' }) });

test('a failed beforeAll hook: the test it failed and the ones it kept from running are lost, with the fault they were to have', () => {
  const plan = { tests: { one: planned('blackout', 'empty-list'), two: planned('blackout', 'change-value') } };
  const rows = addUnstarted(plan, [
    row('one', 'a.spec.ts', 'failed', 0, 'Error: hook'), row('two', 'a.spec.ts', 'skipped', 0),
    { ...row('one', 'a.spec.ts', 'failed', 1, 'Error: real'), fault: { op: 'empty-list', applied: 1, handlerErrors: 0, bodyStarted: true } },
    row('two', 'a.spec.ts', 'skipped', 1)]);
  assert.deepEqual(rows.map(isLost), [true, true, false, false]);
  assert.deepEqual(rows.slice(0, 2).map(r => [r.fault.op, r.fault.notRun, r.error]), [['blackout', undefined, 'Error: hook'], ['blackout', true, 'Error: hook']]);
  assert.equal(rows[3].fault, undefined, 'skipped for another reason: no hook failed in that run');
  const retry = retryPlan({ tests: plan.tests, info: {} }, rows);
  assert.deepEqual(retry.plan.tests.two.faults, [null, { op: 'blackout', endpoint: 'GET http://app.test/x', retryOf: 1 }]);
});

test('addUnstarted leaves alone: other files, runs with nothing planned, a serial test on its own, setup projects', () => {
  const plan = { setupProjects: ['login'], tests: { a: planned('blackout'), b: planned('blackout'), c: planned(null), d: planned('alone') } };
  const rows = [row('a', 'a.spec.ts', 'failed', 0, 'Error: hook'), row('b', 'b.spec.ts', 'skipped', 0), row('c', 'a.spec.ts', 'skipped', 0), row('d', 'a.spec.ts', 'skipped', 0)];
  assert.deepEqual(addUnstarted(plan, rows).map(r => !!r.fault), [true, false, false, false]);
  const signIn = [{ ...row('login', 'a.spec.ts', 'failed', 0, 'Error: no'), project: 'login' }, { ...row('a', 'a.spec.ts', 'skipped', 0), project: '' }];
  assert.equal(addUnstarted(plan, signIn), signIn);
});

test('the test that failed before a hook broke is a suspect', () => {
  const plan = { tests: { x: planned('blackout'), y: planned('blackout') } };
  const rows = addUnstarted(plan, [run('leaker', 'failed', realFault()), row('x', 'a.spec.ts', 'failed', 0, 'Error: hook'), row('y', 'a.spec.ts', 'skipped', 0)]);
  assert.deepEqual(suspects(rows), ['leaker']);
});

test('retries in a serial group get runs of their own, in the order of the group', () => {
  const info = { second: { serialGroup: 'g', line: 9 }, first: { serialGroup: 'g', line: 5 }, other: { line: 1 } };
  const rows = [run('second', 'failed', lostFault('blackout')), run('first', 'failed', lostFault('blackout')), run('first', 'failed', lostFault('empty-list')), run('other', 'failed', lostFault('blackout'))];
  const { plan } = retryPlan({ tests: {}, info }, rows);
  const at = key => plan.tests[key].faults.map(f => (f ? f.retryOf : null));
  assert.deepEqual(at('first'), [null, 1, 2]);
  assert.deepEqual(at('second'), [null, null, null, 0]);
  assert.deepEqual(at('other'), [null, 3]);
  assert.equal(plan.maxFaults, 4);
});
