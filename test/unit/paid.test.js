'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPlan } = require('../../lib/paid');

const ask = (answer, opts = {}) => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); if (answer instanceof Error) throw answer; return answer; };
  return checkPlan({ key: 'k', env: {}, fetchImpl, ...opts }).then(r => ({ ...r, calls }));
};

test('the plan check sends the key and nothing else, to the server set or to app.mustfail.com', async () => {
  const r = await ask(Response.json({ plan: 'team', paidFeatures: true }));
  assert.deepEqual([r.ok, r.reason, r.message], [true, 'included', null]);
  assert.equal(r.calls[0].url, 'https://app.mustfail.com/api/v1/plan');
  assert.deepEqual(r.calls[0].init.headers, { authorization: 'Bearer k' });
  assert.equal(r.calls[0].init.body, undefined);
  const own = await ask(Response.json({ paidFeatures: true }), { key: undefined, env: { MUSTFAIL_UPLOAD_KEY: 'e', MUSTFAIL_SERVER: 'http://x.test/' } });
  assert.equal(own.calls[0].url, 'http://x.test/api/v1/plan');
  assert.equal(own.calls[0].init.headers.authorization, 'Bearer e');
});

test('no key: off, with no call made', async () => {
  const r = await ask(new Error('must not be called'), { key: undefined });
  assert.deepEqual([r.ok, r.reason, r.calls.length], [false, 'no-key', 0]);
  assert.match(r.message, /MUSTFAIL_UPLOAD_KEY/);
});

test('a refused key and an ended trial: off, with the reason on one line', async () => {
  assert.equal((await ask(Response.json({ error: 'x' }, { status: 401 }))).reason, 'bad-key');
  const r = await ask(Response.json({ plan: 'free', paidFeatures: false, message: 'The trial ended.\n::error::x' }));
  assert.deepEqual([r.ok, r.reason, r.message], [false, 'not-included', 'The trial ended. ::error::x']);
});

test('a server that gives no usable answer leaves the features on', async () => {
  for (const a of [new Error('down'), new Response('', { status: 404 }), new Response('', { status: 429 }), new Response('<html>'), Response.json({}), Response.json(null)]) {
    const r = await ask(a);
    assert.deepEqual([r.ok, r.reason], [true, 'unreachable']);
    assert.match(r.message, /stay on for this run/);
  }
  const hang = (url, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
  const keepAlive = setTimeout(() => {}, 1000);
  assert.match((await checkPlan({ key: 'k', env: {}, fetchImpl: hang, timeoutMs: 20 })).message, /no answer in/);
  clearTimeout(keepAlive);
});
