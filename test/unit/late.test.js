'use strict';
// What reaches the page after a test ended is used for fix suggestions, and for nothing else.
process.env.MUSTFAIL_MODE = 'baseline'; // read when lib/fixture.js loads
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { recordShown, recordLate, markBodyDone, _internal: { recorder, contexts } } = require('../../lib/fixture');
const { buildPlan } = require('../../lib/plan');
const { row, endpoint, twice } = require('./helpers');

// A page whose calls are answered by hand. `texts` is what a scan of it finds.
function fakePage({ timeout = 30000 } = {}) {
  let saved;
  const testInfo = { timeout, attach: async (name, { body }) => { saved = JSON.parse(body); } };
  const view = { texts: ['Loading'], scans: 0 };
  const page = { isClosed: () => false, evaluate: async () => { view.scans++; return view.texts.map(t => ({ t })); } };
  const context = Object.assign(new EventEmitter(), { pages: () => [page] });
  contexts.set(testInfo, [context]);
  const rec = recorder(testInfo);
  rec.watch(context);
  const send = (path, method = 'GET') => {
    const req = { resourceType: () => 'fetch', method: () => method, url: () => 'http://app.test' + path, postData: () => null };
    context.emit('request', req);
    return req;
  };
  const answer = req => {
    context.emit('response', { request: () => req, status: () => 200, headers: () => ({ 'content-type': 'application/json' }),
      serverAddr: async () => ({}), fromServiceWorker: () => false, body: async () => Buffer.from('{"title":"Write report"}') });
    context.emit('requestfinished', req);
  };
  // As lib/shim.js does when a test's body has passed.
  const end = async () => { await recordShown(testInfo); markBodyDone(testInfo); await recordLate(testInfo); };
  return { view, send, answer, end, finish: async () => { await rec.finish(); return saved; } };
}
const keys = list => (list || []).map(e => e.key);

test('an answer that comes after the test is waited for, with the call it leads to, and kept apart', async () => {
  const p = fakePage();
  const first = p.send('/api/slow');
  setTimeout(() => {
    p.answer(first);
    const next = p.send('/api/next');
    p.answer(p.send('/api/save', 'POST'));
    setTimeout(() => { p.answer(next); p.view.texts = ['Write report']; }, 40);
  }, 40);
  await p.end();
  const saved = await p.finish();
  assert.deepEqual(saved.endpoints, [], 'the test saw no answer');
  assert.deepEqual(saved.unanswered, ['GET http://app.test/api/slow']);
  assert.deepEqual(keys(saved.late), ['GET http://app.test/api/slow', 'GET http://app.test/api/next'], 'reads only');
  assert.equal(saved.late[0].shape.leaves[0].value, 'Write report');
  assert.deepEqual(saved.shown.map(s => s.t), ['Write report'], 'the page as it ends up');
});

test('an answer the page has not drawn yet is waited for too', async () => {
  const p = fakePage();
  p.answer(p.send('/api/quick'));
  setTimeout(() => { p.view.texts = ['Write report']; }, 40);
  await p.end();
  const saved = await p.finish();
  assert.deepEqual(keys(saved.endpoints), ['GET http://app.test/api/quick']);
  assert.equal(saved.late, undefined);
  assert.deepEqual(saved.shown.map(s => s.t), ['Write report']);
});

test('a page with nothing left to load is read once', async () => {
  const p = fakePage();
  await p.end();
  assert.equal(p.view.scans, 1);
  assert.deepEqual((await p.finish()).shown.map(s => s.t), ['Loading']);
});

test('a call that never ends is waited for once, and never past the test\'s own time limit', async () => {
  const took = async p => { p.send('/api/poll'); const t = Date.now(); await p.end(); await p.finish(); return Date.now() - t; };
  const first = await took(fakePage({ timeout: 1200 }));
  assert.ok(first >= 200 && first < 900, `waited ${first} ms of a 1200 ms limit`);
  const again = await took(fakePage());
  assert.ok(again < 200, `waited ${again} ms for a call known never to end`);
});

test('late answers give a test its fix suggestions and change no plan', () => {
  const list = endpoint('GET', '/api/tasks', { body: { tasks: [{ title: 'Write report' }, { title: 'Review PR' }] } });
  const user = endpoint('GET', '/api/user', { body: { name: 'Asha Rao' } });
  const build = (r, late) => {
    const t = { ...r.traffic, shown: [{ t: 'Write report', loc: "getByTestId('first')", self: true }], ...(late ? { late: [list] } : {}) };
    const { info, tests } = buildPlan({ rows: twice({ ...r, traffic: t }) });
    const { fixes, ...rest } = info[r.key];
    return { fixes: JSON.stringify(fixes || {}), graded: { rest, tests } };
  };
  const unanswered = row({ title: 'ended before any answer' });
  unanswered.traffic.unanswered = [list.key];
  const some = row({ title: 'ended before the last answer', endpoints: [user], asserted: [{ t: 'Asha Rao', m: 'toHaveText' }] });
  for (const r of [unanswered, some]) {
    const without = build(r, false), with_ = build(r, true);
    assert.doesNotMatch(without.fixes, /Write report/);
    assert.match(with_.fixes, /Write report/);
    assert.deepEqual(with_.graded, without.graded);
  }
});
