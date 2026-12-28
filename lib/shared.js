'use strict';
const { setCorrections, callKind, fieldKind } = require('./corrections');

const SEP = ' › ';

/** Text from a test or a page, safe to print: without the codes that colour a terminal, move its cursor or fake a link. */
const printable = s => String(s ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
  .replace(/[\t\r\n]+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');

/**
 * An error a page threw and nothing caught, as one line. Null for the browser's own ResizeObserver notice, which
 * reaches pages as an error and means nothing broke.
 */
function pageErrorLine(error) {
  const name = (error && error.name) || '', message = String((error && error.message) ?? error ?? '');
  const line = printable(message.split('\n')[0]).trim();
  if (!line || /^(Uncaught )?(Error: )?ResizeObserver loop/.test(line)) return null;
  return (name && name !== 'Error' && !line.includes(name) ? `${name}: ${line}` : line).slice(0, 200);
}

// The Playwright tag for a test of what the app does in an outage: it is not run with every API call failing.
const OUTAGE_TAG = '@survives-outage';
function testKey(projectName, titlePath) {
  return [projectName || '', ...titlePath].join(SEP);
}

const ID_SEGMENT = /\/(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24})(?=\/|$)/gi;
// GraphQL is recognised by its request body, not its path: many servers (Apollo among them)
// answer on "/" or another custom path. Handles batched and persisted-query requests.
// Without its text (a persisted query), an operation is known by its name only: a write when the first word is one of
// these. The whole word: SettingsPage is not "set", AddressList not "add", CancelledOrders not "cancel".
const WRITE_WORD = /^(create|update|delete|remove|add|set|save|archive|unarchive|publish|unpublish|upsert|insert|assign|unassign|invite|send|submit|toggle|enable|disable|deploy|import|upload|duplicate|rename|move|reset|revoke|approve|reject|cancel|mark)$/i;
const words = name => name.split(/[^A-Za-z0-9]+/).flatMap(w => w.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)).filter(Boolean);
function graphqlInfo(url, postData) {
  if (!postData) return null;
  let body;
  try { body = JSON.parse(postData); } catch { return null; }
  const op = Array.isArray(body) ? body[0] : body;
  if (!op || typeof op !== 'object') return null;
  const query = typeof op.query === 'string' ? op.query.trim() : '';
  const persisted = !!(op.extensions && op.extensions.persistedQuery);
  if (!query && !persisted && typeof op.operationName !== 'string') return null;
  if (query && !/^(query|mutation|subscription|fragment|\{)/.test(query.replace(/^#.*\n/gm, '').trim())) return null;
  const nameFromQuery = (/^(?:query|mutation|subscription)\s+(\w+)/.exec(query) || [])[1];
  const name = op.operationName || nameFromQuery || '(anonymous)';
  const readName = /^(is|has|can|get|list|fetch|check|validate|search|find|count|lookup)[A-Z_]/.test(name);
  const write = !readName && (query ? /^mutation\b/.test(query) : WRITE_WORD.test(words(name)[0] || ''));
  return { name, write, batch: Array.isArray(body) ? body.length : 1 };
}
// Generated ids that are not numbers or UUIDs (cuid, nanoid, ULID: "afx9rllvwj5apmc19ckfe5eu"): one path
// segment of 16+ letters and digits with at least three digits. They differ every run, and an endpoint
// whose key changes between baseline and fault run would never be faulted.
const OPAQUE_ID = /\/(?=[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}(?=\/|$)/g;
function endpointKey(method, url, postData) {
  const u = new URL(url);
  // Timestamps baked into paths (upload keys, generated names) differ every run: fold them too.
  const base = `${method} ${u.origin}${u.pathname.replace(ID_SEGMENT, '/:id').replace(OPAQUE_ID, '/:id').replace(/\d{10,}/g, ':n')}`;
  const gql = graphqlInfo(url, postData);
  return gql ? `${base}#${gql.name}` : base;
}
/** What the user said this call is (corrections.js), if anything. */
const kindOf = (method, url, gql) => callKind(method, new URL(url).pathname, gql ? gql.name : undefined);
/** The page an error came from, with the ids in its path folded like an endpoint's. A router that keeps its path after
 * the # keeps it here. The query is left out: it says what was searched for, not which page it is. */
function pagePath(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    const route = /^#!?\//.test(u.hash) ? u.hash.split('?')[0] : '';
    return printable(`${u.pathname}${route}`.replace(ID_SEGMENT, '/:id').replace(OPAQUE_ID, '/:id')).slice(0, 200);
  } catch { return null; }
}
function isWrite(method, url, postData) {
  const gql = graphqlInfo(url, postData), kind = kindOf(method, url, gql);
  if (kind === 'save' || kind === 'read') return kind === 'save';
  if (gql) return gql.write;
  return !['GET', 'HEAD', 'OPTIONS'].includes(method);
}

const AUTH = /\/(login|logout|signin|sign-in|signout|sign-out|token|oauth2?|auth|authorize|session|sessions|sso|saml|refresh|me)(\/|$|\?)/i;
const TELEMETRY = /(google-analytics|googletagmanager|segment\.(io|com)|sentry\.io|ingest\.sentry|datadoghq|browser-intake|hotjar|mixpanel|amplitude|fullstory|newrelic|nr-data\.net|intercom|clarity\.ms|posthog|logrocket|bugsnag|rollbar|launchdarkly|pusher)/i;
/** Whether a call signs in or out, or renews a session. Those are never made to fail: every test would stop there. */
function isSignIn(method, url, postData) {
  const kind = kindOf(method, url, graphqlInfo(url, postData));
  return kind ? kind === 'login' : AUTH.test(new URL(url).pathname);
}
const isTelemetryUrl = url => TELEMETRY.test(url);

// Collects scalar leaves (with their values) and non-empty lists from a JSON response.
// Leaves are later matched against the text the test's assertions checked.
const SKIP_KEY = /^(__typename|etag|token|cursor|createdAt|updatedAt|created_at|updated_at|timestamp)$/;

// The name of a field that points at a record. APIs write bookingId, booking_id, bookingID and bookingid. A changed id is
// the one mistake that can reach another record (a test deletes by it), so a name ending in "id" counts as one unless its
// last word is listed here. Whole words only: "mediaid" and "intervalid" end like "paid" and "valid", and are ids.
const DATA_WORD = /^((un|pre|re|over|under|post|amount|total|deposit|is|fee|tax|balance|price|sum|net|gross|fully)?paid|(is|in)?valid|a?void|aid|raid|grid|hybrid|solid|rapid|liquid|fluid|covid|android|acid|humid|rigid|vivid|pyramid|bid|kid)s?$/;
const lastWord = name => name.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/).pop().toLowerCase();
const isIdName = name => typeof name === 'string' && fieldKind(name) !== 'value' && /ids?$/i.test(name) && !DATA_WORD.test(lastWord(name));

// Names a record can go by without being an id: an order number, a stock code, or a field the user says is one. A page or a cleanup may delete by one, also
// where the baseline does not show it (in afterAll, or in a later test of a serial group).
const RECORD_WORD = /^(number|num|no|nr|code|ref|reference|serial|sku)$|^(order|invoice|booking|ticket|account|customer)(number|no|code|ref)$/;
const namesRecord = key => (fieldKind(key) ? fieldKind(key) === 'id' : RECORD_WORD.test(lastWord(String(key))));

/** A number no record has, to put in place of one that names a record: 21 + 7 could be somebody's, and a test may delete
 * by it. It fits in 32 bits, and does not contain the right number: toContainText('10') would still find it in 1000000017. */
function nobodys(v) {
  if (v < 0 || v >= 1e8) return v >= 0 && v < 1e9 ? v + 1_000_000_007 : -Math.abs(v) - 7;
  const all = [1_000_000_007, 2_000_000_007, 1_333_333_333, 1_777_777_777].map(n => n + v);
  return all.find(n => !String(n).includes(String(v))) || all[0];
}

/** How much to add to each of these numbers so that no wrong one equals a right one: in 1, 2, ... 20, the number 8 + 7 is
 * another row's, and a test that looks for 15 would still find it. The smallest that does, from 7 up: one time in
 * milliseconds must not turn a count into a number a test would loop over for hours. */
function wrongShift(numbers) {
  const all = new Set(numbers);
  let tries = 1e6;
  const taken = shift => { for (const n of all) if (--tries < 0 || all.has(n + shift)) return true; return false; };
  for (let shift = 7; tries > 0; shift++) if (!taken(shift)) return shift;
  return numbers.reduce((a, b) => Math.max(a, b)) - numbers.reduce((a, b) => Math.min(a, b)) + 7;
}
const MAX_LEAVES = 300;
// Rows past the first five keep only the fields that name them, so a row far down a long list (every
// row other tests left in a shared database, or the one this test just added at the end) can still be
// linked to the assertion that names it. Their own budget: they never crowd out the first rows' fields.
const NAME_KEY = /^(name|title|label|displayName|subject|heading|email|fullName|username)$/i;
const MAX_TAIL_ROWS = 400, MAX_TAIL_LEAVES = 400;
function shapeOf(json) {
  const leaves = [];
  const arrays = [];
  const tail = [];
  const walk = (v, path, depth) => {
    if (depth > 8 || v == null || leaves.length >= MAX_LEAVES) return;
    if (Array.isArray(v)) {
      if (v.length) arrays.push({ path, length: v.length });
      v.slice(0, 5).forEach((item, i) => walk(item, [...path, i], depth + 1));
      for (let i = 5; i < v.length && tail.length < MAX_TAIL_ROWS; i++) {
        if (v[i] && typeof v[i] === 'object' && !Array.isArray(v[i])) tail.push({ row: v[i], path: [...path, i] });
      }
      return;
    }
    if (typeof v === 'object') {
      for (const k of Object.keys(v)) walk(v[k], [...path, k], depth + 1);
      return;
    }
    const key = path[path.length - 1];
    if (typeof key === 'string' && ((SKIP_KEY.test(key) && fieldKind(key) !== 'value') || (typeof v !== 'boolean' && isIdName(key)))) return;
    if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length && v.length < 200)) {
      leaves.push({ path, value: typeof v === 'string' ? v : v, type: typeof v });
    }
  };
  walk(json, [], 0);
  let n = 0;
  for (const { row, path } of tail) {
    for (const [k, v] of Object.entries(row)) {
      if (n >= MAX_TAIL_LEAVES) break;
      if (NAME_KEY.test(k) && typeof v === 'string' && v.trim().length >= 2 && v.length < 200) { leaves.push({ path: [...path, k], value: v, type: 'string' }); n++; }
    }
  }
  return { leaves, arrays };
}

// Combines what two responses of the same endpoint held. A test that creates a row sees the list
// before the row exists and again after: only the later response contains the row's values.
const MAX_MERGED_LEAVES = 600;
// keepLate: merging two separate runs, where a value new in the second run is not "created" unless it
// was already late within its own run.
function mergeShapes(a, b, { keepLate = false } = {}) {
  if (!a) return b;
  if (!b) return a;
  const key = l => JSON.stringify(l.path) + '\u0000' + JSON.stringify(l.value);
  const seen = new Set(a.leaves.map(key));
  // A text is new when no row held it before: a row added above moves the others, which are not new.
  const texts = new Set(a.leaves.filter(l => typeof l.value === 'string').map(l => l.value));
  const leaves = a.leaves.slice();
  for (const l of b.leaves) {
    // Rows an assertion read (responses.js) are few, and the reason the response was kept.
    if (leaves.length >= MAX_MERGED_LEAVES && !l.far) continue;
    if (!seen.has(key(l))) { seen.add(key(l)); leaves.push(keepLate || texts.has(l.value) ? { ...l } : { ...l, late: true }); }
  }
  const arrays = a.arrays.map(x => ({ ...x }));
  const byPath = new Map(arrays.map(x => [JSON.stringify(x.path), x]));
  for (const x of b.arrays) {
    const cur = byPath.get(JSON.stringify(x.path));
    if (!cur) { const c = { ...x }; arrays.push(c); byPath.set(JSON.stringify(x.path), c); }
    else if (x.length > cur.length) cur.length = x.length;
  }
  return { leaves, arrays };
}

// Which fields a response has and the type of each, with no values: what the stale mock check compares (mocks.js). Unlike
// shapeOf it keeps ids, nulls and long texts, and reads every row: a field left out here would look like one the API never
// sends. A path reads `items[].price`; the whole response is ''.
const MAX_FIELDS = 1500;
const typeName = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
// A key that is data, not a field's name: a record's id, a date, a currency or a locale in { "USD": 83.2 }. Kept as '*'.
const isDataKey = k => !/^[\p{L}_$][\p{L}\p{N}_$-]*$/u.test(k) || /\d{4}/.test(k) || /^[A-Z]{2,3}$|^[a-z]{2}[-_][A-Z]{2}$/.test(k)
  || (k.length >= 16 && (k.match(/\d/g) || []).length >= 3);
// Which kind of object a mixed list holds: an image has other fields than a video.
const KIND_KEY = /^(__typename|type|kind)$/;
function addTo(map, path, item) {
  const set = map.get(path);
  if (set) set.add(item);
  else if (map.size >= MAX_FIELDS) return false;
  else map.set(path, new Set([item]));
  return true;
}
/** Adds one response to `into` (or starts it): { types: path -> types, kinds: path -> kinds of object, cut, n }. */
function addFields(into, json) {
  const f = into || { types: new Map(), kinds: new Map(), cut: false, n: 0 };
  const walk = (v, path, depth) => {
    if (depth > 12 || !addTo(f.types, path, typeName(v))) { f.cut = true; return; }
    if (Array.isArray(v)) { for (const item of v) walk(item, `${path}[]`, depth + 1); return; }
    if (v === null || typeof v !== 'object') return;
    for (const [k, value] of Object.entries(v)) {
      if (KIND_KEY.test(k) && typeof value === 'string') addTo(f.kinds, path, value.slice(0, 60));
      if (k !== '__typename') walk(value, `${path && `${path}.`}${isDataKey(k) ? '*' : k}`, depth + 1);
    }
  };
  walk(json, '', 0);
  f.n++;
  return f;
}
const fieldsToJson = f => ({ n: f.n, ...(f.cut ? { cut: true } : {}), types: [...f.types].map(([p, t]) => [p, ...t]), ...(f.kinds.size ? { kinds: [...f.kinds].map(([p, k]) => [p, ...k]) } : {}) });

/** False when two responses of one endpoint need not have the same fields: a call whose name says nothing about what it
 * asked for (GraphQL with no name, several in one request, JSON-RPC), or a GraphQL answer that is an error. */
function hasFixedFields(url, postData, json) {
  if (json && typeof json === 'object' && 'jsonrpc' in json) return false;
  if (/[?&]operationName=/.test(url)) return false; // GraphQL by GET: every operation has the same endpoint key
  const gql = graphqlInfo(url, postData);
  return !gql || (gql.name !== '(anonymous)' && gql.batch === 1 && !Array.isArray(json) && !json?.errors);
}

// True when a response value is visible inside text an assertion checked.
function appearsIn(value, text) {
  if (!text) return false;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return false;
    const forms = Number.isInteger(value) ? [String(value)] : [String(value), value.toFixed(2)];
    // A standalone number: not a digit inside an ID, a hash or a word ("6af5fbb1e8" holds no 1).
    return forms.some(f => new RegExp(`(^|[^\\w.])${f.replace('.', '\\.')}(?![\\w])`).test(text));
  }
  if (typeof value === 'string') {
    // A whole word or phrase, not letters inside a longer word ("read" is not in "spreadsheet").
    const v = value.trim();
    if (v.length < 4) return false;
    const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'u').test(text);
  }
  return false;
}

/** The method, path and GraphQL operation in an endpoint key. */
function partsOf(key) {
  const [method, rest = ''] = String(key || '').split(' '), [address, operation] = rest.split('#');
  let path = address; try { path = new URL(address).pathname; } catch {}
  return { method, path, operation };
}

// A write that saves something (create, update, delete), as opposed to a call that merely travels as a
// POST (search, validate, generate a slug, refresh a token).
// GraphQL: the operation name holds a saving verb. REST: PUT, PATCH and DELETE always save; a POST saves
// when its path holds a saving verb (/roles/batch-delete, /actions/publish) or, passed in as `status`,
// the server answered 201 Created in the baseline (POST /tasks, the usual REST create).
// Words are matched whole: "settings" is not "set", "assets" is not "set", "address" is not "add".
const PERSIST_WORD = /^(create|update|delete|remove|save|upsert|add|set|publish|submit)(s|d|ed)?$/i;
function isPersistingWrite(endpoint, status) {
  const [method, rest = ''] = String(endpoint || '').split(' ');
  const { path, operation } = partsOf(endpoint), kind = callKind(method, path, operation);
  if (kind) return kind === 'save';
  if (rest.includes('#')) return words(rest.split('#')[1]).some(w => PERSIST_WORD.test(w));
  if (/^(PUT|PATCH|DELETE)$/.test(method)) return true;
  if (method !== 'POST') return false;
  if (status === 201) return true;
  let pathname = rest; try { pathname = new URL(rest).pathname; } catch {}
  return words(pathname).some(w => PERSIST_WORD.test(w));
}
/** Whether a recorded call saved something: by its shape, or because the baseline saw the record it made (responses.js). */
const savesData = e => !!e.saved || isPersistingWrite(e.key, e.status);

// An endpoint key as a person reads it: 'POST /api/tasks', or 'GraphQL CreateTask'.
const shortEndpoint = key => {
  const [method, rest = ''] = key.split(' ');
  if (rest.includes('#')) return `GraphQL ${rest.split('#')[1]}`;
  try { return `${method} ${new URL(rest).pathname}`; } catch { return key; }
};

const pathLabel = path => path.reduce((s, p) => typeof p === 'number' || p === '*' ? `${s}[${p}]` : (s ? `${s}.${p}` : p), '');

module.exports = { printable, pageErrorLine, pagePath, OUTAGE_TAG, testKey, endpointKey, isWrite, graphqlInfo, isSignIn, partsOf, setCorrections, fieldKind, isTelemetryUrl, shapeOf, mergeShapes, addFields, fieldsToJson, hasFixedFields, appearsIn, pathLabel, shortEndpoint, isPersistingWrite, isIdName, namesRecord, nobodys, wrongShift, SKIP_KEY, savesData, SEP };
