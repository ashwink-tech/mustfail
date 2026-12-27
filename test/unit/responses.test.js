'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { longLists, addFarRows, saveFinder, _internal: { recordIds, asks } } = require('../../lib/responses');
const { shapeOf, mergeShapes } = require('../../lib/shared');
const { markBodyDone, _internal: { recorder, faulter, transform } } = require('../../lib/fixture');
const { buildPlan, _internal: { namedFlip } } = require('../../lib/plan');
const { grade } = require('../../lib/grade');
const { remoteWrites } = require('../../lib/target');
const { endpoint, row, twice, faultRow } = require('./helpers');

const invoices = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, number: `INV-${1000 + i}`, status: i % 2 ? 'Paid' : 'Open', position: i, total: i + 0.5, customer: { company: `Company ${i}` } }));
const far = asserted => addFarRows(shapeOf({ invoices }), longLists({ invoices }), asserted).leaves.filter(l => l.far).map(l => `${l.path.slice(1).join('.')}=${l.value}`);

test('a row far down a list is linked by a text only it has, in the assertion or its locator', () => {
  assert.deepEqual(far([{ t: 'INV-1030', m: 'toBeVisible' }]), ['30.number=INV-1030']);
  assert.deepEqual(far([{ t: 'Company 20', m: 'toHaveText' }]), ['20.customer.company=Company 20']);
  assert.deepEqual(far([{ t: '30.50', m: 'toHaveText', loc: "getByRole('row', { name: 'INV-1030' }).locator('.total')" }]), ['30.number=INV-1030', '30.total=30.5']);
  assert.deepEqual(far([{ t: 'Paid', m: 'toHaveText' }]), [], 'many rows hold it');
  assert.deepEqual(far([{ t: 'INV-1030', m: 'toBe', k: 'request' }]), [], 'a check of a request says nothing about a response');
});

test('of a row far down a list no whole number and no id is linked: a page can delete by one', () => {
  const read = far([{ t: 'INV-1030 Open 30 31 30.5', m: 'toContainText' }]);
  assert.deepEqual(read, ['30.number=INV-1030', '30.status=Open', '30.total=30.5']);
});

test('merging responses: a row moved by one above it is not new, a row that was not there is', () => {
  const before = shapeOf([{ name: 'Order 1001' }]), after = shapeOf([{ name: 'Order 1002' }, { name: 'Order 1001' }]);
  assert.deepEqual(mergeShapes(before, after).leaves.filter(l => l.late).map(l => l.value), ['Order 1002']);
});

test('recordIds: the one record a call answered with, not a list of them', () => {
  assert.deepEqual(recordIds({ data: { createOrder: { order: { id: 7, customerId: 3 } } } }), ['7']);
  assert.deepEqual(recordIds({ orderId: 7, ok: true }), ['7']);
  assert.deepEqual(recordIds({ orderId: 7, customerId: 3 }), [], 'which of the two is unknown');
  assert.deepEqual(recordIds({ orders: [{ id: 7 }] }), []);
  assert.deepEqual(recordIds([{ id: 7 }]), []);
});

test('a call saved a record when a list holds it only after the call', () => {
  const list = 'http://app.test/api/orders ';
  const find = steps => { const f = saveFinder(); steps.forEach(([kind, x, json, body], i) => {
    if (kind === 'read') return f.read(i + 1, x, json);
    const answer = f.write(i + 1, x, JSON.stringify(body || {}));
    if (json) answer(json);
  }); return [...f.found().keys()]; };
  const rows = (...ids) => ({ orders: ids.map(id => ({ id })) });
  const key = 'POST http://app.test/api/orders';
  assert.deepEqual(find([['read', list, rows(1)], ['write', key, { id: 2 }], ['read', list, rows(1, 2)]]), [key]);
  assert.deepEqual(find([['read', list, rows(1, 2)], ['write', key, { id: 2 }], ['read', list, rows(1, 2)]]), [], 'it was there before');
  assert.deepEqual(find([['write', key, { id: 2 }], ['read', list, rows(1, 2)]]), [], 'nothing to compare with');
  assert.deepEqual(find([['read', list, rows(1)], ['write', key, { id: 2 }], ['read', list + '?page=2', rows(2)]]), [], 'another page of the list');
  assert.deepEqual(find([['read', list, rows(1)], ['write', key, { id: 2 }], ['write', 'POST http://app.test/api/price', { id: 2 }], ['read', list, rows(1, 2)]]), [key], 'the first to name it made it');
  const other = { orders: [{ id: 1 }], shops: [{ id: 2 }] };
  assert.deepEqual(find([['read', list, other], ['write', key, { id: 2 }], ['read', list, { ...other, orders: [{ id: 1 }, { id: 2 }] }]]), [key], 'the same number in another list');
  assert.deepEqual(find([['read', list, rows('a')], ['write', 'POST http://app.test/api/orders/search', { id: 'b' }], ['read', list, rows('a', 'b')]]), []);
  // No record in the answer, or an answer the page never read: what was sent tells.
  const chair = { orders: [{ id: 1, item: 'Lamp' }, { id: 2, item: 'Chair' }] }, lamp = { orders: [{ id: 1, item: 'Lamp' }] };
  assert.deepEqual(find([['read', list, lamp], ['write', key, null, { item: 'Chair' }], ['read', list, chair]]), [key]);
  assert.deepEqual(find([['read', list, lamp], ['write', key, { ok: true }, { query: 'mutation { Chair }', variables: { item: 'Chair' } }], ['read', list, chair]]), [key]);
  assert.deepEqual(find([['read', list, chair], ['write', key, null, { item: 'Chair' }], ['read', list, chair]]), [], 'the list held it before');
  assert.deepEqual(find([['read', list, lamp], ['write', 'POST http://app.test/api/names', null, { item: 'Chair' }], ['write', key, null, { item: 'Chair' }], ['read', list, chair]]), [], 'either call can have saved it');
  assert.ok(asks('POST http://check.test/graphql#findOrder') && !asks('POST http://check.test/api/orders'), 'the host does not count');
});

test('baseline: the recorder marks such a call, and the plan, the grade and the remote check count it as a save', async () => {
  let saved;
  const info = { attach: async (name, { body }) => { saved = JSON.parse(body); } };
  const page = new EventEmitter(), rec = recorder(info);
  rec.watch(page);
  const call = (method, json, body = null) => {
    const req = { resourceType: () => 'fetch', method: () => method, url: () => 'https://staging.example.com/orders', postData: () => body };
    page.emit('request', req);
    page.emit('response', { request: () => req, status: () => 200, headers: () => ({ 'content-type': 'application/json' }),
      serverAddr: async () => ({}), fromServiceWorker: () => false, body: async () => Buffer.from(JSON.stringify(json)) });
  };
  call('GET', [{ id: 1, item: 'Lamp' }]); call('POST', { id: 2, item: 'Chair' }, '{"item":"Chair"}'); call('GET', [{ id: 1, item: 'Lamp' }, { id: 2, item: 'Chair' }]);
  await rec.finish();
  const post = saved.endpoints.find(e => e.method === 'POST');
  assert.equal(post.saved, 'id');
  const r = row({ endpoints: saved.endpoints.map(e => ({ ...e, inBody: 1 })), asserted: [{ t: 'Sent', m: 'toHaveText' }] });
  assert.deepEqual(remoteWrites([r]), ['POST /orders at https://staging.example.com']);
  const plan = buildPlan({ rows: twice(r), setupProjects: [] });
  const write = plan.tests[r.key].faults.find(f => f.op === 'fail-write');
  assert.equal(write.persisting, true);
  const [g] = grade(plan, { rows: [faultRow(r.key, { op: 'blackout' }), faultRow(r.key, write, { status: 'passed' })] }).results;
  assert.equal(g.grade, 'weak');
  assert.match(g.reason, /its own write failed/);
  // Seen in one run only, by the id in its answer: a look-up that met a record another test made just then.
  const persists = (...by) => buildPlan({ rows: by.map((saved, repeat) => ({ ...r, repeat, traffic: { ...r.traffic, endpoints: r.traffic.endpoints.map(e => ({ ...e, ...(e.write ? { saved } : {}) })) } })), setupProjects: [] })
    .tests[r.key].faults.find(f => f.op === 'fail-write').persisting === true;
  assert.deepEqual([persists('id', undefined), persists(undefined, 'id'), persists('id', 'id')], [false, false, true]);
  assert.equal(persists('text', undefined), true, 'the second run can find the text of the first in the list already');
  const denied = buildPlan({ rows: ['text', undefined].map((saved, repeat) => ({ ...r, repeat, traffic: { ...r.traffic, endpoints: r.traffic.endpoints.map(e => ({ ...e, ...(e.write ? (saved ? { saved } : { saved, unsaved: true }) : {}) })) } })), setupProjects: [] });
  assert.ok(!denied.tests[r.key].faults.some(f => f.persisting), 'the list of the other run shows that it saved nothing');
});

const settings = endpoint('GET', '/api/settings', { body: { emailNotifications: true, sms: { enabled: false }, notifications: { push: true }, autoDelete: true, plan: 'Team' } });
const state = (t, loc) => ({ t, m: 'toBeChecked', k: 'state', ...(loc ? { loc } : {}) });
const flipOf = (label, more = []) => { const f = namedFlip([settings, ...more], [state(label)]); return f && f.path.join('.'); };

test('a checkbox outside a list is linked to the true/false field it is named after', () => {
  assert.equal(flipOf('Email notifications'), 'emailNotifications');
  assert.equal(flipOf('email-notifications'), 'emailNotifications');
  assert.equal(flipOf('SMS'), 'sms.enabled');
  assert.equal(flipOf('Push notifications'), 'notifications.push');
  assert.equal(flipOf('Compact view'), null);
  assert.equal(namedFlip([settings], [state('?', "locator('#emailNotifications')")]).path[0], 'emailNotifications');
  const roles = endpoint('GET', '/api/role', { body: { rights: [{ label: 'Can edit', granted: true }] } });
  assert.deepEqual(namedFlip([roles], [state('Can edit')]), { op: 'flip-booleans', byName: true, endpoint: roles.key, path: ['rights'] });
});

test('no setting is flipped in a test that saves, nor one a page could delete by', () => {
  assert.equal(flipOf('Email notifications', [endpoint('PUT', '/api/settings', { write: true })]), null);
  assert.equal(flipOf('Email notifications', [endpoint('POST', '/api/settings', { write: true, inBody: 0 })]), null, 'nor when setup saves');
  assert.equal(flipOf('Auto delete'), null);
  const r = row({ endpoints: [settings], expects: [{ matcher: 'toBeChecked', ms: 5, failed: false }], asserted: [state('Email notifications')] });
  const flips = () => buildPlan({ rows: twice(r), setupProjects: [] }).tests[r.key].faults.filter(f => f.op === 'flip-booleans').length;
  assert.equal(flips(), 1);
  r.traffic.cleanupSaves = true;
  assert.equal(flips(), 0, 'nor when afterEach saves or deletes through the page');
});

test('a run with a wrong true/false lets no save through, in the test or after it', async () => {
  const r = row({ endpoints: [settings], expects: [{ matcher: 'toBeChecked', ms: 5, failed: false }], asserted: [state('Email notifications')] });
  const { faults } = buildPlan({ rows: twice(r), setupProjects: [] }).tests[r.key];
  const flipped = faults.filter(f => f.op === 'flip-booleans' || f.op === 'change-value'); // its first field is a true/false too
  assert.equal(flipped.length, 2);
  assert.ok(flipped.every(f => f.readOnly), JSON.stringify(faults));
  let handler;
  const info = { attach: async () => {} }, f = faulter(info, flipped[0]);
  await f.apply({ on() {}, off() {}, route: async (_, h) => { handler = h; }, unrouteAll: async () => {} });
  const send = async (method, url, type = 'fetch') => {
    let how; const req = { method: () => method, url: () => `http://app.test${url}`, resourceType: () => type, postData: () => null };
    await handler({ request: () => req, fallback: async () => { how = 'sent'; }, fulfill: async a => { how = a.status; } });
    return how;
  };
  for (const when of ['in the test', 'after it']) {
    assert.equal(await send('POST', '/api/settings/toggle'), 500, when);
    assert.equal(await send('POST', '/settings', 'document'), 500, `a form, ${when}`);
    assert.equal(await send('POST', '/api/login'), 'sent', when);
    assert.equal(await send('GET', '/api/other'), 'sent', when);
    markBodyDone(info);
  }
});

test('a page that saves with a plain form counts as one that saves', async () => {
  let saved; const on = {}, rec = recorder({ attach: async (_, { body }) => { saved = JSON.parse(body); } });
  rec.watch({ on: (n, f) => { on[n] = f; }, off() {}, pages: () => [] });
  on.request({ method: () => 'POST', url: () => 'http://app.test/settings', resourceType: () => 'document', postData: () => 'on=1' });
  await rec.finish();
  assert.equal(saved.cleanupSaves, true);
});

test('flipping one field leaves the others, and only a failed state assertion counts', () => {
  const fault = { op: 'flip-booleans', field: true, byName: true, endpoint: settings.key, path: ['a', 'on'] };
  assert.deepEqual(transform({ a: { on: true }, b: true }, fault), { json: { a: { on: false }, b: true }, changed: 1 });
  const r = row({ endpoints: [settings], expects: [{ matcher: 'toBeChecked', ms: 5, failed: false }], asserted: [state('Email notifications')] });
  const plan = buildPlan({ rows: twice(r), setupProjects: [] });
  const flip = plan.tests[r.key].faults.find(f => f.op === 'flip-booleans');
  const graded = (status, error) => grade(plan, { rows: [faultRow(r.key, { op: 'blackout' }), faultRow(r.key, flip, { status, error, errorKind: error && 'assertion' })] }).results[0];
  const caught = graded('failed', 'Error: expect(locator).toBeChecked() failed');
  assert.equal(caught.grade, 'strong');
  assert.match(caught.reason, /the true\/false field `emailNotifications` flipped/);
  // Green can mean the test set the box itself, or that the field is another one: noted, and no grade is lowered for it.
  const green = graded('passed');
  assert.equal(green.grade, 'unproven');
  assert.ok(green.notes.some(n => /Not counted/.test(n)));
  // Nor when it stopped elsewhere: the field can hide what the test clicks next.
  const elsewhere = grade(plan, { rows: [faultRow(r.key, { op: 'blackout' }), faultRow(r.key, flip, { error: 'Error: locator.click: Timeout 1000ms exceeded', errorKind: 'action' })] }).results[0];
  assert.match(elsewhere.reason, /no fault could be aimed/);
  assert.ok(elsewhere.notes.some(n => /^Stopped, but not at a check/.test(n)));
});
