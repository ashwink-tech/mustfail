'use strict';
// Mocks that no longer match the API. When one test answers a call itself (page.route, a HAR file) and another test in
// the same run lets it reach the server, the two answers can be compared: a field only the mock has, or one of another
// type, means the test may pass on data the API never sends.
//
// Works on what the baseline recorded, so it sends nothing: every real response here is one the user's own tests asked
// for. It changes no grade.
const { shortEndpoint, printable } = require('./shared');

const TYPE = { string: 'text', number: 'a number', boolean: 'true/false', array: 'a list', object: 'an object' };
const typeText = types => types.map(t => TYPE[t]).join(' or ');
const MAX_API_ONLY = 6;

/** Adds fields as the recorder wrote them (shared.js, fieldsToJson) to a merged set. */
function merge(into, f) {
  const out = into || { types: new Map(), kinds: new Map(), cut: false, n: 0 };
  for (const part of ['types', 'kinds']) for (const [path, ...items] of f[part] || []) out[part].set(path, new Set([...(out[part].get(path) || []), ...items]));
  out.cut = out.cut || !!f.cut;
  out.n += f.n;
  return out;
}

const parentOf = path => (path.endsWith('[]') ? path.slice(0, -2) : path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : path === '' ? null : '');
const childName = path => path.slice(path.lastIndexOf('.') + 1);
const known = (f, path) => [...(f.types.get(path) || [])].filter(t => t !== 'null');

/** The fields of a mock the API contradicts. One the API may simply not have shown in this run is left out. */
function differences(mock, real) {
  const out = [];
  for (const path of mock.types.keys()) {
    const mocked = known(mock, path);
    if (real.types.has(path)) {
      const api = known(real, path), other = mocked.filter(t => !api.includes(t));
      if (api.length && other.length) out.push({ path, problem: 'type', mock: other, api });
      continue;
    }
    // Only a field of an object the API did send: an empty list or a null says nothing about what it would hold. An item
    // of a list is no field.
    const parent = parentOf(path);
    if (path.endsWith('[]') || parent === null || !real.types.get(parent)?.has('object') || real.cut) continue;
    // An object used as a map ({ "USD": 83.2 }): its keys are data.
    const star = parent ? `${parent}.*` : '*';
    if (mock.types.has(star) || real.types.has(star)) continue;
    // A kind of object the API did not send in this run may well have fields of its own.
    const kinds = real.kinds.get(parent);
    if ([...(mock.kinds.get(parent) || [])].some(k => !kinds?.has(k))) continue;
    out.push({ path, problem: 'missing' });
  }
  return out;
}

/** Fields the API sent beside a missing one and no mock has: often the new name of it. */
function apiOnly(path, mocks, real) {
  const parent = parentOf(path);
  return [...real.types.keys()].filter(p => p !== '' && !p.endsWith('[]') && parentOf(p) === parent && !mocks.some(m => m.types.has(p))).map(childName).slice(0, MAX_API_ONLY);
}

/**
 * Compares the mocks in the baseline rows with the real responses in them. Null when no test mocks anything comparable.
 * { stale: [{ endpoint, key, fields, mockedIn, realIn }], matching: how many endpoints were compared and agree,
 *   uncompared: endpoints that no test called for real }
 */
function checkMocks(rows) {
  const endpoints = new Map();
  for (const row of rows) for (const e of row.traffic?.endpoints || []) {
    if (!e.fields) continue;
    const at = endpoints.get(e.key) || { real: null, realIn: new Map(), mocks: new Map() };
    endpoints.set(e.key, at);
    const test = { file: row.file, line: row.line, title: row.title };
    // The same test in another browser is the same mock.
    const id = JSON.stringify(test);
    if (e.fields.real) { at.real = merge(at.real, e.fields.real); at.realIn.set(id, test); }
    if (e.fields.mocked) { const m = at.mocks.get(id) || { test, fields: null }; m.fields = merge(m.fields, e.fields.mocked); at.mocks.set(id, m); }
  }
  const stale = [], uncompared = [];
  let matching = 0;
  for (const [key, { real, realIn, mocks }] of endpoints) {
    if (!mocks.size) continue;
    if (!real) { uncompared.push(shortEndpoint(key)); continue; }
    const found = new Map(), mockedIn = [];
    for (const { test, fields } of mocks.values()) {
      const diffs = differences(fields, real);
      if (!diffs.length) continue;
      mockedIn.push(test);
      for (const d of diffs) {
        const id = `${d.problem} ${d.path}`, was = found.get(id);
        if (was) { was.mocks.push(fields); if (d.mock) was.d.mock = [...new Set([...was.d.mock, ...d.mock])]; }
        else found.set(id, { d, mocks: [fields] });
      }
    }
    if (!found.size) { matching++; continue; }
    const list = [...found.values()].map(({ d, mocks: having }) => {
      const names = d.problem === 'missing' ? apiOnly(d.path, having, real) : [];
      return names.length ? { ...d, apiOnly: names } : d;
    });
    stale.push({ endpoint: shortEndpoint(key), key, fields: list, mockedIn, realIn: [...realIn.values()] });
  }
  return stale.length || uncompared.length || matching ? { stale, matching, uncompared: [...new Set(uncompared)] } : null;
}

const clean = s => printable(s).replace(/`/g, "'").slice(0, 120);
const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;

/** One difference as a sentence. */
function fieldLine(f) {
  const name = f.path ? `\`${clean(f.path)}\`` : 'The whole response';
  if (f.problem === 'type') return `${name} is ${typeText(f.mock)} in the mock and ${typeText(f.api)} in the API's response.`;
  return `${name} is in the mock, but in no response the API sent.${f.apiOnly ? ` The API sent ${f.apiOnly.map(x => `\`${clean(x)}\``).join(', ')} there, which the mock lacks.` : ''}`;
}

/** What could not be checked, or null. */
function uncomparedLine({ uncompared }) {
  if (!uncompared.length) return null;
  return `Mocks not checked, because no test in this run calls the real API there: ${uncompared.slice(0, 5).map(clean).join(', ')}${uncompared.length > 5 ? ` and ${uncompared.length - 5} more` : ''}.`;
}

/** The lines for the console. */
function mockLines(mocks) {
  if (!mocks) return [];
  const out = [];
  if (mocks.stale.length) out.push('STALE MOCKS — A mock does not match what the API sent in this run (grades do not change)');
  for (const s of mocks.stale) {
    out.push(`  ${clean(s.endpoint)}`, ...s.fields.map(f => `      ${fieldLine(f)}`));
    for (const t of s.mockedIn.slice(0, 5)) out.push(`      mocked in ${clean(t.file)}:${t.line}  ${clean(t.title)}`);
    if (s.mockedIn.length > 5) out.push(`      and in ${s.mockedIn.length - 5} more`);
    const [first, ...others] = s.realIn;
    out.push(`      called for real in ${clean(first.file)}:${first.line}  ${clean(first.title)}${others.length ? `, and ${n(others.length, 'other test')}` : ''}`);
  }
  if (mocks.matching) out.push(`${n(mocks.matching, 'mocked endpoint')} checked against the real API: no difference found.`);
  const rest = uncomparedLine(mocks);
  if (rest) out.push(rest);
  return [...out, ''];
}

module.exports = { checkMocks, mockLines, fieldLine, uncomparedLine };
