'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.MUSTFAIL_API = '1'; // read when the module loads
const { patchRequest, setHandler, apiRecorder, apiFaulter, _internal: { changeData, longestList, emptyList, emptyAt, fillList, describe } } = require('../../lib/api-calls');
const { planApiTest } = require('../../lib/api-plan');
const { grade } = require('../../lib/grade');
const { buildPlan } = require('../../lib/plan');
const { row, faultRow } = require('./helpers');

const API = 'http://api.test', KEY = 'chromium › a.spec.ts › t';
const answer = (json, { status = 200, url = `${API}/tasks`, type = 'application/json' } = {}) => ({ status: () => status, url: () => url, headers: () => ({ 'content-type': type }), body: async () => Buffer.from(typeof json === 'string' ? json : JSON.stringify(json)), marker: 'server' });
const call = (method, path, body = null) => ({ method, url: API + path, body });
const always = { active: () => true };

test('changeData: texts, numbers and booleans go wrong; links, dates, tokens, paging and ids do not', () => {
  const before = { id: 7, title: 'Milk', done: false, price: 42, tags: ['a', 'b'], url: 'https://x.test', createdAt: '2026-12-24T10:00:00Z', access_token: 'abc', page: 1, hasMore: false, nothing: null, owner: { ownerId: 3, name: 'Ann' } };
  const { json, changed } = changeData(before);
  assert.equal(changed, 6);
  assert.equal(json.done, true); assert.notEqual(json.price, 42); assert.notEqual(json.title, 'Milk'); assert.notEqual(json.owner.name, 'Ann'); assert.notEqual(json.tags[0], json.tags[1]);
  for (const k of ['id', 'url', 'createdAt', 'access_token', 'page', 'hasMore', 'nothing']) assert.equal(json[k], before[k], k);
  assert.equal(json.owner.ownerId, 3);
  assert.equal(before.title, 'Milk', 'the original is left as it was');
});

test('changeData with ids: an id becomes one nobody has, never a neighbour\'s', () => {
  const { json } = changeData({ id: 7, uuid: '123e4567-e89b-12d3-a456-426614174000' }, { ids: true });
  assert.equal(json.id, 1_000_000_014); assert.match(json.uuid, /^[0-9a-f-]{36}$/); assert.notEqual(json.uuid, '123e4567-e89b-12d3-a456-426614174000');
  assert.ok(changeData({ id: 9e15 }, { ids: true }).json.id < 0, 'too large to add to');
});

test('changeData: a list or a single value as the whole response', () => {
  assert.equal(changeData(['a', 'b']).changed, 2); assert.notEqual(changeData('ok').json, 'ok');
  assert.deepEqual(changeData({}), { json: {}, changed: 0 }); assert.deepEqual(changeData(null), { json: null, changed: 0 });
});

test('longestList and emptyList', () => {
  assert.deepEqual(longestList({ a: [1], data: { rows: [1, 2, 3] }, b: [] }), { path: ['data', 'rows'], length: 3 });
  assert.deepEqual(longestList([{}]), { path: [], length: 1 }); assert.equal(longestList({ rows: [] }), null);
  assert.deepEqual(emptyList({ data: { rows: [1] }, n: 1 }, ['data', 'rows']), { json: { data: { rows: [] }, n: 1 }, changed: 1 });
  assert.deepEqual(emptyList([1], []), { json: [], changed: 1 });
  assert.equal(emptyList({ data: null }, ['data', 'rows']).changed, 0);
});

test('describe: relative and full addresses, parameters, a body of any kind, and a call it cannot read', () => {
  const c = {};
  assert.deepEqual(describe(c, 'https://x.test/a?z=1', { method: 'post', data: { t: 1 }, params: { q: 2 } }), { method: 'POST', url: 'https://x.test/a?z=1&q=2', body: '{"t":1}' });
  assert.equal(describe(c, '/a').url, 'http://base-url.unknown/a'); assert.equal(describe(c, '/a').method, 'GET');
  assert.equal(describe(c, { url: () => 'https://x.test/b', method: () => 'PUT', postData: () => 'hi' }).body, 'hi');
  assert.equal(describe(c, 'http://[bad'), null);
});

test('patchRequest: every context made is watched, once, and calls go through untouched when no test is running', async () => {
  class Context { async fetch(url, o) { return [url, o, this instanceof Context]; } get(url, o) { return this.fetch(url, { ...o, method: 'GET' }); } }
  const request = { newContext: async () => new Context() };
  patchRequest(request); const once = request.newContext; patchRequest(request);
  assert.equal(request.newContext, once);
  const c = await request.newContext({ baseURL: `${API}/v1/` });
  assert.deepEqual(await c.get('/x'), ['/x', { method: 'GET' }, true]);
  let got; setHandler((what, send) => { got = what; return send(); });
  try { await c.get('tasks'); } finally { setHandler(null); }
  assert.deepEqual(got, { method: 'GET', url: `${API}/v1/tasks`, body: null });
});

test('apiRecorder: only the body\'s calls, with what each response holds and whether its ids are used again', async () => {
  let body = false;
  const rec = apiRecorder({ active: () => body });
  await rec.handle(call('POST', '/setup'), async () => answer({ id: 1 }, { status: 201 }));
  body = true;
  const res = answer({ tasks: [{ id: 5, title: 'a' }, { id: 6, title: 'b' }] });
  assert.equal(await rec.handle(call('GET', '/tasks'), async () => res), res, 'the test gets the server\'s own response');
  await rec.handle(call('GET', '/users'), async () => answer([{ id: 90 }]));
  body = false;
  await rec.handle(call('DELETE', '/tasks/5'), async () => answer('', { status: 204 }));
  const [tasks, users, ...rest] = rec.endpoints();
  assert.deepEqual(rest, []);
  assert.deepEqual([tasks.values, tasks.ids, tasks.idsUsed, tasks.list], [2, 2, true, { path: ['tasks'], length: 2 }], 'cleanup used an id');
  assert.deepEqual([users.values, users.ids, users.idsUsed], [0, 1, undefined]);
});

test('apiRecorder: a response it cannot read never fails the test', async () => {
  const rec = apiRecorder(always), odd = { status: () => { throw new Error('gone'); } };
  assert.equal(await rec.handle(call('GET', '/x'), async () => odd), odd);
  await assert.rejects(rec.handle(call('GET', '/x'), async () => { throw new Error('refused'); }), /refused/, 'the test still sees its own error');
});

test('apiRecorder: a % in a URL that starts no escape goes out as the test wrote it', async () => {
  const rec = apiRecorder(always), res = answer({});
  await rec.handle(call('GET', '/tasks'), async () => answer([{ id: 5 }]));
  assert.equal(await rec.handle(call('GET', '/search?q=100%'), async () => res), res);
});

test('apiFaulter: outage and failed write never reach the server; wrong data does, and keeps the rest of the response', async () => {
  let sent = 0; const send = async () => { sent++; return answer({ title: 'Milk' }); };
  const down = await apiFaulter({ op: 'blackout' }, always).handle(call('POST', '/tasks'), send);
  assert.deepEqual([down.status(), down.ok(), sent], [500, false, 0]); assert.match((await down.json()).error, /mustfail/);
  assert.deepEqual([down.constructor.name, down._apiName, await down._fetchLog()], ['APIResponse', 'APIResponse', []], 'what expect(response).toBeOK() looks at');
  const f = apiFaulter({ op: 'change-data', endpoint: `GET ${API}/tasks` }, always);
  const r = await f.handle(call('GET', '/tasks'), send);
  assert.notEqual((await r.json()).title, 'Milk'); assert.equal(JSON.parse(await r.text()).title, (await r.json()).title); assert.equal(JSON.parse(await r.body()).title, (await r.json()).title);
  assert.deepEqual([r.status(), r.marker, f.stats.applied], [200, 'server', 1]);
  assert.equal((await (await f.handle(call('GET', '/users'), async () => answer({ title: 'Milk' }))).body()).toString(), '{"title":"Milk"}', 'another call is left alone');
  // The context's baseURL is not known: the path still tells which call it is.
  await f.handle({ method: 'GET', url: 'http://base-url.unknown/tasks', body: null }, send); assert.equal(f.stats.applied, 2);
  const idle = apiFaulter({ op: 'blackout' }, { active: () => false }), before = sent;
  await idle.handle(call('DELETE', '/tasks/5'), send); assert.deepEqual([sent - before, idle.stats.applied], [1, 0], 'cleanup stays real');
});

const e = (method, path, o = {}) => ({ key: `${method} ${API}${path}`, method, url: API + path, status: 200, count: 1, real: 1, mocked: false, write: method !== 'GET', auth: false, telemetry: false, values: 2, ids: 0, list: null, last: 1, ...o });
const planOf = (...endpoints) => planApiTest([{ traffic: { api: true, endpoints } }]);
const ops = p => p.faults.map(f => f.op + (f.endpoint ? ` ${f.endpoint.replace(API, '')}` : '') + (f.ids ? ' +ids' : ''));

test('planApiTest: the last calls first, one list, one write, and ids only where nothing needs them', () => {
  assert.deepEqual(ops(planOf(e('POST', '/tasks', { status: 201, last: 1, ids: 1 }), e('GET', '/tasks', { last: 2, ids: 2, list: { path: ['tasks'], length: 2 } }), e('GET', '/me', { last: 3, ids: 1, idsUsed: true }))),
    ['blackout', 'change-data GET /me', 'change-data GET /tasks +ids', 'change-data POST /tasks', 'empty-list GET /tasks', 'fail-write POST /tasks']);
  assert.deepEqual(ops(planOf(e('GET', '/ids', { values: 0, ids: 3 }))), ['blackout', 'change-data GET /ids +ids']);
});

test('planApiTest: a call the API already fails, a test of a refusal, and a test with no call', () => {
  assert.match(planOf(e('GET', '/x', { status: 500, failed: true })).excluded, /already fails for it with no fault \(GET \/x answered 500\)/);
  const refused = planOf(e('POST', '/tasks', { status: 422, values: 0 }));
  assert.deepEqual([ops(refused), refused.info.refused], [['blackout'], 422]);
  assert.match(planOf(e('POST', '/t', { telemetry: true })).excluded, /no API call/);
});

test('buildPlan: an API test gets its own plan beside browser tests, and a serial group still runs one test at a time', () => {
  const api = (title, line) => row({ title, line, serialGroup: 'g', serial: true, traffic: { api: true, endpoints: [e('GET', '/tasks')] } });
  const plan = buildPlan({ rows: [api('t', 1), { ...api('t', 1), repeat: 1 }, api('u', 2), { ...api('u', 2), repeat: 1 }] });
  assert.deepEqual(plan.tests[KEY].faults.map(f => [f.op, f.api]), [['alone', true], ['blackout', true], ['change-data', true]]);
  assert.equal(plan.info[KEY].api, true);
});

const ASSERT = { error: 'Error: expect(received).toBe(expected)', errorKind: 'assertion' }, THROW = { error: "TypeError: Cannot read properties of undefined (reading 'id')", errorKind: 'action' };
const down = { op: 'blackout', api: true }, data = { op: 'change-data', api: true, endpoint: `GET ${API}/tasks` }, empty = { op: 'empty-list', api: true, endpoint: `GET ${API}/tasks`, path: ['tasks'] }, save = { op: 'fail-write', api: true, endpoint: `POST ${API}/tasks`, persisting: true };
const kept = { op: 'skip-delete', api: true, again: true, endpoint: `DELETE ${API}/tasks/:id`, answer: { status: 204, statusText: 'No Content', type: '', body: '' } };
const red = (f, how = ASSERT) => faultRow(KEY, f, how), green = f => faultRow(KEY, f, { status: 'passed' });
const graded = (rows, extra = {}) => grade({ excluded: {}, tests: {}, info: { [KEY]: { title: 't', file: 'a.spec.ts', line: 1, project: 'chromium', api: true, expects: ['toBe'], visibilityOnly: false, sleeps: 0, ...extra } } }, { rootDir: '', rows }).results[0];

test('grading an API test', () => {
  const cases = [
    [[green(down)], 'decorative', /Stayed green with every API call failing/],
    [[red(down), red(data), green(empty), red(save)], 'strong', /^Failed when the values in GET \/tasks were wrong\.$/],
    [[red(down), green(data)], 'no data check', /Checks that its calls succeed, not the values/],
    [[red(down, THROW), green(data), green(empty)], 'no data check', /nothing checks the values.*wrong and when `tasks` emptied/],
    [[red(down), green(data), red(empty)], 'weak', /Notices when `tasks` emptied/],
    [[red(down), green(data), green(save)], 'weak', /its own write failed/],
    [[red(down), red(data, THROW)], 'unproven', /an error in its own code/],
    [[red(down), red(save)], 'strong', /Failed when POST \/tasks returned 500/],
    [[red(down), green(data), red(kept)], 'strong', /^Failed when DELETE \/tasks\/:id answered as usual but deleted nothing\.$/],
    [[red(down), green(data), green(kept)], 'weak', /does not check that it is gone/],
    [[red(down), red(save, THROW)], 'unproven', /hold no value/],
    [[red(down)], 'unproven', /hold no value/],
  ];
  for (const [rows, want, why] of cases) { const r = graded(rows); assert.equal(r.grade, want, r.reason); assert.match(r.reason, why); }
  assert.match(graded([red(down)], { refused: 404 }).reason, /refuses the call \(404\)/);
  assert.equal(graded([red(down, THROW)], { refused: 404 }).grade, 'unproven');
  assert.ok(graded([red(down), red(data), green(empty)]).notes.some(n => /may pass with no data/.test(n)));
});

test('a run that broke in beforeEach, or whose fault did not take, says nothing about an API test', () => {
  assert.equal(graded([red(down), faultRow(KEY, data, { ...ASSERT, bodyStarted: false, applied: 0 }), green(empty)]).grade, 'weak');
  assert.equal(graded([red(down), faultRow(KEY, data, { status: 'passed', applied: 0 })]).grade, 'unproven');
});

// Found by running public suites for restful-booker, whose records are named by `bookingid`.
test('changeData: an id is an id however it is written', () => {
  for (const k of ['bookingid', 'bookingId', 'bookingID', 'booking_id', 'BOOKING_ID', 'userids', 'uid']) assert.equal(changeData({ [k]: 12 }).json[k], 12, k);
  for (const k of ['depositpaid', 'amountPaid', 'isValid', 'grid', 'bid', 'currentBid']) assert.notEqual(changeData({ [k]: 12 }).json[k], 12, k);
  assert.equal(changeData({ hasuid: true }).json.hasuid, false, 'true and false are never ids');
});

test('changeData: no wrong number is a right one of another row', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ position: i + 1 }));
  const right = new Set(rows.map(x => x.position));
  assert.ok(changeData(rows).json.every(x => !right.has(x.position)));
});

test('a value a later call puts in its URL is kept, whatever it is called', async () => {
  const rec = apiRecorder(always);
  await rec.handle(call('POST', '/orders'), async () => answer({ number: 1007, total: 40 }, { url: `${API}/orders`, status: 201 }));
  await rec.handle(call('DELETE', '/orders/1007'), async () => answer('', { status: 204, url: `${API}/orders/1007` }));
  const { faults } = planApiTest([{ traffic: { endpoints: rec.endpoints() } }]);
  const change = faults.find(f => f.op === 'change-data');
  assert.deepEqual(change.keep, ['number']);
  const out = await apiFaulter(change, always).handle(call('POST', '/orders'), async () => answer({ number: 1007, total: 40 }, { status: 201 }));
  assert.deepEqual(await out.json(), { number: 1007, total: 47 });
});

test('a field is not kept for sharing a number with an id in the URL', async () => {
  const rec = apiRecorder(always);
  await rec.handle(call('POST', '/tasks'), async () => answer({ id: 5, total: 5 }));
  await rec.handle(call('DELETE', '/tasks/5'), async () => answer('', { status: 204 }));
  assert.deepEqual(rec.endpoints()[0].keep, []);
});

test('a test that deletes a record and reads it again: the delete is answered as before, and nothing is deleted', async () => {
  const rec = apiRecorder(always);
  const gone = { ...answer('Created', { status: 201, url: `${API}/tasks/5`, type: 'text/plain' }), statusText: () => 'Created' };
  await rec.handle(call('DELETE', '/tasks/5'), async () => gone);
  await rec.handle(call('GET', '/tasks/5'), async () => answer('Not Found', { status: 404, url: `${API}/tasks/5`, type: 'text/plain' }));
  const fault = planApiTest([{ traffic: { endpoints: rec.endpoints() } }]).faults.find(f => f.op === 'skip-delete');
  let sent = 0;
  const out = await apiFaulter(fault, always).handle(call('DELETE', '/tasks/5'), async () => { sent++; return gone; });
  assert.deepEqual([sent, out.status(), out.statusText(), out.headers(), await out.text()], [0, 201, 'Created', { 'content-type': 'text/plain' }, 'Created']);
});

test('no fake delete without a second look at the record', async () => {
  const rec = apiRecorder(always);
  await rec.handle(call('DELETE', '/tasks/5'), async () => ({ ...answer('', { status: 204 }), statusText: () => 'No Content' }));
  await rec.handle(call('GET', '/tasks/6'), async () => answer('', { status: 404 }));
  assert.ok(!planApiTest([{ traffic: { endpoints: rec.endpoints() } }]).faults.some(f => f.op === 'skip-delete'));
});

test('the simulated outage is not sent as JSON, and can still be read as JSON', async () => {
  const down = await apiFaulter({ op: 'blackout' }, always).handle(call('GET', '/x'), async () => assert.fail('sent'));
  assert.equal(down.headers()['content-type'], 'text/plain'); assert.ok((await down.json()).error);
});

test('an id counts as used in the response the test got it from, not in a list that shows it again', async () => {
  let body = true;
  const run = async (inBody, ...calls) => {
    const rec = apiRecorder({ active: () => body });
    body = inBody; await rec.handle(call('POST', '/tasks'), async () => answer({ id: 41 }, { status: 201 }));
    body = true; await rec.handle(call('GET', '/tasks'), async () => answer([{ id: 40 }, { id: 41 }]));
    body = false; for (const path of calls) await rec.handle(call('DELETE', path), async () => answer('', { status: 204 }));
    return Object.fromEntries(rec.endpoints().map(e => [e.method, !!e.idsUsed]));
  };
  assert.deepEqual(await run(false, '/tasks/41'), { GET: false }, 'a fixture made the record');
  assert.deepEqual(await run(true, '/tasks/41'), { POST: true, GET: false });
  assert.deepEqual(await run(false, '/tasks/40'), { GET: true }, 'only the list knows that one');
});

test('an id is used in a URL when it is a whole part of the path', async () => {
  const used = async path => { const rec = apiRecorder(always); await rec.handle(call('GET', '/tasks'), async () => answer([{ id: 1 }, { slug: 'a b/c' }])); await rec.handle(call('DELETE', path), async () => answer('', { status: 204 })); return !!rec.endpoints()[0].idsUsed; };
  assert.deepEqual([await used('/tasks/12'), await used('/tasks/1'), await used('/tasks/a%20b%2Fc'), await used('/tasks/1/notes')], [false, true, true, true]);
});

// Found by reviewing alpha.54 with a server that logged deletes of records no test had made.
const changedAfter = async (first, ...later) => {
  const rec = apiRecorder(always);
  await rec.handle(call('POST', '/orders'), async () => answer(first, { url: `${API}/orders`, status: 201 }));
  for (const c of later) await rec.handle(c, async () => answer('', { status: 204 }));
  const fault = planApiTest([{ traffic: { endpoints: rec.endpoints() } }]).faults.find(f => f.op === 'change-data');
  return (await apiFaulter(fault, always).handle(call('POST', '/orders'), async () => answer(first, { status: 201 }))).json();
};
test('what a delete names in its query, its body or part of its path is kept', async () => {
  const deletes = [call('DELETE', '/orders?position=21'), call('DELETE', '/orders', '{"position":21}'), call('POST', '/orders/delete', '{"rows":[21]}'), call('DELETE', '/files/order-21.pdf'),
    call('POST', '/graphql', '{"query":"mutation { deleteOrder(position: 21) }"}')];
  for (const d of deletes) assert.deepEqual(await changedAfter({ position: 21, price: 40 }, d), { position: 21, price: 47 }, `${d.method} ${d.url} ${d.body}`);
  const read = await changedAfter({ position: 21, price: 40 }, call('GET', '/orders?limit=40&position=21'));
  assert.deepEqual(read, { position: 28, price: 47 }, 'a query that only reads keeps nothing');
});
test('a field with the same number as an id in a delete goes wrong, to a number nobody has', async () => {
  const out = await changedAfter({ position: 21, total: 21, customer: { id: 21 } }, call('DELETE', '/orders/21'));
  assert.deepEqual(out, { position: 1_000_000_028, total: 28, customer: { id: 21 } }, 'a count stays small: a test may loop up to it');
});
test('a wrong order number, code or reference is one nobody has, seen in a delete or not', () => {
  for (const k of ['number', 'orderNumber', 'invoice_no', 'orderno', 'code', 'bookingRef', 'SKU']) assert.equal(changeData({ [k]: 21 }).json[k], 1_000_000_028, k);
  for (const k of ['price', 'numbers', 'piano', 'decode']) assert.equal(changeData({ [k]: 21 }).json[k], 28, k);
  assert.equal(changeData({ code: 1.5 }).json.code, 8.5);
});
test('a number far down a long list is still kept when a delete names it', async () => {
  const rows = Array.from({ length: 3000 }, (_, i) => ({ position: 5000 + i, title: `t${i}` }));
  assert.equal((await changedAfter(rows, call('DELETE', '/orders/7900')))[2900].position, 7900);
});

const planned = (rec, extra) => planApiTest([{ ...extra, traffic: { endpoints: rec.endpoints() } }]);
const fault = (rec, op) => planned(rec).faults.find(f => f.op === op);
test('a call is known by the ids seen before it, whatever they look like', async () => {
  const run = async (handle, slug) => {
    await handle(call('POST', '/notes', '{"text":"a"}'), async () => answer({ slug, text: 'a' }, { status: 201, url: `${API}/notes` }));
    return handle(call('PUT', `/notes/${slug}`), async () => answer({ error: 'no' }, { status: 401, url: `${API}/notes/${slug}` }));
  };
  const rec = apiRecorder(always);
  await run(rec.handle, 'note-qwertyuiopa');
  assert.deepEqual(rec.endpoints().map(e => e.key), [`POST ${API}/notes`, `PUT ${API}/notes/:id`]);
  const faulty = apiFaulter(fault(rec, 'break-refusal'), always);
  assert.equal((await run(faulty.handle, 'note-lkjhgfdsazx')).status(), 500, 'another slug, the same call');
  assert.equal(faulty.stats.applied, 1);
});
test('only the refused call breaks, and one the API accepts is left alone', async () => {
  const f = apiFaulter({ op: 'break-refusal', api: true, endpoint: `POST ${API}/notes`, status: 422 }, always);
  assert.equal((await f.handle(call('POST', '/notes'), async () => answer({ id: 1 }, { status: 201 }))).status(), 201);
  assert.equal((await f.handle(call('POST', '/notes'), async () => answer({ error: 'taken' }, { status: 422 }))).status(), 500);
  assert.equal(f.stats.applied, 1);
});
test('a delete is held back when the test reads anything after it, and only the same record says it does not check', async () => {
  const deleteThen = async (path, res) => {
    const rec = apiRecorder(always);
    await rec.handle(call('DELETE', '/notes/5'), async () => ({ ...answer('', { status: 204, url: `${API}/notes/5` }), statusText: () => 'No Content' }));
    await rec.handle(call('GET', path), async () => res);
    return fault(rec, 'skip-delete');
  };
  assert.equal((await deleteThen('/notes', answer({ notes: [{ id: 6 }] }, { url: `${API}/notes` }))).again, undefined);
  assert.equal((await deleteThen('/notes/5', answer('', { status: 404, url: `${API}/notes/5` }))).again, true);
  const other = graded([red(down), green(data), green({ ...kept, again: undefined })]);
  assert.equal(other.grade, 'no data check', other.reason);
});
test('a delete after the last assertion is cleanup; one that a run made earlier is not', () => {
  const post = e('POST', '/notes', { status: 201, last: 1, at: 100 }), del = at => e('DELETE', '/notes/:id', { status: 204, last: 2, at, values: 0 });
  const rowOf = (at, expects) => ({ expects, traffic: { endpoints: [post, del(at)] } });
  const check = [{ kind: 'expect', matcher: 'toBe', began: 110, ms: 5.4 }];
  const tidy = planApiTest([rowOf(115, check), rowOf(120, check)]);
  assert.deepEqual([tidy.info.tidying, tidy.faults.find(f => f.op === 'fail-write').endpoint], [[del(0).key], post.key]);
  for (const rows of [[rowOf(115, check), rowOf(112, check)], [rowOf(115, [])], [rowOf(115, [{ kind: 'expect', matcher: 'toBe', ms: 1 }])]]) {
    const p = planApiTest(rows);
    assert.deepEqual([p.info.tidying, p.faults.find(f => f.op === 'fail-write').endpoint], [undefined, del(0).key]);
  }
  assert.ok(graded([red(down), green(data)], { tidying: [del(0).key] }).notes.some(n => /DELETE \/notes\/:id comes after its last assertion/.test(n)));
});
test('an empty list gets a row, wherever it is in the answer', () => {
  assert.deepEqual([emptyAt([]), emptyAt({ comments: [] }), emptyAt({ note: { tags: [] } }), emptyAt({ notes: [{ tags: [] }] }), emptyAt({ a: 1 }), emptyAt(null)], [[], ['comments'], ['note', 'tags'], null, null, null]);
  const { json, changed } = fillList({ note: { tags: [] } }, ['note', 'tags']);
  assert.deepEqual([changed, json.note.tags.length, typeof json.note.tags[0].id], [1, 1, 'number'], 'toEqual() takes [undefined] for []');
  assert.equal(fillList({ tags: ['a'] }, ['tags']).changed, 0);
});
test('a word of the route is not taken for a name', async () => {
  const rec = apiRecorder(always), u = p => ({ method: p[0], url: `${API}${p[1]}`, body: null });
  await rec.handle(u(['GET', '/api/tags']), async () => answer({ tags: ['api', 'v2', 'home'] }, { url: `${API}/api/tags` }));
  await rec.handle(u(['DELETE', '/api/v2/notes/x']), async () => answer('', { status: 204, url: `${API}/api/v2/notes/x` }));
  assert.deepEqual(rec.endpoints()[0].keep, []);
});
test('grading: a refusal, an empty list and a delete seen in a list', () => {
  const refusal = { op: 'break-refusal', api: true, endpoint: `PUT ${API}/notes/:id`, status: 401 }, filled = { op: 'fill-list', api: true, endpoint: `GET ${API}/notes/:id/comments`, path: ['comments'] };
  assert.match(graded([red(down), green(data), green(save), red(refusal)]).reason, /refuses the call \(401\): it failed when PUT \/notes\/:id returned 500 instead/);
  assert.match(graded([red(down), green(data), red(filled)]).reason, /a row appeared in the empty `comments` of GET \/notes\/:id\/comments/);
  const unseen = graded([red(down), green({ ...filled, only: true })]);
  assert.deepEqual([unseen.grade, /a row appeared/.test(unseen.reason)], ['no data check', true]);
  assert.equal(graded([red(down), green(filled)]).grade, 'unproven', 'a list among other values says nothing when nobody noticed');
  assert.ok(graded([red(down), green({ ...data, idsKept: true })]).notes.some(n => /ids in GET \/tasks stayed right/.test(n)));
});
