'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { addFields, fieldsToJson, hasFixedFields } = require('../../lib/shared');
const { checkMocks, mockLines } = require('../../lib/mocks');
const { recorder } = require('../../lib/fixture')._internal;
const { endpoint, row } = require('./helpers');

const fieldsOf = bodies => fieldsToJson(bodies.reduce((f, b) => addFields(f, b), null));
const PATH = '/api/items';
const call = (by, bodies, path = PATH) => ({ ...endpoint('GET', path), fields: { [by]: fieldsOf(bodies) } });
const check = (mock, ...real) => checkMocks([
  row({ title: 'mocks', endpoints: [call('mocked', [mock])] }), row({ title: 'real', endpoints: real.length ? [call('real', real)] : [] })]);
const found = (mock, ...real) => (check(mock, ...real).stale[0]?.fields || []).map(f => `${f.problem} ${f.path}`);

test('a field only the mock has is listed, with what the API sent there instead', () => {
  const r = check({ user: { full_name: 'Ann', id: 1 } }, { user: { fullName: 'Ann', id: 1, note: null } });
  assert.deepEqual(r.stale[0].fields, [{ path: 'user.full_name', problem: 'missing', apiOnly: ['fullName', 'note'] }]);
  assert.equal(r.stale[0].endpoint, 'GET /api/items');
  assert.deepEqual([r.stale[0].mockedIn, r.stale[0].realIn].map(l => l.map(t => t.title)), [['mocks'], ['real']]);
});

test('a field of another type is listed; null on either side is not', () => {
  assert.deepEqual(check([{ price: '4.50' }], [{ price: 4.5 }]).stale[0].fields, [{ path: '[].price', problem: 'type', mock: ['string'], api: ['number'] }]);
  assert.deepEqual(found({ items: [] }, [1]), ['type '], 'the whole response');
  assert.deepEqual(found({ note: null }, { note: 'x' }), []);
  assert.deepEqual(found({ note: 'x' }, { note: null }), []);
  assert.deepEqual(found({ user: { a: 1 } }, { user: null }), [], 'nothing is known of a user the API did not send');
  assert.deepEqual(found({ n: 1 }, { n: 1.5 }), []);
});

test('what shapes leave out still counts as sent: ids, dates, nulls, long and empty texts, rows far down', () => {
  const body = { id: 7, createdAt: '2026-01-01', gone: null, long: 'x'.repeat(5000), empty: '', none: {}, rows: [...Array(50)].map((_, i) => (i === 49 ? { rare: 1 } : { a: 1 })) };
  assert.deepEqual(found({ ...body, rows: [{ rare: 1 }] }, body), []);
});

test('a mock with fewer fields matches, and so does a field that any real response had', () => {
  assert.deepEqual(check({ a: 1 }, { a: 1, b: 2 }), { stale: [], matching: 1, uncompared: [] });
  assert.deepEqual(found({ a: 1, discount: 5 }, { a: 1 }, { a: 1, discount: 3 }), []);
});

test('an empty list in the API says nothing about its rows', () => {
  assert.deepEqual(found({ items: [{ anything: 1 }] }, { items: [] }), []);
  assert.deepEqual(found({ items: [] }, { items: [{ a: 1 }] }), []);
});

test('keys that are data are not fields', () => {
  assert.deepEqual(found({ rates: { USD: 1 } }, { rates: { EUR: 1 } }), []);
  assert.deepEqual(found({ byDay: { '2026-01-01': 1 } }, { byDay: { '2026-02-02': 1 } }), []);
  assert.deepEqual(found({ users: { 12: { nme: 'a' } } }, { users: { 99: { name: 'b' } } }), ['missing users.*.nme']);
});

test('a kind of row the API did not send is not checked for extra fields', () => {
  assert.deepEqual(found([{ type: 'video', length: 3 }], [{ type: 'image', width: 3 }]), []);
  assert.deepEqual(found([{ type: 'image', wdth: 3 }], [{ type: 'image', width: 3 }]), ['missing [].wdth']);
});

test('a response too large to read whole is not used to call a field missing', () => {
  const big = Object.fromEntries([...Array(2000)].map((_, i) => [`f${'abcdefghij'[i % 10]}${'x'.repeat(i / 10)}`, 1]));
  assert.equal(fieldsOf([big]).cut, true);
  assert.deepEqual(found({ zzz: 1 }, big), []);
});

test('odd names from a response do no harm', () => {
  const json = JSON.parse('{"__proto__":{"a":1},"constructor":2}');
  assert.deepEqual(found(json, json), []);
  assert.equal({}.a, undefined);
  const lines = mockLines(check({ 'x': 1, ['e\u00e9']: 1 }, { y: 1 })).join('\n');
  assert.ok(!/\u001b/.test(lines));
});

test('mocked by several tests: each is named once, also when it runs in two browsers', () => {
  const m = (title, project) => row({ title, project, endpoints: [call('mocked', [{ nme: 1 }])] });
  const r = checkMocks([m('a', 'chromium'), m('a', 'firefox'), m('b', 'chromium'), row({ title: 'real', endpoints: [call('real', [{ name: 1 }])] })]);
  assert.deepEqual(r.stale[0].mockedIn.map(t => t.title), ['a', 'b']);
  assert.equal(r.stale[0].fields.length, 1);
});

test('no mocks: nothing to say. A mock nothing calls for real is named', () => {
  assert.equal(checkMocks([row({ endpoints: [call('real', [{ a: 1 }])] }), row({ traffic: undefined })]), null);
  assert.deepEqual(mockLines(null), []);
  assert.deepEqual(check({ a: 1 }), { stale: [], matching: 0, uncompared: ['GET /api/items'] });
  assert.match(mockLines(check({ a: 1 })).join('\n'), /^Mocks not checked, because no test in this run calls the real API there: GET \/api\/items\.\n$/);
});

test('calls whose answers need not have the same fields are left out', () => {
  const gql = (body, json = { data: {} }) => hasFixedFields('http://a.test/graphql', JSON.stringify(body), json);
  assert.equal(gql({ operationName: 'Items', query: 'query Items { a }' }), true);
  assert.equal(gql({ query: '{ a }' }), false);
  assert.equal(gql([{ operationName: 'A', query: 'query A { a }' }, { operationName: 'B', query: 'query B { b }' }], []), false);
  assert.equal(gql({ operationName: 'Items', query: 'query Items { a }' }, { errors: [{}] }), false);
  assert.equal(hasFixedFields('http://a.test/graphql?operationName=A', null, {}), false);
  assert.equal(hasFixedFields('http://a.test/rpc', '{"method":"x"}', { jsonrpc: '2.0', result: 1 }), false);
  assert.equal(hasFixedFields('http://a.test/items', null, []), true);
});

test('the recorder tells a mock from a real answer in one test, and leaves out errors and service workers', async () => {
  let saved;
  const rec = recorder({ attach: async (name, { body }) => { saved = JSON.parse(body); } }), page = new EventEmitter();
  rec.watch(page);
  const answer = (body, { addr = null, status = 200, worker = false, method = 'GET' } = {}) => {
    const req = { resourceType: () => 'fetch', method: () => method, url: () => 'http://app.test/api/x', postData: () => null };
    page.emit('response', { request: () => req, status: () => status, headers: () => ({ 'content-type': 'application/json' }),
      serverAddr: async () => addr, fromServiceWorker: () => worker, body: async () => Buffer.from(JSON.stringify(body)) });
  };
  answer({ mock: 1 }); answer({ real: 1 }, { addr: {} }); answer({ worker: 1 }, { worker: true }); answer({ error: 1 }, { status: 500 });
  answer({ saved: 1 }, { addr: {}, method: 'POST' });
  await rec.finish();
  const by = Object.fromEntries(saved.endpoints.map(e => [e.method, e.fields]));
  assert.deepEqual(by.GET, { mocked: { n: 1, types: [['', 'object'], ['mock', 'number']] }, real: { n: 1, types: [['', 'object'], ['real', 'number']] } });
  assert.deepEqual(Object.keys(by.POST), ['real']);
});
