'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { start, watchRequests, sentExpect, readAsText, keptFrom, _internal: { wrong, wrongText } } = require('../../lib/sent');
const { faulter, recorder } = require('../../lib/fixture')._internal;
const { buildPlan } = require('../../lib/plan');
const { grade } = require('../../lib/grade');
const { endpoint, row, twice, faultRow } = require('./helpers');

const SAVE = 'POST http://app.test/api/tasks';
// Playwright's Request: postDataJSON() reads postData() and parses it each time.
const requestClass = () => class Request {
  constructor(body, type = 'application/json') { this.body = typeof body === 'string' ? body : JSON.stringify(body); this.type = type; }
  method() { return 'POST'; }
  url() { return 'http://app.test/api/tasks'; }
  headers() { return { 'content-type': this.type }; }
  async allHeaders() { return { 'x-user': 'ann lee' }; }
  async headerValue(name) { return (await this.allHeaders())[name] ?? null; }
  postData() { return this.body; }
  postDataJSON() { const t = this.postData(); return this.type.includes('form') ? Object.fromEntries(new URLSearchParams(t)) : JSON.parse(t); }
};
// Playwright's expect, on top of Node's asserts. `given` is what each matcher was handed.
function fakeExpect() {
  const given = [];
  const expect = actual => {
    const m = {
      toBe: x => assert.ok(Object.is(actual, x)), toEqual: x => assert.deepEqual(actual, x), toContain: x => assert.ok(actual.includes(x)),
      toHaveProperty: k => assert.ok(k in actual), toHaveLength: n => assert.equal(actual.length, n), toBeTruthy: () => assert.ok(actual),
      toPass: async () => { await actual(); }, toBeSavedOnServer: () => {},
    };
    const noted = Object.fromEntries(Object.entries(m).map(([k, f]) => [k, (...a) => { given.push(actual); return f(...a); }]));
    return { ...noted, not: { toHaveProperty: k => assert.ok(!(k in actual)) } };
  };
  expect.poll = fn => ({ toEqual: async x => assert.deepEqual(await fn(), x), toBe: async x => assert.equal(await fn(), x) });
  expect.soft = expect;
  return { expect: sentExpect(expect), given };
}
/** Runs a test body as the baseline does, then in the run with wrong sent values. */
async function both(body, sentBody = { title: 'Buy milk', done: true, qty: 3, tags: ['a', 'b'] }, type) {
  const Request = requestClass();
  const once = async change => {
    const watch = start({ change });
    const req = new Request(sentBody, type);
    watchRequests(req);
    const { expect, given } = fakeExpect();
    let failed = false;
    try { await body(expect, req); } catch (e) { if (e.name !== 'AssertionError') throw e; failed = true; } finally { watch.stop(); }
    return { failed, given, applied: watch.applied(), sent: watch.seen().sent };
  };
  const baseline = await once(false);
  assert.equal(baseline.failed, false, 'passes with no fault');
  return { sent: baseline.sent, fault: await once(true) };
}
const caught = async (...args) => { const r = await both(...args); assert.deepEqual(r.sent?.checked, [SAVE]); assert.ok(r.fault.applied); return r.fault.failed; };

test('a check of the values that were sent fails when they are wrong', async () => {
  assert.equal(await caught((expect, r) => expect(r.postDataJSON()).toEqual({ title: 'Buy milk', done: true, qty: 3, tags: ['a', 'b'] })), true);
  assert.equal(await caught((expect, r) => expect(r.postDataJSON().title).toBe('Buy milk')), true);
  assert.equal(await caught((expect, r) => expect(r.postDataJSON().qty).toBe(3)), true, 'a number');
  assert.equal(await caught((expect, r) => expect(r.postDataJSON().done).toBe(true)), true, 'true or false');
  assert.equal(await caught((expect, r) => { const { title } = r.postDataJSON(); expect(title).toBe('Buy milk'); }), true);
  assert.equal(await caught((expect, r) => expect(r.postDataJSON().tags).toHaveLength(2)), true, 'the length of a list');
  assert.equal(await caught((expect, r) => expect(r.postData()).toContain('Buy milk')), true, 'the body as text');
  assert.equal(await caught((expect, r) => expect(JSON.parse(r.postData())).toEqual({ title: 'Buy milk', done: true, qty: 3, tags: ['a', 'b'] })), true, 'parsed by the test');
  assert.equal(await caught((expect, r) => expect(r.postDataJSON()).toEqual({ q: 'milk' }), 'q=milk', 'application/x-www-form-urlencoded'), true);
  assert.equal(await caught((expect, r) => expect(r.postData()).toContain('q=milk'), 'q=milk&page=1', 'application/x-www-form-urlencoded'), true);
});

test('a check that something was sent stays green', async () => {
  assert.equal(await caught((expect, r) => expect(r.postDataJSON()).toHaveProperty('title')), false);
  assert.equal(await caught((expect, r) => expect(r.postDataJSON().title).toBeTruthy()), false);
  assert.equal(await caught((expect, r) => expect(r.postData()).toContain('title')), false, 'the name of the field is still there');
});

test('values collected while the page runs, and expect.poll', async () => {
  assert.equal(await caught((expect, r) => { const all = [r.postDataJSON()]; expect(all).toEqual([{ title: 'x1' }]); }, { title: 'x1' }), true);
  assert.equal(await caught((expect, r) => expect.poll(() => r.postDataJSON()).toEqual({ title: 'x1' }), { title: 'x1' }), true);
  assert.equal(await caught((expect, r) => expect.poll(async () => r.postDataJSON()).toEqual({ title: 'x1' }), { title: 'x1' }), true);
  assert.equal(await caught((expect, r) => expect.poll(() => r.postDataJSON().title).toBe('x1'), { title: 'x1' }), true);
  const counted = await both((expect, r) => { const all = [r.postDataJSON()]; expect(all).toHaveLength(1); });
  assert.equal(counted.sent, undefined, 'how many requests were sent is not a check of their values');
});

test('a GraphQL request keeps its operation: only its variables are made wrong', async () => {
  const gql = { operationName: 'CreateTask', query: 'mutation CreateTask($t: String) { create(t: $t) { id } }', variables: { t: 'Milk' } };
  const r = await both((expect, q) => { expect(q.postDataJSON()).toHaveProperty('variables'); expect(q.postDataJSON().operationName).toBe('CreateTask'); }, gql);
  assert.equal(r.fault.failed, false);
  assert.equal(r.sent.unclear, true);
  const v = await both((expect, q) => expect(JSON.parse(q.postData()).variables).toEqual({ t: 'Milk' }), gql);
  assert.equal(v.fault.failed, true);
});

test('a text off the page is not taken for a sent value, though the test read an equal one', async () => {
  const r = await both(async (expect, q) => {
    assert.equal(q.postDataJSON().title, 'Buy milk'); // page.waitForRequest(r => r.postDataJSON().title === 'Buy milk')
    const cell = await Promise.resolve('Buy milk');
    expect(cell).toBe('Buy milk');
  });
  assert.equal(r.sent, undefined);
  assert.equal(r.fault.failed, false);
  assert.equal(r.fault.applied, 0);
});

test('a request picked out by what it holds may be the check, so staying green says nothing', async () => {
  const unclear = async body => (await both(body)).sent.unclear;
  // page.waitForRequest(r => ...) calls its function on its own, not in the test's own line.
  const picks = async fn => { await Promise.resolve(); fn(); await Promise.resolve(); };
  assert.equal(await unclear(async (expect, q) => { await picks(() => q.postDataJSON().title === 'Buy milk'); expect(q.postDataJSON()).toBeTruthy(); }), true);
  assert.equal(await unclear(async (expect, q) => { await picks(() => q.postData().includes('Buy milk')); expect(q.postData()).toBeTruthy(); }), true);
  assert.equal(await unclear((expect, q) => { const hit = [q].find(r => r.postDataJSON().title === 'Buy milk'); expect(hit).toBeTruthy(); expect(q.postDataJSON()).toBeTruthy(); }), true);
  // Not one the test only kept.
  assert.equal(await unclear(async (expect, q) => { const all = []; await picks(() => all.push(q.postData())); expect(all[0]).toBeTruthy(); }), undefined);
  assert.equal(await unclear(async (expect, q) => { const all = []; await picks(() => all.push(q.postDataJSON())); expect(all[0]).toBeTruthy(); }), undefined);
});

test('a field the test kept is known as sent when it is checked later', async () => {
  const later = () => new Promise(r => setImmediate(r));
  const from = async (take, value) => {
    const Request = requestClass(), watch = start(), req = new Request({ title: 'Tea', note: 'Buy milk', qty: 3, done: true });
    watchRequests(req);
    // How Playwright calls the function given to waitForRequest, and a page.on() handler.
    const playwright = vm.runInThisContext('({ listener(f, r) { return f(r); }, _callHandler(f, r) { return f(r); } })', { filename: '/app/node_modules/playwright-core/lib/client/waiter.js' });
    const page = { waitForRequest: async f => { await later(); playwright.listener(f, req); return req; }, on: f => playwright._callHandler(f, req) };
    try { await take(req, page); await later(); return keptFrom(value); } finally { watch.stop(); }
  };
  assert.equal(await from(r => { const { title } = r.postDataJSON(); return title; }, 'Tea'), SAVE, 'a short one too');
  assert.equal(await from(r => r.postDataJSON().note, 'Buy milk'), SAVE);
  assert.equal(await from(r => r.postDataJSON().note, 'Tea'), null, 'the test never read the title');
  assert.equal(await from(r => r.postDataJSON().qty, 3), null, 'a number is too often equal to another one');
  assert.equal(await from(() => {}, 'Tea'), null);
  // Only used to pick out the request: a text off the page that is equal to it says nothing about the request.
  assert.equal(await from((r, page) => page.waitForRequest(q => q.postDataJSON().title === 'Tea'), 'Tea'), null);
  assert.equal(await from((r, page) => page.on(q => q.postDataJSON().title), 'Tea'), SAVE, 'a page.on() handler keeps it');
  assert.equal(await from(async (r, page) => (await page.waitForRequest(q => q.postDataJSON().title === 'Tea')).postDataJSON().title, 'Tea'), SAVE, 'picked out by it, then kept');
  assert.equal(keptFrom('Tea'), null, 'no test is running');
});

test('a check of the request\'s address or headers counts as one, before the body is read as after it', async () => {
  const unclear = async body => (await both(body)).sent.unclear;
  const any = (expect, q) => expect(q.postDataJSON()).toBeTruthy();
  assert.equal(await unclear((expect, q) => { expect(new URL(q.url()).pathname).toBe('/api/tasks'); any(expect, q); }), true);
  assert.equal(await unclear((expect, q) => { any(expect, q); expect(new URL(q.url()).pathname).toBe('/api/tasks'); }), true);
  assert.equal(await unclear((expect, q) => { expect(q.url().endsWith('/api/tasks')).toBe(true); any(expect, q); }), true, 'worked out in the same line');
  assert.equal(await unclear((expect, q) => { expect(q.method()).toBe('POST'); any(expect, q); }), true);
  assert.equal(await unclear((expect, q) => { expect(q.headers()['content-type']).toBe('application/json'); any(expect, q); }), true);
  assert.equal(await unclear((expect, q) => { expect(q.headers()).toHaveProperty('content-type'); any(expect, q); }), true);
  assert.equal(await unclear(async (expect, q) => { const url = new URL(q.url()); await null; await null; expect(url.pathname).toBe('/api/tasks'); any(expect, q); }), true, 'kept, and checked later');
  assert.equal(await unclear(async (expect, q) => { expect(await q.headerValue('x-user')).toBe('ann lee'); any(expect, q); }), true, 'headers that are awaited');
  assert.equal(await unclear(async (expect, q) => { expect(await q.allHeaders()).toEqual({ 'x-user': 'ann lee' }); any(expect, q); }), true);
  assert.equal(await unclear(async (expect, q) => { await expect.poll(() => q.url()).toBe('http://app.test/api/tasks'); any(expect, q); }), true);
  // Looked at, and not checked: what waitForRequest(r => r.url().includes(...)) does, and Playwright itself.
  assert.equal(await unclear(async (expect, q) => { q.url().includes('/api'); q.method(); await null; await null; expect(7).toBe(7); any(expect, q); }), undefined);
  assert.equal(await unclear((expect, q) => { q.url(); any(expect, q); }), undefined);
});

test('expect() of a function gets that function, and not one of mustfail\'s', () => {
  const watch = start();
  try {
    const { expect } = fakeExpect(), spy = Object.assign(() => { throw new Error('x'); }, { calls: 1 });
    expect(spy).toBe(spy);
    expect(spy).not.toHaveProperty('mock');
    expect(spy).toHaveProperty('calls');
  } finally { watch.stop(); }
});

// The rule that keeps this safe: a wrong value exists only in the hands of the matcher.
test('nothing but Playwright\'s own matcher gets a wrong value', async () => {
  let used, posted;
  const r = await both((expect, q) => {
    const body = q.postDataJSON();
    expect(body).toHaveProperty('title');
    expect(body.title).toBeTruthy();
    used = JSON.parse(JSON.stringify(body)); posted = q.postData();
    expect(q.postDataJSON()).toBeSavedOnServer(); // a custom matcher could send it on
  });
  assert.ok(r.fault.applied);
  assert.deepEqual(used, { title: 'Buy milk', done: true, qty: 3, tags: ['a', 'b'] });
  assert.equal(posted, JSON.stringify(used));
  assert.deepEqual(r.fault.given.at(-1), used);
  assert.match(r.fault.given.find(g => typeof g === 'string'), /^mustfail-/);
  assert.equal(r.sent.unclear, true);
});

test('no wrong value inside toPass(), which would repeat the clicks in it', async () => {
  const r = await both((expect, q) => expect(async () => expect(q.postDataJSON().title).toBe('Buy milk')).toPass());
  assert.equal(r.sent, undefined);
  assert.equal(r.fault.failed, false);
});

test('the run routes no traffic, so every request goes out as the page made it', async () => {
  const calls = [];
  const context = { on: n => calls.push(n), off() {}, route: async () => calls.push('route'), unrouteAll: async () => {}, pages: () => [] };
  const attached = [];
  const info = { attach: async (name, a) => attached.push(JSON.parse(a.body)) };
  const f = faulter(info, { op: 'change-sent', endpoint: SAVE });
  await f.apply(context); await f.finish();
  assert.ok(!calls.includes('route') && calls.includes('request'), calls.join());
  assert.equal(attached[0].applied, 0);
});

test('mustfail reading a body to record it is not the test reading it', async () => {
  const Request = requestClass(), req = Object.assign(new Request({ title: 'Buy milk' }), { resourceType: () => 'fetch' });
  const on = {};
  const info = { attach: async () => {} };
  const rec = recorder(info);
  try {
    require('../../lib/fixture').markBodyStarted(info);
    rec.watch({ on: (n, f) => { (on[n] = on[n] || []).push(f); }, off() {}, pages: () => [] });
    for (const f of on.request) f(req);
    assert.equal(readAsText(), false);
    for (const f of on.response) f({ request: () => req, status: () => 200, headers: () => ({ 'content-type': 'application/json' }),
      serverAddr: async () => ({}), fromServiceWorker: () => false, body: async () => Buffer.from('{"tasks":[]}') });
    await new Promise(r => setTimeout(r, 20)); // its body is read a moment after it arrived
    assert.equal(readAsText(), false, 'nor when the answer is in');
    req.postData();
    assert.equal(readAsText(), true);
  } finally { await rec.finish(); }
});

test('what the test reads behaves like the object it stands for', () => {
  const watch = start();
  try {
    const Request = requestClass(), req = new Request({ a: { b: [1, 2] }, c: 'x' });
    watchRequests(req);
    const body = req.postDataJSON();
    assert.deepEqual(structuredClone(body), { a: { b: [1, 2] }, c: 'x' });
    assert.deepEqual({ ...body }, { a: { b: [1, 2] }, c: 'x' });
    assert.ok(Array.isArray(body.a.b));
    body.c = 'y'; body.a.b.push(3); delete body.a.none;
    assert.deepEqual(JSON.parse(JSON.stringify(body)), { a: { b: [1, 2, 3] }, c: 'y' });
  } finally { watch.stop(); }
});

test('wrong values keep their type; nothing to change is said to be so', () => {
  const w = wrong({ s: 'a', n: 1, b: false, z: null, l: [1] });
  assert.equal(typeof w.value.s, 'string');
  assert.deepEqual({ ...w.value, s: 0 }, { s: 0, n: 8, b: true, z: null, l: [8, 8] });
  assert.equal(wrong({ z: null, e: [], o: {} }).changed, 0);
  assert.equal(wrongText('--x\r\nfile', { type: 'multipart/form-data; boundary=x' }).changed, 0);
});

// Planning and grading.
const write = endpoint('POST', '/api/tasks', { body: undefined, write: true });
function graded({ sent = { checked: [SAVE] }, rows = [], alone } = {}) {
  const r = row({ endpoints: [write], expects: [{ matcher: 'toEqual', ms: 1 }] });
  r.traffic.sent = sent;
  const plan = buildPlan(twice(r).reduce((b, x) => (b.rows.push(x), b), { rows: [] }));
  const faults = plan.tests[r.key].faults;
  const all = [faultRow(r.key, { op: 'blackout' }, { status: 'passed' }), ...rows.map(([op, o]) => faultRow(r.key, faults.find(f => f.op === op), o)),
    ...(alone ? [faultRow(r.key, { op: 'alone' }, alone)] : [])];
  return { faults, ...grade(plan, { rows: all }).results[0] };
}
const FAILED = { error: 'Error: expect(received).toEqual(expected)', errorKind: 'assertion' };

test('one run is planned for a test that checks what was sent, and none for another', () => {
  assert.equal(graded().faults.filter(f => f.op === 'change-sent').length, 1);
  const r = row({ endpoints: [write] });
  assert.ok(!buildPlan({ rows: twice(r) }).tests[r.key].faults.some(f => f.op === 'change-sent'));
});

test('grades: strong when it failed, weak when it stayed green, request check when that is not clear', () => {
  const strong = graded({ rows: [['change-sent', FAILED]] });
  assert.equal(strong.grade, 'strong');
  assert.equal(strong.reason, 'Failed when the values the page sent in POST /api/tasks were wrong.');
  assert.ok(strong.notes.some(n => /^Graded decorative on the server's answers alone/.test(n)));
  assert.equal(strong.checksRequest, undefined);
  assert.equal(strong.decidedBy, 1, 'repeated once, as every deciding run is');
  const weak = graded({ rows: [['change-sent', { status: 'passed' }]] });
  assert.equal(weak.grade, 'weak');
  assert.match(weak.reason, /stayed green when the values the page sent in POST \/api\/tasks were wrong/);
  const unclear = graded({ sent: { checked: [SAVE], unclear: true }, rows: [['change-sent', { status: 'passed' }]] });
  assert.equal(unclear.grade, 'request check');
  assert.match(unclear.reason, /other checks that may be about them/);
  assert.equal(graded().grade, 'request check', 'the run did not happen');
  assert.equal(graded({ rows: [['change-sent', { status: 'passed', applied: 0 }]] }).grade, 'request check');
});

test('an error the page threw is not put down to a run that changed nothing the page got', () => {
  const r = graded({ rows: [['change-sent', { status: 'passed', pageErrors: ['boom'] }]] });
  assert.equal(r.pageError, undefined);
  assert.ok(!r.notes.some(n => /uncaught/.test(n)));
});

test('a run that failed for another reason proves nothing', () => {
  assert.equal(graded({ rows: [['change-sent', { error: 'Error: locator.click: Timeout 1000ms exceeded', errorKind: 'action' }]] }).grade, 'request check');
  assert.notEqual(graded({ rows: [['change-sent', FAILED]], alone: FAILED }).grade, 'strong');
});
