'use strict';
// Calls a test makes with Playwright's `request` and no browser: an API test (--experimental api-tests).
//
// Every method of a request context (get, post, ...) goes through its `fetch`, so replacing that one method on each
// context sees all of them, whoever made the context: the `request` fixture, or request.newContext() in the user's own
// API client. What to do with a call is decided when it is made, not when the context was, because one context can
// serve many tests.
//
// Only calls in the test's body count. What beforeEach sets up and afterEach deletes stays real.
const { randomUUID } = require('crypto');
const { endpointKey, isWrite, graphqlInfo, isSignIn, fieldKind, isTelemetryUrl, isIdName, namesRecord, nobodys, wrongShift, addFields, fieldsToJson, hasFixedFields } = require('./shared');
const { quietly } = require('./sent');

const ON = process.env.MUSTFAIL_API === '1';
// Stands in for a context's baseURL when it is not known: the path still tells which call it is.
const NO_BASE = 'http://base-url.unknown';

let current = null; // the running test's handler: (call, send) => response
const bases = new WeakMap(); // request context -> its baseURL
const setHandler = fn => { current = fn; };
const setBase = (context, baseURL) => { if (ON && context && baseURL) bases.set(context, baseURL); };

function bodyText(options, request) {
  const data = options.data ?? options.form ?? undefined;
  if (data === undefined) return request && typeof request.postData === 'function' ? quietly(() => request.postData()) : null;
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  try { return JSON.stringify(data); } catch { return null; }
}

/** What a call is, before it is sent. Null for one mustfail cannot read: it then goes out untouched. */
function describe(context, target, options = {}) {
  try {
    const request = typeof target === 'string' ? null : target;
    const base = bases.get(context);
    const url = new URL(request ? request.url() : target, base || NO_BASE);
    for (const [k, v] of paramsOf(options.params)) url.searchParams.append(k, v);
    const method = String(options.method || (request ? request.method() : 'GET')).toUpperCase();
    return { method, url: url.href, body: bodyText(options, request) };
  } catch { return null; }
}
function paramsOf(params) {
  if (!params) return [];
  if (typeof params === 'string' || params instanceof URLSearchParams) return [...new URLSearchParams(params)];
  return Object.entries(params).map(([k, v]) => [k, String(v)]);
}

function watchContext(context, baseURL) {
  if (!context || typeof context.fetch !== 'function' || context.fetch.__mustfail) return context;
  setBase(context, baseURL);
  const original = context.fetch;
  const fetch = async function (target, options) {
    const send = () => original.call(this, target, options);
    const call = current && describe(this, target, options);
    return call ? current(call, send) : send();
  };
  fetch.__mustfail = true;
  context.fetch = fetch;
  return context;
}

/** Hooks playwright.request.newContext(), which the `request` fixture uses as well. */
function patchRequest(request) {
  if (!ON || !request || typeof request.newContext !== 'function' || request.newContext.__mustfail) return;
  const original = request.newContext;
  const newContext = async function (options) {
    const context = await original.call(this, options);
    try { watchContext(context, options && options.baseURL); } catch {}
    return context;
  };
  newContext.__mustfail = true;
  request.newContext = newContext;
}

// ---- changing data

// Names that point at a record or decide how many pages a client asks for. A changed page count can make a test loop.
const isId = (name, value) => typeof value !== 'boolean' && (isIdName(name) || fieldKind(name) === 'id' || (!fieldKind(name) && /^_?(key|slug)$/.test(name)));
// What a test may loop up to. Never made huge.
const COUNT = /(total|count|size|length|amount|quantity|qty|sum)$/i;
const PAGING = /^(page|pages|page_?(count|size|number)|per_?page|limit|offset|total_?pages|cursor|has_?(more|next|prev)\w*|next\w*|prev\w*|is_?last\w*)$/i;
const WIRING = /(^|_)(token|secret|password|etag|hash|cursor|url|uri|href|link|__typename)$|Token$|Url$|Uri$|Href$/i;
const FORMATTED = /^https?:\/\/|^\d{4}-\d{2}-\d{2}|^\d{1,2}\/\d{1,2}\/\d{2,4}|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let seq = 0;
const wrong = (v, shift) => (typeof v === 'number' ? v + shift : typeof v === 'boolean' ? !v : `mustfail-${++seq}`);
// A wrong id keeps the form of an id (positive, a UUID), so a test that checks only the form of the answer does not look
// like one that checks the data.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wrongId = v => (typeof v !== 'number' ? (UUID.test(v) ? randomUUID() : `mustfail-${++seq}`) : nobodys(v));

/**
 * Makes the values of a response wrong: texts, numbers and true/false. Leaves alone what would break the test for
 * another reason (links, tokens, dates, paging), the fields named in `keep`, and ids unless `ids` is set. A number in a
 * field that may name a record (by its name, or because it is in `far`) becomes one nobody has.
 * Returns { json, changed }.
 */
function changeData(json, { ids = false, keep = [], far = [] } = {}) {
  let changed = 0;
  const shift = wrongShift(numbersIn(json));
  const visit = (value, key, depth) => {
    if (value === null || value === undefined || depth > 30) return value;
    if (Array.isArray(value)) return value.map(v => visit(v, key, depth + 1));
    if (typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k, depth + 1)]));
    if (keep.includes(key)) return value;
    if (fieldKind(key) !== 'value' && (WIRING.test(key) || PAGING.test(key) || (typeof value === 'string' && FORMATTED.test(value) && !isId(key, value)))) return value;
    if (isId(key, value)) { if (!ids) return value; changed++; return wrongId(value); }
    changed++;
    if (Number.isInteger(value) && (namesRecord(key) || far.includes(key))) return wrongId(value);
    return wrong(value, shift);
  };
  return { json: visit(json, '', 0), changed };
}

function numbersIn(json, out = [], depth = 0) {
  if (typeof json === 'number') out.push(json);
  else if (json && typeof json === 'object' && depth < 30) for (const v of Object.values(json)) numbersIn(v, out, depth + 1);
  return out;
}

/** The ids in a response, as texts, to see whether a later call uses one. */
function idsIn(json, out = new Set(), key = '', depth = 0) {
  if (json === null || json === undefined || depth > 30 || out.size > 500) return out;
  if (typeof json === 'object') { for (const [k, v] of Object.entries(json)) idsIn(v, out, Array.isArray(json) ? key : k, depth + 1); }
  else if (isId(key, json)) out.add(String(json));
  return out;
}
/** The other values in a response that could name a record in a URL (an order number, a user name): text -> field names. */
function namesIn(json, out = new Map(), key = '', depth = 0) {
  // Past 2000 only numbers are still noted: a wrong text is nobody's name, a wrong number can be the next record's.
  if (json === null || json === undefined || typeof json === 'boolean' || depth > 30 || (out.size > 2000 && typeof json === 'string')) return out;
  if (typeof json === 'object') { for (const [k, v] of Object.entries(json)) namesIn(v, out, Array.isArray(json) ? key : k, depth + 1); }
  else if (key && !isId(key, json) && String(json).length <= 100) { const text = String(json); if (!out.has(text)) out.set(text, new Set()); out.get(text).add(key); }
  return out;
}

/** The longest list in a response with a row in it, as { path, length }, or null. */
function longestList(json, path = [], depth = 0) {
  if (json === null || typeof json !== 'object' || depth > 6) return null;
  if (Array.isArray(json)) return json.length ? { path, length: json.length } : null;
  return Object.entries(json).map(([k, v]) => longestList(v, [...path, k], depth + 1)).reduce((a, b) => (b && (!a || b.length > a.length) ? b : a), null);
}
/** The path of the first empty list in a response, outside the rows of other lists ({ comments: [] }), or null. */
function emptyAt(json, path = [], depth = 0) {
  if (json === null || typeof json !== 'object' || depth > 4) return null;
  if (Array.isArray(json)) return json.length ? null : path;
  for (const [k, v] of Object.entries(json)) { const at = emptyAt(v, [...path, k], depth + 1); if (at) return at; }
  return null;
}
/** One row where there should be none. It has the usual fields, with values nobody has: a test may collect the ids first,
 * and Playwright's toEqual() takes [undefined] for []. */
const EXTRA = { id: 2_000_000_007, _id: 'mustfail', slug: 'mustfail', name: 'mustfail', title: 'mustfail', body: 'mustfail' };
function fillList(json, path) {
  const list = path.reduce((node, k) => (node && typeof node === 'object' ? node[k] : undefined), json);
  if (!Array.isArray(list) || list.length) return { json, changed: 0 };
  list.push({ ...EXTRA });
  return { json, changed: 1 };
}
function emptyList(json, path) {
  if (!path.length) return Array.isArray(json) && json.length ? { json: [], changed: 1 } : { json, changed: 0 };
  const parent = path.slice(0, -1).reduce((node, k) => (node && typeof node === 'object' ? node[k] : undefined), json), last = path[path.length - 1];
  if (!parent || !Array.isArray(parent[last]) || !parent[last].length) return { json, changed: 0 };
  parent[last] = [];
  return { json, changed: 1 };
}

// ---- responses

// A response no server sent. expect(response).toBeOK() knows a response by its class name, and newer versions by
// `_apiName`; it prints `_fetchLog` when it fails.
class APIResponse {
  constructor(url, { status, statusText, type, body }) { this._apiName = 'APIResponse'; this._url = url; this._status = status; this._text = statusText; this._type = type; this._body = Buffer.from(body); }
  url() { return this._url; }
  status() { return this._status; }
  statusText() { return this._text; }
  ok() { return this._status >= 200 && this._status <= 299; }
  headers() { return this._type ? { 'content-type': this._type } : {}; }
  headersArray() { return Object.entries(this.headers()).map(([name, value]) => ({ name, value })); }
  async body() { return this._body; }
  async text() { return this._body.toString('utf8'); }
  async json() { return JSON.parse(await this.text()); }
  async securityDetails() { return null; }
  async serverAddr() { return null; }
  async dispose() {}
  async _fetchLog() { return []; }
}
// Not sent as JSON, as an error page of a real server is not: a test that checks only the type of the answer notices.
const failed = (url, what) => new APIResponse(url, { status: 500, statusText: 'Internal Server Error', type: 'text/plain', body: JSON.stringify({ error: `mustfail: simulated ${what}` }) });
if (Symbol.asyncDispose) APIResponse.prototype[Symbol.asyncDispose] = async function () {};

/** The server's own response with another body. Everything else (status, headers, url) is still the server's. */
function withJson(response, json) {
  const body = Buffer.from(JSON.stringify(json));
  return Object.create(response, {
    body: { value: async () => body }, text: { value: async () => body.toString('utf8') }, json: { value: async () => JSON.parse(body.toString('utf8')) },
  });
}

const MAX_BODY = 2_000_000;
async function readJson(response) {
  if (!/json/i.test(response.headers()['content-type'] || '')) return undefined;
  const body = await response.body();
  if (body.length > MAX_BODY) return undefined;
  try { return JSON.parse(body.toString('utf8')); } catch { return undefined; }
}
/** What a DELETE answered, to answer the same without deleting. Null when it is more than a line or two. */
async function answerOf(response) {
  const body = (await response.body()).toString('utf8');
  return body.length > 1000 ? null : { status: response.status(), statusText: response.statusText(), type: response.headers()['content-type'] || '', body };
}
const unknownBase = url => url.startsWith(NO_BASE);

// ---- baseline and fault runs

// A URL may hold a % that starts no escape ("?q=100%"), which decodeURIComponent throws on.
const decoded = url => { try { return decodeURIComponent(url); } catch { return url; } };

/** The values a call names its record by: the parts of its path. For a call that changes something also its query, and the
 * numbers inside a part (/files/report-1007); for one that deletes, its body too. */
const DELETES = /delet|remov|destroy|cancel|purge/i;
// What a path starts with is not a name: with a tag called "api", every DELETE /api/... would seem to go by a tag.
const ROUTE = /^(api|rest|v\d+(\.\d+)?)$/i;
function namedBy(call, path) {
  const parts = path.filter((part, i) => !ROUTE.test(part) && !(i === 0 && path.length > 1 && !/\d/.test(part)));
  const said = new Set(parts);
  if (!isWrite(call.method, call.url, call.body)) return said;
  for (const part of parts) for (const n of part.match(/\d+/g) || []) said.add(n);
  for (const v of new URL(call.url).searchParams.values()) said.add(v);
  const gql = graphqlInfo(call.url, call.body);
  if (call.body && (call.method === 'DELETE' || DELETES.test(call.url) || (gql && DELETES.test(call.body)))) for (const word of call.body.match(/[\w.-]+/g) || []) said.add(word);
  return said;
}

/** The key of a call, the same in every run. endpointKey() knows a generated id by its form, and random letters can miss
 * that form ("api-article-mybiudnmvbbq"). An API test shows where they come from: a part of a path that an earlier call
 * sent or got as an id is one, and so is another value with a digit in it (a user name made for the run). */
function callNames() {
  const known = new Set();
  const learn = json => {
    if (json === null || typeof json !== 'object' || known.size > 5000) return;
    for (const id of idsIn(json)) known.add(id);
    for (const text of namesIn(json).keys()) if (/\d/.test(text)) known.add(text);
  };
  const key = (method, url, body) => {
    const u = new URL(url);
    u.pathname = u.pathname.split('/').map(part => (part && known.has(decoded(part)) && !ROUTE.test(part) ? ':id' : part)).join('/');
    return endpointKey(method, u.href, body);
  };
  const sent = body => { try { learn(JSON.parse(body)); } catch {} };
  return { learn, sent, key };
}

/** Records the calls an API test makes. `active` says whether the test's body is running. */
function apiRecorder({ active }) {
  const seen = new Map(), ids = new Map(); // id text -> the call the test got it from: the first whose response held it
  const given = new Set(); // ids the test got outside its body, from the record a fixture made for it
  const names = new Map(); // text of another value -> its call -> the fields that held it: one may name a record
  const fields = new Map(); // endpoint key -> the fields its responses had (mocks.js)
  const deleted = new Map(); // path -> the DELETE that was answered with success
  const callName = callNames();
  let order = 0;
  const handle = async (call, send) => {
    // Cleanup counts here too: an id afterEach deletes by must not be changed.
    const said = new Set(`${call.url} ${call.body || ''}`.split(/[^\w-]+/));
    const parts = call.url.split(/[?#]/)[0].split('/').slice(3).map(decoded); // whole parts: /tasks/12 does not name task 1
    for (const [id, k] of ids) if (said.has(id) || (call.body || '').includes(`"${id}"`) || parts.includes(id)) seen.get(k).idsUsed = true;
    // DELETE /orders/1007, by a field not named like an id. When an id has that value too, it is most likely the id: the
    // field is still made wrong, but with a number nobody has.
    const write = isWrite(call.method, call.url, call.body);
    for (const text of namedBy(call, parts)) {
      const isAnId = ids.has(text) || given.has(text);
      if (isAnId && !write) continue;
      for (const [k, fields] of names.get(text) || []) for (const f of fields) {
        const to = isAnId ? seen.get(k).far : seen.get(k).keep;
        if (!to.includes(f) && !(isAnId && COUNT.test(f))) to.push(f);
      }
    }
    const counts = active(), at = Date.now();
    const response = await send();
    if (!counts) {
      try { const json = await readJson(response) ?? null; for (const id of idsIn(json)) if (!ids.has(id)) given.add(id); callName.sent(call.body); callName.learn(json); } catch {}
      return response;
    }
    try {
      // With no known baseURL the response says where the call went.
      const url = unknownBase(call.url) ? new URL(new URL(call.url).pathname, response.url()).href : call.url;
      const key = callName.key(call.method, url, call.body);
      callName.sent(call.body);
      const row = seen.get(key) || { key, method: call.method, url, status: response.status(), count: 0, real: 0, mocked: false,
        write: isWrite(call.method, url, call.body), auth: isSignIn(call.method, url, call.body), telemetry: isTelemetryUrl(url), values: 0, ids: 0, keep: [], far: [], list: null, shape: null, at };
      row.count++; row.real++; row.last = ++order; row.inBody = row.count;
      row.refused = response.status() >= 400 && response.status() < 500 ? response.status() : undefined; // the last answer
      if (response.status() >= 500) row.failed = true;
      seen.set(key, row);
      const where = new URL(url).pathname;
      if (call.method === 'DELETE' && response.status() < 400) deleted.set(where, { row, answer: await answerOf(response) });
      // Read again after the delete, and gone: the test looks at what the delete did, not only at its answer.
      else if (call.method === 'GET' && (response.status() === 404 || response.status() === 410) && deleted.has(where)) { const d = deleted.get(where); if (d.answer) d.row.gone = d.answer; }
      // Any other read after it may show the same: the list the record was in, a feed.
      else if (!row.write && response.status() < 400) for (const d of deleted.values()) if (d.answer) d.row.readAfter = d.answer;
      const json = response.status() < 400 ? await readJson(response) : undefined;
      if (json !== undefined) {
        callName.learn(json);
        row.values = Math.max(row.values, changeData(json).changed);
        const found = idsIn(json);
        row.ids = Math.max(row.ids, found.size);
        for (const id of found) if (!ids.has(id) && !given.has(id)) ids.set(id, key);
        for (const [text, fields] of namesIn(json)) { if (!names.has(text)) names.set(text, new Map()); const by = names.get(text); by.set(key, new Set([...(by.get(key) || []), ...fields])); }
        if (hasFixedFields(url, call.body, json)) fields.set(key, addFields(fields.get(key), json));
        const list = longestList(json);
        if (list && (!row.list || list.length > row.list.length)) row.list = list;
        row.empty = emptyAt(json);
      }
    } catch {} // recording must never fail a test
    return response;
  };
  return { handle, endpoints: () => [...seen.values()].map(row => (fields.has(row.key) ? { ...row, fields: { real: fieldsToJson(fields.get(row.key)) } } : row)) };
}

/** Applies one fault to the calls an API test makes. */
function apiFaulter(fault, { active }) {
  const stats = { applied: 0, handlerErrors: 0, afterBody: 0 };
  const callName = callNames();
  const isIts = call => {
    const key = callName.key(call.method, call.url, call.body);
    if (!unknownBase(call.url)) return key === fault.endpoint;
    const [method, rest] = fault.endpoint.split(/ (.*)/s), { origin } = new URL(rest.split('#')[0]);
    return key === `${method} ${NO_BASE}${rest.slice(origin.length)}`;
  };
  // What the test got from a call that is left alone, so that the names in its later calls are known.
  const pass = async (call, send) => {
    const response = await send();
    try { if (response.status() < 400) callName.learn(await readJson(response) ?? null); } catch {}
    return response;
  };
  const handle = async (call, send) => {
    if (fault.op === 'blackout' && active()) { stats.applied++; return failed(call.url, 'outage'); }
    const its = active() && isIts(call);
    callName.sent(call.body);
    if (!active()) { stats.afterBody++; return pass(call, send); }
    if (!its) return pass(call, send);
    if (fault.op === 'fail-write') { stats.applied++; return failed(call.url, 'failure'); }
    if (fault.op === 'skip-delete') { stats.applied++; return new APIResponse(call.url, fault.answer); }
    const response = await send();
    // Refused for real, so nothing was changed; the test is told the server broke instead.
    if (fault.op === 'break-refusal') {
      if (response.status() < 400) return response;
      stats.applied++;
      return failed(call.url, 'failure');
    }
    try {
      const json = response.status() < 400 ? await readJson(response) : undefined;
      if (json === undefined) return response;
      const out = fault.op === 'empty-list' ? emptyList(json, fault.path) : fault.op === 'fill-list' ? fillList(json, fault.path) : changeData(json, { ids: fault.ids, keep: fault.keep, far: fault.far });
      callName.learn(out.json);
      if (!out.changed) return response;
      stats.applied++;
      return withJson(response, out.json);
    } catch { stats.handlerErrors++; return response; }
  };
  return { handle, stats };
}

module.exports = { ON, patchRequest, watchContext, setBase, setHandler, apiRecorder, apiFaulter,
  _internal: { describe, changeData, idsIn, namesIn, longestList, emptyList, emptyAt, fillList, APIResponse, withJson } };
