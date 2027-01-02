'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan } = require('../../lib/plan');
const { grade } = require('../../lib/grade');
const { aboutSignIn } = require('../../lib/sign-in');
const { confirmPlan, mergeConfirm } = require('../../lib/confirm');
const { markBodyStarted, _internal: { faulter } } = require('../../lib/fixture');
const { API, endpoint, row, twice, faultRow } = require('./helpers');

const LOGIN = 'POST http://app.test/api/login';
const login = (o = {}) => ({ ...endpoint('POST', '/api/login', { write: true, ...o }), auth: true, ...(o.status ? { status: o.status } : {}) });
const list = endpoint('GET', '/api/tasks', { body: { tasks: [{ title: 'Buy milk' }] } });
const planned = (title, endpoints, extra = {}, opts) => {
  const r = row({ title, endpoints, asserted: [], expects: [{ matcher: 'toHaveURL', ms: 5 }], ...extra });
  return { r, plan: buildPlan({ rows: twice(r) }, opts) };
};
const signInRuns = ({ r, plan }) => ((plan.tests[r.key] || { faults: [] }).faults).filter(f => f && f.op === 'fail-sign-in');
const GREEN = { status: 'passed' }, ASSERT = { error: 'Error: expect(page).toHaveURL(expected) failed', errorKind: 'assertion' },
  WAIT = { error: 'TimeoutError: page.waitForURL: Timeout 2000ms exceeded.', errorKind: 'action' };
/** Grades a test named `title` whose run with every call failing ended as `down`, and the one with a failing sign-in as `signIn`. */
function graded(title, { endpoints = [login(), list], down = GREEN, signIn, others = [], extra } = {}) {
  const { r, plan } = planned(title, endpoints, extra);
  const rows = [faultRow(r.key, { op: 'blackout' }, down), ...others.map(([f, o]) => faultRow(r.key, f, o)),
    ...(signIn ? [faultRow(r.key, { op: 'fail-sign-in', endpoint: LOGIN }, signIn)] : [])];
  const out = grade(plan, { rootDir: '', rows });
  return { ...out.results[0], all: out, plan, rows };
}

test('which titles and file names are about signing in', () => {
  const about = (title, file = 'a.spec.ts') => aboutSignIn(`chromium › ${file} › ${title}`, file);
  for (const t of ['logs in with the right password', 'Logging in without valid credentials', 'log-in works', 'user signs out', 'Sign-in page › works', 'signed out users are sent away',
    'a wrong password shows an error', 'rejects invalid credentials', 'SSO', '2FA code is asked for']) assert.ok(about(t), t);
  for (const t of ['shows the tasks', 'catalog in Spanish', 'design in progress', 'lists blog entries', 'authors can edit', 'assigns an owner', 'changes the password', 'expires other sessions']) assert.ok(!about(t), t);
  for (const f of ['login.spec.ts', 'e2e/auth.spec.ts', 'login_page.spec.ts', 'e2e\\login.spec.ts']) assert.ok(about('works', f), f);
  assert.ok(!about('works', 'login/tasks.spec.ts'), 'a folder holds many kinds of test');
});

test('the extra run: only for a test about signing in that signs in itself, in its body', () => {
  assert.deepEqual(signInRuns(planned('logs in', [login(), list])), [{ op: 'fail-sign-in', endpoint: LOGIN }]);
  assert.equal(signInRuns(planned('shows the tasks', [login(), list])).length, 0);
  assert.equal(signInRuns(planned('logs in', [login({ inBody: 0 }), list])).length, 0, 'signed in by a beforeEach');
  assert.equal(signInRuns(planned('logs in', [login({ real: 0, mocked: true }), list])).length, 0, 'the test answers it itself');
  assert.equal(signInRuns(planned('logs in', [{ ...endpoint('GET', '/api/session'), auth: true }, list])).length, 0, 'only reads its session');
  assert.equal(signInRuns(planned('logs in', [login(), list], { survivesOutage: true })).length, 0, 'tagged as a test of an outage');
});

test('a test that makes no other call is planned too, instead of "no API calls seen"', () => {
  const it = planned('a wrong password shows an error', [login({ status: 401 })]);
  assert.deepEqual(it.plan.excluded, {});
  assert.deepEqual(it.plan.tests[it.r.key].faults.map(f => f.op), ['blackout', 'fail-sign-in']);
  const not = planned('shows the page', [login()]);
  assert.match(not.plan.excluded[not.r.key], /No API calls seen/);
});

test('of several sign-in calls, the one that signs in is named, and a sign-out only when it is alone', () => {
  const out = { ...endpoint('POST', '/api/auth/logout', { write: true }), auth: true };
  const csrf = { ...endpoint('POST', '/api/auth/csrf', { write: true }), auth: true };
  assert.equal(signInRuns(planned('logs in and out', [out, csrf, login(), list]))[0].endpoint, LOGIN);
  assert.match(signInRuns(planned('logs out', [out, list]))[0].endpoint, /logout/);
  assert.match(signInRuns(planned('Signing out revokes the cookie', [login(), out, list]))[0].endpoint, /logout/, 'it signs in only to get started');
  assert.equal(signInRuns(planned('a signed out user sees the login page', [login(), list])).length, 0, 'its sign-in is setup and it makes no sign-out');
  assert.equal(signInRuns(planned('signs in and stays signed in', [login(), list]))[0].endpoint, LOGIN);
});

test('strong when an assertion notices the failed sign-in, and the notes say what the other calls showed', () => {
  const r = graded('logs in', { signIn: ASSERT });
  assert.equal(r.grade, 'strong');
  assert.equal(r.reason, 'Failed when POST /api/login returned 500.');
  assert.ok(r.notes.includes('Stayed green with every other API call failing.'), r.notes.join());
  assert.equal(r.evidence, ASSERT.error);
});

test('write-gated when only a wait notices it, decorative when nothing does', () => {
  const gated = graded('logs in', { signIn: WAIT });
  assert.equal(gated.grade, 'write-gated');
  assert.match(gated.reason, /only because a wait timed out/);
  const green = graded('logs in', { signIn: GREEN });
  assert.equal(green.grade, 'decorative');
  assert.match(green.reason, /failing \(1 call failed\), its own sign-in \(POST \/api\/login\) included\.$/);
});

test('a refused sign-in: weak when any error will do, strong when it has to be that one', () => {
  const endpoints = [login({ status: 401 })];
  const any = graded('a wrong password shows an error', { endpoints, down: { ...GREEN, applied: 0 }, signIn: GREEN });
  assert.equal(any.grade, 'weak');
  assert.match(any.reason, /returned 500 instead of 401: any error will do/);
  assert.ok(!any.notes.some(n => /No API call/.test(n)), any.notes.join());
  assert.equal(graded('a wrong password shows an error', { endpoints, down: { ...GREEN, applied: 0 }, signIn: ASSERT }).grade, 'strong');
});

test('with no other call in the fault run, passing without the sign-in is decorative', () => {
  const r = graded('logs in', { down: { ...GREEN, applied: 0 }, signIn: GREEN });
  assert.equal(r.grade, 'decorative');
  assert.match(r.reason, /before any other API call/);
  assert.equal(r.noCalls, undefined, 'not left in the report');
});

test('a run that says nothing changes nothing', () => {
  for (const o of [{ ...ASSERT, applied: 0 }, { ...ASSERT, bodyStarted: false }, { ...ASSERT, handlerErrors: 1 }, { status: 'skipped' }]) {
    const r = graded('logs in', { signIn: o });
    assert.equal(r.grade, 'decorative', JSON.stringify(o));
    assert.ok(r.notes.some(n => /was let through/.test(n)));
  }
  assert.equal(graded('logs in', { down: { ...GREEN, applied: 0 }, signIn: { ...ASSERT, applied: 0 } }).grade, 'not measurable');
});

test('another decorative test says its sign-in was let through, and how to have it tested', () => {
  const r = graded('the page has a heading');
  assert.equal(r.grade, 'decorative');
  assert.match(r.notes.join(), /let through\. If this test is about signing in, say so in its title/);
  assert.ok(!graded('the page has a heading', { endpoints: [login({ inBody: 0 }), list] }).notes.length, 'not for a sign-in in setup');
});

test('it raises what the other calls left open, and never touches a grade that says more', () => {
  const open = graded('logs in', { down: ASSERT, signIn: ASSERT });
  assert.equal(open.grade, 'strong');
  assert.match(open.notes.join(), /^Graded unproven on its other calls/);
  const value = { op: 'change-value', endpoint: list.key, path: ['tasks', '*', 'title'], linked: true };
  const extra = { asserted: [{ t: 'Buy milk', m: 'toHaveText' }] };
  assert.equal(graded('logs in', { down: ASSERT, others: [[value, GREEN]], signIn: ASSERT, extra }).grade, 'weak');
  const strong = graded('logs in', { down: ASSERT, others: [[value, ASSERT]], signIn: GREEN, extra });
  assert.equal(strong.grade, 'strong');
  assert.match(strong.reason, /tasks\[\*\]\.title/);
});

test('the run it rests on is repeated, and the weaker of the two counts', () => {
  const it = graded('logs in', { signIn: ASSERT });
  const again = confirmPlan(it.plan, it.rows, it.all);
  assert.equal(again.plan.tests[it.key].faults[0].op, 'fail-sign-in');
  const merged = mergeConfirm(it.rows, [faultRow(it.key, again.plan.tests[it.key].faults[0], GREEN)]);
  const r = grade(it.plan, { rootDir: '', rows: merged.rows }).results[0];
  assert.equal(r.grade, 'decorative');
  assert.match(r.notes.join(), /came out differently/);
});

test('in the browser: fails the sign-in made in the body, and lets everything else through', async () => {
  let handler;
  const context = { on() {}, off() {}, pages: () => [], route: async (_, h) => { handler = h; }, unrouteAll: async () => {} };
  const attached = [], info = { attach: async (_, a) => attached.push(JSON.parse(a.body)) };
  const f = faulter(info, { op: 'fail-sign-in', endpoint: LOGIN });
  await f.apply(context);
  const call = async (method, path) => {
    let did;
    await handler({ request: () => ({ method: () => method, url: () => API + path, postData: () => null, resourceType: () => 'fetch' }),
      fallback: async () => { did = 'through'; }, fulfill: async r => { did = r.status; }, fetch: async () => { did = 'fetched'; } });
    return did;
  };
  assert.equal(await call('POST', '/api/login'), 'through', 'before the body: a beforeEach that signs in');
  markBodyStarted(info);
  assert.equal(await call('GET', '/api/session'), 'through', 'a read of the session');
  assert.equal(await call('POST', '/api/tasks'), 'through');
  assert.equal(await call('GET', '/api/tasks'), 'through');
  assert.equal(await call('POST', '/api/logout'), 'through');
  assert.equal(await call('POST', '/api/login'), 500);
  await f.finish();
  assert.equal(attached[0].applied, 1);
});
