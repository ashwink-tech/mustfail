'use strict';
// Two things a response's shape (shapeOf) leaves out, worked out while a baseline test records: values in rows far down
// a long list, and which calls saved a record although neither their name nor their status says so.
const { appearsIn, isIdName, fieldKind, SKIP_KEY } = require('./shared');

const FIRST_ROWS = 5; // shapeOf keeps every field of these
const MAX_ROWS = 10_000, MAX_KEPT = 60, SHORT_TEXT = 200;

/** The lists of a response that go on after their first rows, outside any row of another list. */
function longLists(json) {
  const out = [];
  const walk = (v, path) => {
    if (!v || typeof v !== 'object' || path.length > 8) return;
    if (Array.isArray(v)) { if (v.length > FIRST_ROWS) out.push({ path, rows: v.slice(0, MAX_ROWS) }); return; }
    for (const k of Object.keys(v)) walk(v[k], [...path, k]);
  };
  walk(json, []);
  return out;
}

// A row's own fields, and those of objects in it (customer.name), not of lists in it.
function fieldsOf(row, path = [], out = []) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || path.length > 3) return out;
  for (const [k, value] of Object.entries(row)) {
    if (value && typeof value === 'object') fieldsOf(value, [...path, k], out);
    else if ((!SKIP_KEY.test(k) || fieldKind(k) === 'value') && !isIdName(k)) out.push({ path: [...path, k], value });
  }
  return out;
}
const wordsIn = text => String(text).match(/[\p{L}\p{N}]+/gu) || [];
const quoted = loc => [...String(loc || '').matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(m => m[1].replace(/\\(['\\])/g, '$1'));

/**
 * The fields of rows past the first five that a test's assertions read. A row counts when an assertion's text or locator
 * holds a text only that row of the list has (an invoice number, a customer), so that a common word in one of hundreds
 * of rows is no link. Of that row, the texts and decimals the same assertion read are kept too. Whole numbers are not:
 * among hundreds of rows they match by accident, and one can name a record that a page then deletes by.
 */
function farLeaves(lists, asserted) {
  const checks = new Map();
  for (const a of asserted) {
    if (a.k === 'request' || a.k === 'count' || a.k === 'state') continue;
    const text = a.t.trim().length <= SHORT_TEXT ? a.t : '';
    const names = [text, ...quoted(a.loc)].filter(Boolean);
    if (names.length) checks.set(names.join('\u0000'), { text, names });
  }
  if (!checks.size) return [];
  // Most values are ruled out by their first word, before any text is searched.
  const known = new Set([...checks.values()].flatMap(c => c.names.flatMap(wordsIn)));
  const kept = [];
  for (const { path, rows } of lists) {
    const all = rows.map(r => (r && typeof r === 'object' && !Array.isArray(r) ? fieldsOf(r) : []));
    const times = new Map();
    const id = f => `${f.path.join('.')}\u0000${f.value}`;
    for (const fields of all) for (const f of fields) if (typeof f.value === 'string') times.set(id(f), (times.get(id(f)) || 0) + 1);
    for (let i = FIRST_ROWS; i < all.length && kept.length < MAX_KEPT; i++) {
      const own = all[i].filter(f => typeof f.value === 'string' && f.value.length < 200 && known.has(wordsIn(f.value)[0]) && times.get(id(f)) === 1);
      if (!own.length) continue;
      const read = new Set();
      for (const c of checks.values()) {
        const named = own.filter(f => c.names.some(n => appearsIn(f.value, n)));
        if (!named.length) continue;
        for (const f of named) read.add(f);
        for (const f of all[i]) {
          if ((typeof f.value === 'string' ? f.value.length < 200 : typeof f.value === 'number' && !Number.isInteger(f.value)) && appearsIn(f.value, c.text)) read.add(f);
        }
      }
      for (const f of read) kept.push({ path: [...path, i, ...f.path], value: f.value, type: typeof f.value, far: true });
    }
  }
  return kept;
}

/** Adds them to a response's shape, except those shapeOf already kept (it keeps the names of rows further down). */
function addFarRows(shape, lists, asserted) {
  const have = new Set(shape.leaves.map(l => JSON.stringify(l.path)));
  const more = farLeaves(lists, asserted).filter(l => !have.has(JSON.stringify(l.path)));
  return more.length ? { ...shape, leaves: [...shape.leaves, ...more] } : shape;
}

const ID_KEY = /^(_?id|uuid|guid)$/i;
const isId = v => (typeof v === 'number' && Number.isInteger(v)) || (typeof v === 'string' && v.length > 0 && v.length < 100);
/** The ids of the one record a call answered with: { id } or { data: { order: { id } } }, or its only field named like an
 * id ({ orderId }). Not those in a list: a search answers with one. */
function recordIds(json) {
  const exact = [], named = [];
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || depth > 3) return;
    for (const [k, x] of Object.entries(v)) {
      if (x && typeof x === 'object') { if (!exact.length) walk(x, depth + 1); }
      else if (isId(x) && ID_KEY.test(k)) exact.push(String(x));
      else if (isId(x) && isIdName(k)) named.push(String(x));
    }
  };
  walk(json, 0);
  return exact.length ? exact.slice(0, 1) : named.length === 1 ? named : [];
}
/** The ids of the rows of every list in a response, each with the place of its list: two lists can both hold a 5. */
function rowIds(json) {
  const out = new Set();
  const walk = (v, path, depth) => {
    if (!v || typeof v !== 'object' || depth > 6) return;
    if (Array.isArray(v)) {
      for (const row of v.slice(0, MAX_ROWS)) if (row && typeof row === 'object') for (const [k, x] of Object.entries(row)) if (ID_KEY.test(k) && isId(x)) out.add(`${path}\u0000${x}`);
      return;
    }
    for (const k of Object.keys(v)) walk(v[k], `${path}.${k}`, depth + 1);
  };
  walk(json, '', 0);
  return out;
}

// A call named like a question saved nothing, whatever it answered with.
const ASKS = /^(get|find|search|lookup|query|list|fetch|check|validate|verify|preview|estimate|count)$/i;
const asks = key => key.replace(/^\S+ \w+:\/\/[^/]+/, '').split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).some(w => ASKS.test(w));

/** The texts in the rows of every list in a response, each with the place of its list. */
function rowTexts(json) {
  const out = new Set();
  const walk = (v, path, inRow, depth) => {
    if (depth > 8) return;
    if (typeof v === 'string') { if (inRow && v.length < 200) out.add(`${path}\u0000${v.trim()}`); return; }
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) for (const row of v.slice(0, MAX_ROWS)) walk(row, path, true, depth + 1);
    else for (const k of Object.keys(v)) walk(v[k], inRow ? path : `${path}.${k}`, inRow, depth + 1);
  };
  walk(json, '', false, 0);
  return out;
}
/** The texts a write sent, long enough to tell a record by. Of GraphQL its variables: the query is code. */
function sentTexts(body) {
  let json; try { json = JSON.parse(body); } catch { return []; }
  const out = new Set();
  const walk = (v, depth) => {
    if (typeof v === 'string') { if (v.trim().length >= 4 && v.length < 200) out.add(v.trim()); }
    else if (v && typeof v === 'object' && depth < 6) for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(json && json.variables ? json.variables : json, 0);
  return [...out];
}

/**
 * Finds the calls that saved a record by what happened: a list read before the call and again after it holds, only the
 * second time, the id the call answered with, or a text that this call alone had sent. The second covers a save that
 * answers without the record, and a page that never reads the answer (the browser then does not keep it).
 */
function saveFinder() {
  const reads = [], writes = [];
  // found(): the calls that did, each with what showed it. A look-up can answer with a record that another test made just
  // then, so an id counts only when both baseline runs saw it (plan.js). With null, a call that a list shows saved nothing.
  return {
    // `at` is the order the responses arrived in; `request` is the same for the same URL and body only.
    read(at, request, json) { reads.push({ at, request, ids: rowIds(json), texts: rowTexts(json), own: recordIds(json) }); },
    write(at, key, body) { const w = { at, key, texts: sentTexts(body), ids: [] }; writes.push(w); return json => { w.ids = recordIds(json); }; },
    found() {
      const saved = new Map();
      const holds = (set, value) => [...set].filter(x => x.endsWith(`\u0000${value}`));
      for (const w of writes) {
        if (saved.get(w.key) || asks(w.key)) continue;
        const before = reads.filter(r => r.at < w.at);
        const appeared = (field, value) => reads.some(r => {
          const same = r.at > w.at ? before.filter(b => b.request === r.request) : [];
          return same.length > 0 && holds(r[field], value).some(x => !same.some(b => b[field].has(x)));
        });
        const [id] = w.ids;
        // The first call that answered with the id made it; one after that (a look-up, an update) did not. A small number
        // can be another record's id in another list, so there only the same list counts as seen before.
        const byId = id !== undefined && !writes.some(o => o.at < w.at && o.ids.includes(id))
          && (/^\d+$/.test(id) || !before.some(r => r.own.includes(id) || holds(r.ids, id).length)) && appeared('ids', id);
        // Two calls that sent the same text (a check of a name, then the save) leave it open which one saved it.
        const byText = () => id === undefined && w.texts.some(t => !writes.some(o => o.key !== w.key && o.texts.includes(t)) && appeared('texts', t));
        if (byId || byText()) saved.set(w.key, byId ? 'id' : 'text');
        // The same list, read before and after, never held what this call sent.
        else if (id === undefined && w.texts.length && reads.some(r => r.at > w.at && before.some(b => b.request === r.request)) && !w.texts.some(t => reads.some(r => holds(r.texts, t).length))) saved.set(w.key, null);
      }
      return saved;
    },
  };
}

module.exports = { longLists, addFarRows, saveFinder, _internal: { recordIds, asks } };
