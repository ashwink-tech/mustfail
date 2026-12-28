'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { setCorrections, callKind, unusedCalls } = require('../../lib/corrections');
const { isWrite, isSignIn, isPersistingWrite, isIdName, namesRecord, shapeOf, partsOf, endpointKey } = require('../../lib/shared');
const { remoteWrites } = require('../../lib/target');
const { _internal: { changeData } } = require('../../lib/api-calls');

const APP = 'https://app.test';
const using = (data, fn) => { setCorrections(data); try { return fn(); } finally { setCorrections({}); } };

test('a call is what the user says it is, before any guess', () => {
  const kinds = u => [isWrite(...u), isSignIn(...u), isPersistingWrite(endpointKey(...u))];
  const search = ['POST', `${APP}/api/tasks/search`], ship = ['POST', `${APP}/api/orders/12/ship`], session = ['POST', `${APP}/api/sessions`], enter = ['POST', `${APP}/api/enter`], purge = ['GET', `${APP}/api/purge`];
  assert.deepEqual([search, ship, session, enter, purge].map(kinds), [[true, false, false], [true, false, false], [true, true, false], [true, false, false], [false, false, false]], 'the guesses');
  using({ calls: { 'POST /api/tasks/search': 'read', 'POST /api/orders/*/ship': 'save', 'post /api/sessions/': 'save', 'POST /api/enter': 'login', 'GET /api/purge': 'save' } }, () => {
    assert.deepEqual([search, ship, session, enter, purge].map(kinds), [[false, false, false], [true, false, true], [true, false, true], [true, true, false], [true, false, true]]);
    assert.equal(isWrite('DELETE', `${APP}/api/orders/12/ship`), true, 'another method is another call');
  });
  assert.equal(kinds(ship)[2], false, 'nothing is left over');
});
test('GraphQL calls go by the name of the operation', () => {
  const op = name => ['POST', `${APP}/graphql`, JSON.stringify({ query: `mutation ${name} { x }` })];
  using({ calls: { 'GraphQL PriceQuote': 'read', 'GraphQL Enter': 'login' } }, () => {
    assert.deepEqual([isWrite(...op('PriceQuote')), isSignIn(...op('Enter')), isWrite(...op('Buy')), isSignIn(...op('Buy'))], [false, true, true, false]);
  });
});
test('paths: a star, a name copied from a report, and any depth', () => {
  const kind = (pattern, path) => using({ calls: { [`GET ${pattern}`]: 'save' } }, () => callKind('GET', path) === 'save');
  const yes = [['/a/*', '/a/1'], ['/a/:id', '/a/x-1'], ['/a/:id/b', '/a/:id/b'], ['/a/user-:n', '/a/user-179'], ['/a/**', '/a/1/2/3'], ['/a/**', '/a'], ['/a/**/z', '/a/1/2/z'], ['/a', '/a/'], ['/a.b', '/a.b'], ['/', '/']];
  const no = [['/a/*', '/a/1/2'], ['/a/*', '/ab'], ['/a', '/a/1'], ['/a/**', '/ab'], ['/a.b', '/axb'], ['/a/:id', '/b/1']];
  for (const [p, path] of yes) assert.ok(kind(p, path), `${p} is ${path}`);
  for (const [p, path] of no) assert.ok(!kind(p, path), `${p} is not ${path}`);
  assert.equal(using({ calls: { 'POST /a/quote': 'read', 'POST /a/**': 'save' } }, () => callKind('POST', '/a/quote')), 'read', 'the first that matches');
});
test('a field is an id, or a value, when the user says so', () => {
  using({ fields: { position: 'id', gridid: 'value', token: 'value', slug: 'value' } }, () => {
    assert.deepEqual([namesRecord('position'), isIdName('gridid')], [true, false]);
    assert.deepEqual(changeData({ position: 21, price: 40 }).json, { position: 21, price: 47 }, 'left right');
    assert.deepEqual(changeData({ position: 21 }, { ids: true }).json, { position: 1_000_000_028 }, 'or one nobody has');
    const { json } = changeData({ gridid: 5, token: 'abc', slug: 'first' });
    assert.deepEqual([json.gridid, json.token === 'abc', json.slug === 'first'], [12, false, false]);
    assert.deepEqual(shapeOf({ position: 21, gridid: 5, token: 'abc' }).leaves.map(l => l.path[0]), ['position', 'gridid', 'token'], 'a browser test can still be shown a wrong position');
  });
  assert.deepEqual([namesRecord('position'), isIdName('gridid')], [false, true]);
});
test('what saves to a shared address follows the correction, both ways', () => {
  const rows = [{ traffic: { endpoints: [{ key: `PUT ${APP}/api/preview`, url: `${APP}/api/preview`, write: true, real: 1, status: 200 }, { key: `POST ${APP}/api/book`, url: `${APP}/api/book`, write: true, real: 1, status: 200 }] } }];
  assert.deepEqual(remoteWrites(rows), [`PUT /api/preview at ${APP}`]);
  assert.deepEqual(using({ calls: { 'PUT /api/preview': 'read', 'POST /api/book': 'save' } }, () => remoteWrites(rows)), [`POST /api/book at ${APP}`]);
});
test('a mistake in the file is said, and so is a call nobody makes', () => {
  const wrong = [[[], /must hold an object/], [{ call: {} }, /"call" is not a setting/], [{ calls: [] }, /"calls" must hold an object/], [{ calls: { 'POST /a': 'write' } }, /"POST \/a" is "write"\. A call is "save", "read" or "login"/],
    [{ calls: { '/a': 'read' } }, /is no call/], [{ calls: { 'POST https://a.test/b': 'read' } }, /without the server's address/], [{ fields: { a: true } }, /A field is "id" or "value"/]];
  for (const [data, message] of wrong) assert.throws(() => setCorrections(data), message);
  const calls = ['POST http://a.test/a/:id', 'POST http://a.test/graphql#Buy'].map(partsOf);
  assert.deepEqual(using({ calls: { 'POST /a/*': 'save', 'POST /b': 'save', 'GraphQL Buy': 'save', 'GraphQL Sell': 'save' } }, () => unusedCalls(calls)), ['POST /b', 'GraphQL Sell']);
});
