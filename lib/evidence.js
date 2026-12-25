'use strict';
// What a fix suggestion is built from. Runs in the planner, where each test's responses, assertions and page texts are
// at hand, and keeps only what suggest.js needs later, so plan.json stays small.
const { appearsIn } = require('./shared');

// Assertions that only check an element is there. Same locator, value matcher: the cheapest fix there is.
const PRESENCE = /^(toBeVisible|toBeAttached|toBeInViewport)$/;
const VALUE_CHECK = /^(toHaveText|toContainText|toHaveValue|toHaveValues|toHaveAttribute|toHaveAccessibleName|toHaveTitle|toHaveJSProperty|toHaveCount)$/;
// Objects that hold the signed-in user or the account: true on every page, so not the test's data.
const SHELL_KEY = /^(viewer|me|user|currentUser|loggedInUser|profile|account|session|tenant|organization|org)$/i;
// Who made or changed a row (createdBy.fullName, updatedBy, owner): in a test environment that is
// the signed-in user on every row, so a partial match proves nothing. Only an exact match counts.
const AUDIT_KEY = /^((created|updated|modified|deleted|last(Modified|Updated)?|published)(By|At)?(User)?(Id)?|createdBy\w*|updatedBy\w*|owner|author|creator|modifier)$/i;
// In a save's response, only the fields that name the record identify what the test made.
const IDENTITY_FIELD = /^(name|title|label|displayName|subject|heading|description|text|value)$/i;
// Machine values: UUIDs, long hex or unbroken base64-style tokens. A stamped name like
// "Updated-1796488850694" has a word and a dash, so it is not one.
const MACHINE_VALUE = /^[0-9a-f]{8}-[0-9a-f]{4}-|^[0-9a-f]{16,}$|^[A-Za-z0-9_+/=]{20,}$|^\d{4}-\d\d-\d\dT/i;
// GraphQL operations and REST paths that serve the app's own configuration (menus, dropdown options,
// enums): their labels are UI text, not the test's data.
const CONFIG_OP = /(Config|Configuration|Dropdown|Menu|Enum|Options|Settings|Features?|Flags?|Permissions?|Metadata|Schema)/;
// GraphQL operations that read the signed-in user (UserProfile, Viewer, Me, CurrentUser).
const SHELL_OP = /^(User|UserProfile|Profile|Viewer|Me|CurrentUser|Session|Account|Tenant|Organization|Org)(Get|Query|Details|Info)?$/i;
const SHELL_PATH = /\/(user|users|me|profile|account|accounts|session|notifications?|settings|config|features?|flags?|permissions?|menu|nav)(\/|$)/i;
// The app's own catalogue: licence and plan, role and type definitions, versions, translations, and any
// static .json file. Their labels are true for every test; a value the test created there still counts.
const CONFIG_PATH = /\/(licen[cs]es?|roles?|types?|versions?|locales?|i18n|translations?|schemas?|[\w-]*settings|[\w-]*config[\w-]*)(\/|$)|\.json$/i;
// Parents whose labels are the app's vocabulary: role and permission names ('Owner', 'Editor').
const CONFIG_KEY = /^(\w*Roles?|roles?|scopes?|permissions?)$/;
// An id the app or a test helper generated (nanoid, base62: '1CNIcaZgPDGl2XVfos9Zg'): mixed case and
// digits in one long run. It differs on every fresh database even when two runs here shared one.
const randomToken = v => String(v).split(/[^A-Za-z0-9]+/).some(w => w.length >= 12 && /[a-z]/.test(w) && /[A-Z]/.test(w) && /\d/.test(w)
  // camelCase words ('userProfileSection2') never put two capitals, or a capital and a digit, side by side.
  && /[A-Z]{2}|\d[A-Z]|[A-Z]\d/.test(w));
// A lone lowercase word ('credential', 'active') is a code: inside a longer text it matches by accident.
const codeWord = v => typeof v === 'string' && /^[a-z][a-z0-9_.:-]*$/.test(v.trim());
const fits = (v, text, form) => !codeWord(v) || String(text).trim() === form;


// The text form of a response value as the page shows it, when the shown text holds it.
function shownForm(value, text) {
  if (typeof value === 'string') return appearsIn(value, text) ? value.trim() : null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Small whole numbers (a quantity, a count of 2) match by accident far too often.
    if (Number.isInteger(value) && Math.abs(value) < 10) return null;
    // "42.00" before "42": a price shown with cents should be checked with them.
    for (const f of [value.toFixed(2), String(value)]) {
      if (new RegExp(`(^|[^\\w.])${f.replace(/[.+-]/g, '\\$&')}(?![\\w])`).test(text)) return f;
    }
  }
  return null;
}

// Response fields worth asserting on, best first: the test's own endpoints (read by the fewest tests),
// values inside list rows, text before numbers.
function candidateLeaves(endpoints, usage) {
  const out = [];
  // Values the page had before the test acted: a save that returns one of them updated an existing row.
  const before = new Set();
  for (const e of endpoints) if (!e.write && e.shape) for (const l of e.shape.leaves || []) if (!l.late && typeof l.value === 'string') before.add(l.value);
  for (const e of endpoints) {
    // A save's own response holds the row it made, as the server returned it: that is the test's data.
    const shape = e.write ? e.writeShape : e.shape;
    if (e.telemetry || e.auth || (e.mocked && !e.real) || !shape) continue;
    let p = ''; try { p = new URL(e.url || e.key.split(' ')[1]).pathname; } catch {}
    const op = (e.key.split('#')[1] || '');
    const shell = !e.write && (SHELL_PATH.test(p) || CONFIG_PATH.test(p) || CONFIG_OP.test(op) || SHELL_OP.test(op) || /\/(config|configuration|options|enums?|menus?|metadata)(\/|$)/i.test(p));
    for (const l of shape.leaves || []) {
      if (typeof l.value !== 'string' && typeof l.value !== 'number') continue;
      if (typeof l.value === 'string' && l.value.trim().length < 4) continue;
      const field = String(l.path[l.path.length - 1] ?? '');
      const inRow = l.path.some(x => typeof x === 'number');
      const audit = l.path.some(k => typeof k === 'string' && AUDIT_KEY.test(k));
      // Among values the test made, a stamped name (Project-1765..., from Date.now()) is the row's identity;
      // a type or status ("Text", "Active") is shared by many rows.
      const stamped = typeof l.value === 'string' && /\d{3,}/.test(l.value) ? -5 : 0;
      const named = /^(name|title|label|displayName)$/i.test(field) ? -1 : 0;
      // A value that first arrived after the test acted (the row it just added) is what its check should
      // look at, so it goes first.
      if (typeof l.value === 'string' && MACHINE_VALUE.test(l.value.trim())) continue;
      // From a save's response, only a field that names the record (or a stamped value) is the test's own.
      if (e.write && (typeof l.value !== 'string' || !(IDENTITY_FIELD.test(field) || /\d{3,}/.test(l.value)) || audit)) continue;
      const created = typeof l.value === 'string' && (e.write || !!l.late) && !before.has(l.value);
      const isShell = !created && (shell || l.path.slice(0, -1).some(k => typeof k === 'string' && (SHELL_KEY.test(k) || CONFIG_KEY.test(k))));
      const rank = (isShell ? 1e6 : 0) + (usage.get(e.key) || 0) * 10 + (inRow ? 0 : 2) + (typeof l.value === 'number' ? 1 : 0)
        - (created ? 1e4 : 0) + (created ? stamped + named : 0) + (audit ? 1e5 : 0);
      out.push({ endpoint: e.key, path: l.path.map(x => (typeof x === 'number' ? '*' : x)), value: l.value, rank,
        ...(isShell ? { shell: true } : {}), ...(created ? { created: true } : {}), ...(e.write ? { saved: true } : {}), ...(audit ? { audit: true } : {}) });
    }
  }
  return out.sort((a, b) => a.rank - b.rank);
}

function firstMatch(leaves, text) {
  for (const l of leaves) {
    // Config and the signed-in user are on every page: checking them proves nothing about this test.
    if (l.shell) continue;
    const f = shownForm(l.value, text);
    if (f && (!l.audit || String(text).trim() === f) && fits(l.value, text, f)) return { leaf: l, form: f };
  }
  return null;
}

// What a test's suggestions are built from. Kept in plan.info[key].fixes.
// `corpora`: each baseline run's page and assertion texts. A value missing from one of them was made fresh
// by that run (a random suffix, a timestamp): code must use the test's variable for it, never the literal.
function fixInputs(endpoints, asserted, shownAll, usage, corpora) {
  const varies = v => randomToken(v) || (Array.isArray(corpora) && corpora.length > 1 && corpora.some(c => appearsIn(String(v), c)) && !corpora.every(c => appearsIn(String(v), c)));
  const locVaries = loc => [...String(loc || '').matchAll(/'((?:[^'\\]|\\.)*)'/g)].some(m => m[1].length >= 4 && varies(m[1].replace(/\\'/g, "'")));
  const shown = shownAll.filter(x => !x.list && typeof x.t === 'string');
  const leaves = candidateLeaves(endpoints, usage);
  // Data lists on the page (repeated test ids) whose rows show a response list's values: what a count
  // check should look at.
  const lists = [];
  for (const L of shownAll.filter(x => x.list && x.loc)) {
    const rows = L.rows || [];
    const byList = new Map();
    for (const l of leaves) {
      const star = l.path.indexOf('*'); if (star < 0 || typeof l.value !== 'string') continue;
      const k = l.endpoint + '\u0000' + JSON.stringify(l.path.slice(0, star));
      const hits = byList.get(k) || new Set();
      rows.forEach((t, i) => { if (shownForm(l.value, t)) hits.add(i); });
      byList.set(k, hits);
    }
    const best = [...byList].sort((a, b) => b[1].size - a[1].size)[0];
    if (best && best[1].size >= Math.min(2, rows.length)) {
      const [endpoint, p] = best[0].split('\u0000');
      lists.push({ loc: L.loc, n: L.n, endpoint, path: JSON.parse(p) });
    }
  }
  // Checkbox-style assertions in the test file itself, for a "reload and check it was saved" suggestion.
  const states = asserted.filter(a => a.at && /^(not\.)?toBeChecked$/.test(a.m || '')).map(a => ({ at: a.at, m: a.m }))
    .filter((a, i, all) => all.findIndex(b => b.at === a.at) === i).slice(0, 3);
  if (!leaves.length) return null;
  const upgrades = [];
  const seenAt = new Set();
  for (const a of asserted) {
    if (!a.loc || !a.at || a.k || !PRESENCE.test(a.m || '') || seenAt.has(a.at)) continue;
    const hit = firstMatch(leaves, a.t);
    if (!hit) continue;
    seenAt.add(a.at);
    const exact = a.t.trim() === hit.form;
    upgrades.push({ at: a.at, loc: a.loc, from: a.m, to: exact ? 'toHaveText' : 'toContainText', value: hit.form,
      endpoint: hit.leaf.endpoint, path: hit.leaf.path, ...(varies(hit.form) ? { varies: true } : {}) });
    if (upgrades.length >= 3) break;
  }
  // Values the test already checks with a value matcher are covered: don't suggest them again.
  const checked = asserted.filter(a => VALUE_CHECK.test((a.m || '').replace(/^not\./, '')) && !a.k).map(a => a.t);
  const covered = v => checked.some(t => shownForm(v, t));
  const pageValues = [];
  for (const l of leaves) {
    if (pageValues.length >= 3) break;
    // The signed-in user's name or email, menus, settings: true on every page, so not worth a check here.
    if (l.shell) continue;
    // A field an upgrade already checks (the same field in another row) adds nothing.
    if (covered(l.value) || upgrades.some(u => u.endpoint === l.endpoint && JSON.stringify(u.path) === JSON.stringify(l.path))) continue;
    // The element that shows it, preferring one with its own handle.
    const where = shown.filter(s => s.loc && !s.loc.includes(String(l.value)) && !locVaries(s.loc) && shownForm(l.value, s.t) && fits(l.value, s.t, shownForm(l.value, s.t))
      && (!l.audit || (s.self && s.t.trim() === shownForm(l.value, s.t))))
      .sort((x, y) => Number(y.self) - Number(x.self))[0];
    if (!where) continue;
    if (pageValues.some(p => p.loc === where.loc)) continue;
    const form = shownForm(l.value, where.t);
    // A form field holds its value: toHaveValue, and only when the whole value is the response's.
    if (where.field && where.t.trim() !== form) continue;
    const to = where.field ? 'toHaveValue' : where.self && where.t.trim() === form ? 'toHaveText' : 'toContainText';
    pageValues.push({ loc: where.loc, to, value: form, ...(varies(form) ? { varies: true } : {}),
      endpoint: l.endpoint, path: l.path, ...(l.created ? { created: true } : {}), ...(l.saved ? { saved: true } : {}), ...(l.late ? { late: true } : {}) });
  }
  if (!upgrades.length && !pageValues.length && !lists.length && !states.length) return null;
  // Locators the test's assertions use, so a suggestion never repeats a lookup by the same value.
  const lookups = [...new Set(asserted.map(a => a.loc).filter(Boolean))].slice(0, 40);
  return { ...(upgrades.length ? { upgrades } : {}), ...(pageValues.length ? { shown: pageValues } : {}), ...(lookups.length ? { lookups } : {}),
    ...(lists.length ? { lists } : {}), ...(states.length ? { states } : {}) };
}

module.exports = { fixInputs, _internal: { randomToken, shownForm, candidateLeaves } };
