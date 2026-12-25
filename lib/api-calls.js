'use strict';
// Calls a test makes with Playwright's `request` and no browser: an API test (--experimental api-tests).
//
// Every method of a request context (get, post, ...) goes through its `fetch`, so replacing that one method on each
// context sees all of them, whoever made the context: the `request` fixture, or request.newContext() in the user's own
// API client. What to do with a call is decided when it is made, not when the context was, because one context can
// serve many tests.
//
// Only calls in the test's body count. What beforeEach sets up and afterEach deletes stays real.
const { endpointKey, isWrite, isAuthUrl, isTelemetryUrl } = require('./shared');

const ON = process.env.MUSTFAIL_API === '1';
// Stands in for a context's baseURL when it is not known: the path still tells which call it is.
const NO_BASE = 'http://base-url.unknown';

let current = null; // the running test's handler: (call, send) => response
const bases = new WeakMap(); // request context -> its baseURL
const setHandler = fn => { current = fn; };
const setBase = (context, baseURL) => { if (ON && context && baseURL) bases.set(context, baseURL); };

function bodyText(options, request) {
  const data = options.data ?? options.form ?? undefined;
  if (data === undefined) return request && typeof request.postData === 'function' ? request.postData() : null;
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
const ID_KEY = /^_?(id|uuid|guid|key|slug)$|Ids?$|_ids?$/;
const PAGING = /^(page|pages|page_?(count|size|number)|per_?page|limit|offset|total_?pages|cursor|has_?(more|next|prev)\w*|next\w*|prev\w*|is_?last\w*)$/i;
const WIRING = /(^|_)(token|secret|password|etag|hash|cursor|url|uri|href|link|__typename)$|Token$|Url$|Uri$|Href$/i;
const FORMATTED = /^https?:\/\/|^\d{4}-\d{2}-\d{2}|^\d{1,2}\/\d{1,2}\/\d{2,4}|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let seq = 0;
const wrong = v => (typeof v === 'number' ? v + 7 : typeof v === 'boolean' ? !v : `mustfail-${++seq}`);
// An id nobody has. id + 7 could be somebody's record, and a test may delete by it.
const wrongId = v => (typeof v === 'number' ? -Math.abs(v) - 7 : `mustfail-${++seq}`);

/**
 * Makes the values of a response wrong: texts, numbers and true/false. Leaves alone what would break the test for
 * another reason (links, tokens, dates, paging), and ids unless `ids` is set. Returns { json, changed }.
 */
function changeData(json, { ids = false } = {}) {
  let changed = 0;
  const visit = (value, key, depth) => {
    if (value === null || value === undefined || depth > 30) return value;
    if (Array.isArray(value)) return value.map(v => visit(v, key, depth + 1));
    if (typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k, depth + 1)]));
    if (WIRING.test(key) || PAGING.test(key) || (typeof value === 'string' && FORMATTED.test(value) && !ID_KEY.test(key))) return value;
    if (ID_KEY.test(key)) { if (!ids) return value; changed++; return wrongId(value); }
    changed++;
    return wrong(value);
  };
  return { json: visit(json, '', 0), changed };
}

/** The ids in a response, as texts, to see whether a later call uses one. */
function idsIn(json, out = new Set(), key = '', depth = 0) {
  if (json === null || json === undefined || depth > 30 || out.size > 500) return out;
  if (typeof json === 'object') { for (const [k, v] of Object.entries(json)) idsIn(v, out, Array.isArray(json) ? key : k, depth + 1); }
  else if (ID_KEY.test(key)) out.add(String(json));
  return out;
}

/** The longest list in a response with a row in it, as { path, length }, or null. */
function longestList(json, path = [], depth = 0) {
  if (json === null || typeof json !== 'object' || depth > 6) return null;
  if (Array.isArray(json)) return json.length ? { path, length: json.length } : null;
  return Object.entries(json).map(([k, v]) => longestList(v, [...path, k], depth + 1)).reduce((a, b) => (b && (!a || b.length > a.length) ? b : a), null);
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
  constructor(url, status, statusText, json) { this._apiName = 'APIResponse'; this._url = url; this._status = status; this._text = statusText; this._body = Buffer.from(JSON.stringify(json)); }
  url() { return this._url; }
  status() { return this._status; }
  statusText() { return this._text; }
  ok() { return this._status >= 200 && this._status <= 299; }
  headers() { return { 'content-type': 'application/json' }; }
  headersArray() { return [{ name: 'content-type', value: 'application/json' }]; }
  async body() { return this._body; }
  async text() { return this._body.toString('utf8'); }
  async json() { return JSON.parse(await this.text()); }
  async securityDetails() { return null; }
  async serverAddr() { return null; }
  async dispose() {}
  async _fetchLog() { return []; }
}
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
const unknownBase = url => url.startsWith(NO_BASE);

// ---- baseline and fault runs

// A URL may hold a % that starts no escape ("?q=100%"), which decodeURIComponent throws on.
const decoded = url => { try { return decodeURIComponent(url); } catch { return url; } };

/** Records the calls an API test makes. `active` says whether the test's body is running. */
function apiRecorder({ active }) {
  const seen = new Map(), ids = new Map(); // id text -> the calls whose response held it
  let order = 0;
  const handle = async (call, send) => {
    // Cleanup counts here too: an id afterEach deletes by must not be changed.
    const said = new Set(`${call.url} ${call.body || ''}`.split(/[^\w-]+/));
    const readable = decoded(call.url);
    for (const [id, keys] of ids) if (said.has(id) || (call.body || '').includes(`"${id}"`) || readable.includes(`/${id}`)) for (const k of keys) seen.get(k).idsUsed = true;
    const counts = active();
    const response = await send();
    if (!counts) return response;
    try {
      // With no known baseURL the response says where the call went.
      const url = unknownBase(call.url) ? new URL(new URL(call.url).pathname, response.url()).href : call.url;
      const key = endpointKey(call.method, url, call.body);
      const row = seen.get(key) || { key, method: call.method, url, status: response.status(), count: 0, real: 0, mocked: false,
        write: isWrite(call.method, url, call.body), auth: isAuthUrl(url), telemetry: isTelemetryUrl(url), values: 0, ids: 0, list: null, shape: null };
      row.count++; row.real++; row.last = ++order; row.inBody = row.count;
      if (response.status() >= 500) row.failed = true;
      seen.set(key, row);
      const json = response.status() < 400 ? await readJson(response) : undefined;
      if (json !== undefined) {
        row.values = Math.max(row.values, changeData(json).changed);
        const found = idsIn(json);
        row.ids = Math.max(row.ids, found.size);
        for (const id of found) { if (!ids.has(id)) ids.set(id, new Set()); ids.get(id).add(key); }
        const list = longestList(json);
        if (list && (!row.list || list.length > row.list.length)) row.list = list;
      }
    } catch {} // recording must never fail a test
    return response;
  };
  return { handle, endpoints: () => [...seen.values()] };
}

/** Applies one fault to the calls an API test makes. */
function apiFaulter(fault, { active }) {
  const stats = { applied: 0, handlerErrors: 0, afterBody: 0 };
  const isIts = call => {
    if (!unknownBase(call.url)) return endpointKey(call.method, call.url, call.body) === fault.endpoint;
    const [method, rest] = fault.endpoint.split(/ (.*)/s), { origin } = new URL(rest.split('#')[0]);
    return endpointKey(call.method, call.url, call.body) === `${method} ${NO_BASE}${rest.slice(origin.length)}`;
  };
  const handle = async (call, send) => {
    if (!active()) { stats.afterBody++; return send(); }
    if (fault.op === 'blackout') { stats.applied++; return new APIResponse(call.url, 500, 'Internal Server Error', { error: 'mustfail: simulated outage' }); }
    if (!isIts(call)) return send();
    if (fault.op === 'fail-write') { stats.applied++; return new APIResponse(call.url, 500, 'Internal Server Error', { error: 'mustfail: simulated failure' }); }
    const response = await send();
    try {
      const json = response.status() < 400 ? await readJson(response) : undefined;
      if (json === undefined) return response;
      const out = fault.op === 'empty-list' ? emptyList(json, fault.path) : changeData(json, { ids: fault.ids });
      if (!out.changed) return response;
      stats.applied++;
      return withJson(response, out.json);
    } catch { stats.handlerErrors++; return response; }
  };
  return { handle, stats };
}

module.exports = { ON, patchRequest, watchContext, setBase, setHandler, apiRecorder, apiFaulter,
  _internal: { describe, changeData, idsIn, longestList, emptyList, APIResponse, withJson } };
