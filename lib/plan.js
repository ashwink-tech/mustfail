'use strict';
const { appearsIn, mergeShapes, savesData, OUTAGE_TAG } = require('./shared');
const { fixInputs } = require('./evidence');
const { planApiTest } = require('./api-plan');
const { signInOf, signInFault } = require('./sign-in');
// Turns the baseline into a fault plan: one blackout per test, then up to `maxTargeted`
// faults aimed at the endpoints most specific to that test (called by the fewest tests).

function groupByKey(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.key)) map.set(r.key, []);
    map.get(r.key).push(r);
  }
  return map;
}

function addEndpoint(merged, e) {
  const cur = merged.get(e.key);
  if (!cur) merged.set(e.key, { ...e });
  // Both runs' data: each run created its own rows, and only that run's assertion text names them.
  else { cur.count += e.count; cur.real += e.real || 0; cur.mocked = cur.mocked || e.mocked; cur.shape = mergeShapes(cur.shape, e.shape, { keepLate: true });
    // Shown by an id in one run only, it can be a look-up that met a record of a test running beside it (responses.js).
    // A text counts from one run, since the other can start with the record already there. Not when that one read the list
    // before and after, and neither held it: then another test saved the same text.
    cur.unsaved = cur.unsaved || e.unsaved;
    cur.saved = [cur.saved, e.saved].includes('text') ? (cur.unsaved ? undefined : 'text') : cur.saved && e.saved;
    if (e.writeShape) cur.writeShape = cur.writeShape ? mergeShapes(cur.writeShape, e.writeShape) : e.writeShape; }
}

function mergeTraffic(runs) {
  const merged = new Map();
  const late = new Map();
  const asserted = new Map();
  const shown = new Map();
  // Each run's page and assertion texts, so a fix suggestion can tell a value made fresh by one run.
  const corpora = [];
  for (const run of runs) {
    const traffic = run.traffic || {};
    corpora.push([...(traffic.shown || []).map(x => (x.list ? (x.rows || []).join('\n') : x.t)),
      ...(traffic.asserted || []).filter(a => a.k !== 'count' && a.k !== 'state').map(a => (typeof a === 'string' ? a : a.t))].filter(x => typeof x === 'string').join('\n'));
    for (const x of traffic.shown || []) shown.set((x.list ? 'list\u0000' + x.v : x.t) + '\u0000' + (x.loc || ''), x);
    for (const a of traffic.asserted || []) {
      const item = typeof a === 'string' ? { t: a, m: '' } : a;
      asserted.set(item.m + '\u0000' + item.t, item);
    }
    for (const e of traffic.endpoints || []) addEndpoint(merged, e);
    for (const e of traffic.late || []) addEndpoint(late, e);
  }
  return { endpoints: [...merged.values()], late: [...late.values()], asserted: [...asserted.values()], shown: [...shown.values()], corpora };
}

// The test's calls with what they answered after it ended, for fix suggestions only: the test never saw that part.
function withLate(endpoints, late) {
  const all = new Map(endpoints.map(e => [e.key, e]));
  for (const e of late) { const cur = all.get(e.key); all.set(e.key, cur ? { ...cur, shape: mergeShapes(cur.shape, e.shape) } : e); }
  return [...all.values()];
}

// How strongly an assertion ties a test to a response value (lower is stronger).
//   0    the asserted text is exactly the value (toHaveText('Active') and status: "Active")
//   0.2  a value assertion on short text that contains the value
//   null visibility-style assertions and long text blocks: too broad to count as a link
const VALUE_MATCHERS = /^(toHaveText|toContainText|toHaveValue|toHaveValues|toHaveCount|toHaveAttribute|toHaveAccessibleName|toHaveTitle|toHaveJSProperty)$/;
const SHORT_TEXT = 200;
//   1.2  a visibility or negated assertion whose short text is exactly the value
//   1.4  a visibility or negated assertion on short text containing the value
// Weak links pick targets but never count as "the test checks server data".
// The quoted strings in a recorded locator: filter({ hasText: 'X' }), getByText('X'), { name: 'X' }.
const locLiterals = loc => [...String(loc || '').matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(m => m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
function linkStrength(value, assertion) {
  const m = assertion.m || '';
  const negated = m.startsWith('not.');
  const base = negated ? m.slice(4) : m;
  //   0.2  the locator itself names the value: with a wrong value it finds nothing, so even a visibility
  //        check fails. Not when negated or hidden: those hold once the row is gone.
  if (!assertion.k && !negated && !/^(toBeHidden|toBeDisabled|toBeEnabled)$/.test(base) && typeof value === 'string' && value.trim().length >= 4) {
    const v = value.trim();
    if (locLiterals(assertion.loc).some(l => l === v || (v.length >= 8 && l.includes(v)))) return String(assertion.t || '').trim() === v ? 0 : 0.2;
  }
  const strong = VALUE_MATCHERS.test(base) && !negated;
  const text = assertion.t.trim();
  if (!text || text.length > SHORT_TEXT) return null;
  const exact = String(value).trim() === text;
  if (assertion.k) {
    // A value the test wrote down (expected argument) or compared directly (expect(x).toBe).
    // Such checks are value checks even when the matcher is toBe/toEqual.
    const contained = typeof value === 'string' && text.length >= 8 && value.includes(text);
    let hit = exact ? 0 : (contained || appearsIn(value, text)) ? 0.2 : null;
    if (hit === null) return null;
    // A plain value may come from anywhere (often a Node-side API call the browser never sees),
    // so rank it below text read off the page.
    if (assertion.k === 'value') hit += 0.1;
    return negated ? hit + 1.2 : hit;
  }
  if (strong) return exact ? 0 : (appearsIn(value, text) ? 0.2 : null);
  return exact ? 1.2 : (appearsIn(value, text) ? 1.4 : null);
}

// A value that appears only in a later response (after the test's own actions) and carries digits (a
// generated name, a timestamp suffix) was made by the test, so matching it is no coincidence even when the
// assertion only checks visibility. Negated assertions stay weak: they hold once the row is gone.
const isCreated = l => l.late === true && typeof l.value === 'string' && l.value.length >= 8 && /\d/.test(l.value);
function leafLink(leaf, assertion) {
  const s = linkStrength(leaf.value, assertion);
  return s !== null && s >= 1 && isCreated(leaf) && !(assertion.m || '').startsWith('not.') ? 0.3 : s;
}

// Candidate faults for one test, best first:
//   0-0.3  change a value the test's assertions checked, or empty the list it came from
//   1      fail a write the test made
//   2-3    fallbacks: empty the test's most specific list, change its first field
function candidatesFor(endpoints, asserted, usage, testCount = 0, spread = new Map()) {
  const out = [];
  let linkedAny = false;
  // A short number on the page (a badge, "2 total") matches values in many unrelated responses: a page
  // size, a minimum, a count from another list. When it matches in three or more different calls it does
  // not say where it came from, so it can pick a fault but does not show the test checks server data.
  const ambiguous = new Set();
  for (const a of asserted) {
    if (!/\d/.test(a.t)) continue;
    const calls = new Set();
    for (const e of endpoints) {
      if (e.write || e.telemetry || !e.shape) continue;
      const hit = (e.shape.leaves || []).some(l => typeof l.value === 'number' && Math.abs(l.value) < 100 && (linkStrength(l.value, a) ?? 9) < 1);
      if (hit) calls.add(e.key);
    }
    if (calls.size >= 3) ambiguous.add(a);
  }
  for (const e of endpoints) {
    if (e.mocked && !e.real) continue; // the test answers this call itself; faults cannot reach it
    if (e.telemetry) continue;           // error reporting and analytics: no test depends on them
    if (e.write && e.inBody === 0) continue; // only made while setting up or cleaning up: not the test's own write
    if (e.write) {
      // A write most tests make (permission checks, heartbeats) is incidental, not what this test is about.
      // Frequency only marks helper writes as incidental (permission checks, previews everyone makes);
      // a write that persists something stays the test's own, however many tests in the folder make it.
      // The operation name for GraphQL; for REST the method and path (POST /roles/batch-delete).
      const persistingName = savesData(e);
      const shared = !persistingName && (usage.get(e.key) || 0) > Math.max(2, 0.6 * testCount);
      // A write only this test (or one other) makes is usually what the test is about: try it early.
      // A write that persists something (create, update, delete) before helper calls (previews, validations).
      const persisting = persistingName;
      out.push({ score: shared ? 2.5 : (persisting ? 0.5 : 0.7), fault: { op: 'fail-write', endpoint: e.key, ...(persisting ? { persisting: true } : {}) } });
      continue;
    }
    const shape = e.shape;
    if (!shape) continue;
    const linkedLists = new Map();
    // Session-wide data nearly every test receives (profile, permissions, menus): a value the test
    // compared in code ("download", "read") matching there is a coincidence, not a dependency.
    const global = testCount >= 4 && (usage.get(e.key) || 0) > 0.6 * testCount;
    // Stamped on the fault so the grader can say "most tests read this call" when it is all that broke a test.
    const wide = global ? { sessionWide: true } : {};
    for (const leaf of shape.leaves || []) {
      let best = null;
      for (const a of asserted) {
        if (global && a.k === 'value') continue;
        let s = leafLink(leaf, a);
        if (s !== null && s < 1 && typeof leaf.value === 'number' && ambiguous.has(a)) s += 1.2;
        if (s !== null && (best === null || s < best)) best = s;
      }
      if (best === null) continue;
      // Matching text in session-wide data (menus, profile) is a weak link at best: it can still pick a
      // fault, but it does not show the test checks server data.
      // A value the test created is the exception: it cannot be a coincidence with data every test receives.
      // (A feature folder's own list is read by most of its tests, so it counts as session-wide here.)
      // So is a value only this test sees (a record its fixture created, named with digits): data every
      // test receives is the same for each of them, so a value unique to one test is not session-wide.
      const ownValue = isCreated(leaf) || (typeof leaf.value === 'string' && leaf.value.length >= 8 && /\d/.test(leaf.value)
        && (spread.get(e.key)?.get(leaf.value) || 0) <= 1);
      if (global && best < 1 && !(ownValue && best <= 0.3)) best += 1.2;
      if (best < 1) linkedAny = true;
      // Change the field in every row of its list: the row the test reads is not always row 0
      // (parallel tests create rows, lists re-sort).
      // Every index becomes '*': in nested lists (audit entries > changes) the row the test reads
      // can sit under any parent row.
      const rowPath = leaf.path.map(p => (typeof p === 'number' ? '*' : p));
      // A string (or a big number) the test checked is changed everywhere it appears in the response:
      // APIs often send it twice (value and displayValue) and the page may show either.
      // The row's copies of the same value change with it (value / displayValue): the page may show either.
      // Matched at run time, because generated names differ between runs.
      // The same value often arrives from more than one endpoint (a list and a lookup): the page may
      // show either copy, so change it in each of them.
      const also = [];
      if (typeof leaf.value === 'string' && leaf.value.trim().length >= 4) {
        for (const o of endpoints) {
          if (o === e || o.write || o.telemetry || o.auth || !o.shape) continue;
          const hit = (o.shape.leaves || []).find(l => l.value === leaf.value);
          if (hit) also.push({ endpoint: o.key, path: hit.path.map(p => (typeof p === 'number' ? '*' : p)) });
          if (also.length >= 3) break;
        }
      }
      out.push({ score: best, created: isCreated(leaf) && best <= 0.3, fault: { op: 'change-value', endpoint: e.key, path: rowPath, linked: best < 1, sameInRow: true, ...(also.length ? { also } : {}), ...wide } });
      const idx = leaf.path.findIndex(p => typeof p === 'number');
      if (idx >= 0) {
        const listPath = leaf.path.slice(0, idx);
        const k = JSON.stringify(listPath);
        const cur = linkedLists.get(k);
        linkedLists.set(k, { path: listPath, score: Math.min(cur ? cur.score : 9, best), items: (cur ? cur.items : 0) + 1 });
      }
    }
    for (const l of linkedLists.values()) {
      // Strong link: the field matters most, so change it first, then empty its list.
      // Weak link: only presence is known, so emptying the list is the better probe.
      const score = l.score < 1 ? l.score + 0.1 : l.score - 0.15;
      out.push({ score, fault: { op: 'empty-list', endpoint: e.key, path: l.path, linked: l.score < 1, ...wide } });
    }
    if (shape.arrays?.length) {
      // The biggest list in a response is usually the page's main data.
      const biggest = [...shape.arrays].sort((a, b) => b.length - a.length)[0];
      out.push({ score: 2 - Math.min(biggest.length, 50) / 1000, fault: { op: 'empty-list', endpoint: e.key, path: biggest.path, ...wide } });
    }
    if (shape.leaves?.length) out.push({ score: 3, fault: { op: 'change-value', endpoint: e.key, path: shape.leaves[0].path, ...wide } });
  }
  return { candidates: out, linkedAny };
}

// Spreads faults across the different things a test checks: one per response area
// (endpoint + top-level field) first, alternating fault types within an area.
// A test that asserts a checkbox or enabled state reads a true/false the page got from the server, which
// text matching cannot link. Offer one fault that flips the booleans in the rows of the list it reads,
// preferring a list its checked text comes from, then the list with the most booleans.
const BOOL_MATCHERS = new Set(['toBeChecked', 'toBeEnabled', 'toBeDisabled', 'toBeEditable']);
function flipCandidate(endpoints, asserted) {
  let best = null;
  for (const e of endpoints) {
    if (e.write || e.telemetry || e.auth || (e.mocked && !e.real) || !e.shape?.arrays?.length) continue;
    for (const a of e.shape.arrays) {
      const inRow = l => a.path.every((p, i) => l.path[i] === p) && l.path.length > a.path.length;
      const rowLeaves = (e.shape.leaves || []).filter(inRow);
      const bools = rowLeaves.filter(l => l.type === 'boolean');
      if (!bools.length) continue;
      // Evidence the test uses this list: its rows hold text the test checked, or a true/false in them
      // changed between responses (the test toggled it and the list was read again). Config and menu
      // lists carry many booleans and neither signal, so they are skipped.
      const touched = rowLeaves.some(l => asserted.some(x => leafLink(l, x) !== null));
      const toggled = bools.filter(l => l.late).length;
      if (!touched && !toggled) continue;
      // Rank: toggled first, then touched, then the number of booleans.
      const rank = [toggled > 0 ? 1 : 0, touched ? 1 : 0, bools.length];
      const i = best ? rank.findIndex((v, k) => v !== best.rank[k]) : -1;
      const better = !best || (i >= 0 && rank[i] > best.rank[i]);
      if (better) best = { rank, fault: { op: 'flip-booleans', endpoint: e.key, path: a.path.map(p => (typeof p === 'number' ? '*' : p)) } };
    }
  }
  return best && best.fault;
}

// A checkbox, switch or button that belongs to no list row: a setting, or a feature the account has. Its true/false has
// no text to match, so its name is matched: "Email notifications" and `emailNotifications`, or `notifications.email`.
const FILLER = /^(is|has|can|are|be|was|the|a|an|and|or|of|to|for|in|on|off|allow(ed)?|enabled?|disabled?|active|checked|value|flag|status|state|button|checkbox|switch|toggle|input|field)$/;
// Left alone: a page can hide or delete by these, or act for real where it would only have shown what it was going to do.
const RISKY_FIELD = /^(delet\w*|remov\w*|destroy\w*|purg\w*|archiv\w*|hidden|visible|dry|auto\w*|confirm\w*|test|sandbox|simulat\w*)$/;
const nameWords = s => String(s).split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/).filter(Boolean).map(w => w.toLowerCase());
const telling = s => nameWords(s).filter(w => !FILLER.test(w)).map(w => w.replace(/(?<=\w{3})s$/, ''));
const changesBoolean = (f, endpoints) => f.op === 'change-value' && !!endpoints.find(e => e.key === f.endpoint)?.shape.leaves
  .some(l => l.type === 'boolean' && l.path.length === f.path.length && l.path.every((p, i) => p === f.path[i] || (f.path[i] === '*' && typeof p === 'number')));
/** Whether the page sent a write to a server during the test. */
const pageSaves = endpoints => endpoints.some(e => e.write && !e.telemetry && !(e.mocked && !e.real));
function namedFlip(endpoints, states) {
  // The page can send back what it was shown. A test that saves gets its own write failed; a flipped setting would be saved.
  if (!states.length || pageSaves(endpoints)) return null;
  // A label's lines, and what the locator names it by. Each stands alone: words of two of them make no name.
  const labels = states.flatMap(a => [...a.t.split('\n'), ...locLiterals(a.loc)]).map(t => ({ text: t.trim(), words: new Set(telling(t)) }));
  let best = null;
  const offer = (rank, fault) => { if (!best || rank > best.rank) best = { rank, fault }; };
  for (const e of endpoints) {
    if (e.write || e.telemetry || e.auth || (e.mocked && !e.real) || !e.shape) continue;
    for (const l of e.shape.leaves || []) {
      const inList = l.path.findIndex(p => typeof p === 'number');
      if (l.type === 'boolean' && inList < 0) {
        const names = l.path.filter(p => typeof p === 'string');
        if (names.some(n => nameWords(n).some(w => RISKY_FIELD.test(w)))) continue;
        // `{ darkMode: { enabled: true } }`: the field's own name says nothing, the one above it does.
        const at = names.findLastIndex(n => telling(n).length);
        const own = at < 0 ? [] : telling(names[at]);
        if (!own.some(w => w.length >= 3)) continue;
        const above = names.slice(0, at).flatMap(telling);
        for (const { words } of labels) {
          if (!own.every(w => words.has(w))) continue;
          const matched = new Set([...own, ...above].filter(w => words.has(w))).size;
          offer(matched - (words.size - matched) / 10, { op: 'flip-booleans', field: true, byName: true, endpoint: e.key, path: l.path });
        }
      } else if (l.type === 'string' && inList >= 0 && l.value.trim().length >= 4 && labels.some(x => x.text === l.value.trim())) {
        // A list of settings, one per row ({ label: 'Can edit', granted: true }), shown as something other than rows.
        const list = l.path.slice(0, l.path.findLastIndex(p => typeof p === 'number'));
        const rowHas = x => x.type === 'boolean' && x.path.length > list.length && list.every((p, i) => x.path[i] === p);
        if (e.shape.leaves.some(rowHas)) offer(10, { op: 'flip-booleans', byName: true, endpoint: e.key, path: list.map(p => (typeof p === 'number' ? '*' : p)) });
      }
    }
  }
  return best && best.fault;
}

function pickDiverse(ranked, max) {
  const groups = new Map();
  const seen = new Set();
  for (const c of ranked) {
    const f = c.fault;
    const id = `${f.op}|${f.endpoint}|${JSON.stringify(f.path || [])}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const area = `${f.endpoint}|${f.path && f.path.length ? f.path[0] : ''}`;
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area).push(c);
  }
  const queues = [...groups.values()].map(list => {
    const out = [];
    const rest = [...list];
    while (rest.length) {
      const usedOps = new Set(out.map(c => c.fault.op));
      const i = rest.findIndex(c => !usedOps.has(c.fault.op));
      out.push(rest.splice(i >= 0 ? i : 0, 1)[0]);
      if (i < 0) continue;
    }
    return out;
  }).sort((a, b) => a[0].score - b[0].score);
  const picked = [];
  for (let round = 0; picked.length < max && queues.some(q => q[round]); round++) {
    for (const q of queues) if (q[round] && picked.length < max) picked.push(q[round].fault);
  }
  return picked;
}

// Lists that usually describe the app rather than the data a page shows: its content types, field layouts,
// settings, locales, permissions. Matched per URL segment and per JSON key. Not `features` (GeoJSON's rows)
// or `menu` (a restaurant's): those are as often data.
const CONFIG_WORD = /^(init|bootstrap|config|configuration|settings?|meta|metadata|schemas?|layouts?|locales?|permissions?|flags?|navigation|nav|[\w-]+-(meta|settings|config))$/i;
function isConfigList(e, path) {
  let segs = [];
  try { segs = new URL(e.url).pathname.split('/'); } catch {}
  return [...segs, ...path.map(String)].some(s => CONFIG_WORD.test(s));
}

// The list halve-list cuts. Ranked by: the test's assertions read its rows, it was fetched in the test
// body (not only in setup, like the page you land on after signing in), fewer tests fetch it (a list every
// test sees is the app's frame, not this test's subject), the test fetched it more often (the table it
// filters or pages through is fetched again each time), then length. A list that looks like the app's own
// config comes last, and only counts when the assertions read it and the test body fetched it: that is a
// test of the settings or permissions page itself.
function halveTarget(endpoints, asserted, usage) {
  let best = null;
  for (const e of endpoints) {
    if (e.write || e.telemetry || e.auth || (e.mocked && !e.real) || !e.shape?.arrays?.length) continue;
    for (const a of e.shape.arrays) {
      // A list inside one row (a rich-text field's blocks, a row's tags) is part of that row, not a list the page shows.
      if (a.length < 2 || a.path.some(p => /^\d+$/.test(String(p)))) continue;
      const keep = Math.max(1, Math.floor(a.length / 2));
      const rowLeaves = (e.shape.leaves || []).filter(l => a.path.every((p, i) => l.path[i] === p) && l.path.length > a.path.length);
      const rowOf = l => Number(l.path[a.path.length]);
      // Per assertion, not per recorded text: a locator matching several rows records one text per element.
      const byCheck = new Map();
      for (const x of asserted) {
        // A plain value or an expected string carries no place, so each stands for itself.
        const id = x.at && !x.k ? `${x.at}|${x.loc}|${x.m}` : x;
        const s = byCheck.get(id) || new Set(); byCheck.set(id, s);
        for (const l of rowLeaves) if (leafLink(l, x) !== null) s.add(rowOf(l));
      }
      const rowsRead = [...byCheck.values()].filter(s => s.size);
      const touched = rowsRead.length > 0;
      // An assertion whose every matching row is one the fault drops. If the test stays green without
      // those rows, it read that text somewhere else on the page. A check on the whole table matches kept
      // rows too, so it never counts here.
      const readsDropped = rowsRead.some(s => Math.min(...s) >= keep);
      const config = isConfigList(e, a.path);
      if (config && !(touched && e.inBody > 0)) continue;
      const rank = [config ? 0 : 1, touched ? 1 : 0, e.inBody > 0 ? 1 : 0, -(usage.get(e.key) || 0), e.inBody || 0, a.length];
      const i = best ? rank.findIndex((v, j) => v !== best.rank[j]) : -1;
      if (!best || (i >= 0 && rank[i] > best.rank[i])) best = { endpoint: e.key, path: a.path, length: a.length, touched, readsDropped, rank };
    }
  }
  return best;
}

// Errors the page throws with no fault at all, so that a fault run is not blamed for them.
function pageErrorsOf(runs) {
  const all = new Set(runs.flatMap(r => (r.traffic && r.traffic.pageErrors) || []));
  return all.size ? { pageErrors: [...all] } : {};
}

// What the test checks of the requests its page sent, by endpoint (sent.js). `unclear`: it has other checks after reading
// a request, which may be about it too.
function sentChecksOf(runs) {
  const all = runs.map(r => r.traffic && r.traffic.sent).filter(Boolean);
  const checked = [...new Set(all.flatMap(s => s.checked))].slice(0, 3);
  return checked.length ? { checked, unclear: all.some(s => s.unclear) } : null;
}
const changeSent = sent => ({ op: 'change-sent', endpoint: sent.checked[0] });

function buildPlan(baseline, { maxTargeted = 3, experimental = [], outageTag = true } = {}) {
  const halve = experimental.includes('halve-list');
  const setupProjects = baseline.setupProjects || [];
  const groups = groupByKey(baseline.rows.filter(r => !setupProjects.includes(r.project)));
  const info = {};
  const tests = {};
  const excluded = {};
  const endpointsOf = {};
  const fixesFrom = new Map(); // test key -> its merged traffic, what arrived after it ended included

  for (const [key, runs] of groups) {
    const first = runs[0];
    const passed = runs.filter(r => r.status === 'passed');
    info[key] = {
      title: first.title, file: first.file, line: first.line, project: first.project,
      baselineMs: Math.max(...runs.map(r => r.ms)),
      expects: (passed[0] || first).expects.map(e => e.matcher),
      maxExpectMs: Math.max(0, ...passed.flatMap(r => r.expects.map(e => e.ms))),
      visibilityOnly: (passed[0] || first).visibilityOnly,
      sleeps: (passed[0] || first).sleeps,
      serial: !!first.serial,
      serialGroup: first.serialGroup || null,
      ...pageErrorsOf(runs),
      // Tagged as a test of an outage. Without a plan that includes the tag it is graded like any other (tagIgnored).
      ...(first.survivesOutage ? (outageTag ? { survivesOutage: true } : { tagIgnored: true }) : {}),
    };
    if (runs.every(r => r.status === 'skipped')) { excluded[key] = 'The test skipped itself in baseline (test.skip or a skip condition), so there was nothing to run.'; continue; }
    if (runs.some(r => r.expectedFail)) { excluded[key] = 'Marked test.fail() (a known open bug): it is expected to fail, so what it does under a fault says nothing about its checks.'; continue; }
    if (passed.length === 0) {
      const err = (runs.find(r => r.error) || {}).error;
      excluded[key] = `Fails without any fault${err ? ` (${String(err).slice(0, 200)})` : ''}, so its result says nothing about faults.`;
      continue;
    }
    if (passed.length < runs.filter(r => r.status !== 'skipped').length) { excluded[key] = 'Unstable: passed and failed across two identical baseline runs.'; continue; }
    if (passed.some(r => r.traffic && r.traffic.api)) {
      const it = planApiTest(passed.filter(r => r.traffic && r.traffic.api), { maxTargeted });
      if (it.excluded) { excluded[key] = it.excluded; continue; }
      Object.assign(info[key], it.info);
      tests[key] = { faults: it.faults, endpoints: it.endpoints };
      continue;
    }
    const sent = sentChecksOf(passed);
    if (sent) info[key].sent = sent;
    const merged = mergeTraffic(passed);
    const endpoints = merged.endpoints.filter(e => !e.auth);
    // Not for a test tagged as one of an outage: staying green when calls fail is what it is for.
    const signIn = info[key].survivesOutage ? null : signInOf(key, first.file, merged.endpoints);
    if (signIn) info[key].signIn = signIn;
    const signInRun = signIn && signIn.about ? [signInFault(signIn)] : [];
    // It ended while its calls were still open (a check on a fixed heading, a slow API). With nothing answered there is
    // no data to change, but the run with every call failing still shows whether it needs any of them. Kept out of
    // endpointsOf, so it does not count when other tests' plans ask how common a call is.
    const unanswered = new Set(passed.flatMap(r => (r.traffic && r.traffic.unanswered) || []));
    if (endpoints.length === 0 && unanswered.size && !info[key].survivesOutage) {
      info[key].unanswered = true;
      tests[key] = { faults: [{ op: 'blackout' }, ...signInRun, ...(sent ? [changeSent(sent)] : [])], endpoints: unanswered.size };
      fixesFrom.set(key, merged);
      continue;
    }
    if (endpoints.length === 0 && signInRun.length) {
      tests[key] = { faults: [{ op: 'blackout' }, ...signInRun], endpoints: 1 };
      continue;
    }
    if (endpoints.length === 0) {
      excluded[key] = unanswered.size
        ? `It ended before any API call was answered, so there was no data to change, and it is tagged ${OUTAGE_TAG}, so it was not run with every API call failing.`
        : 'No API calls seen in the browser (server-rendered data, fully mocked network, API-only test, or a browser the test launched itself).';
      continue;
    }
    endpointsOf[key] = { endpoints, asserted: merged.asserted,
      // A page that still shows a wrong true/false could clean up the wrong records ("delete all finished").
      cleanupSaves: passed.some(r => r.traffic && r.traffic.cleanupSaves) };
    fixesFrom.set(key, { ...merged, endpoints });
  }

  const usage = new Map();
  for (const { endpoints: eps } of Object.values(endpointsOf)) for (const e of eps) {
    // A write made only in setup (every test in a folder saves the same fixture) is not a use by that test.
    if (e.write && e.inBody === 0) continue;
    usage.set(e.key, (usage.get(e.key) || 0) + 1);
  }

  // How many tests saw each string value per endpoint: session-wide data repeats across tests.
  const spread = new Map();
  for (const { endpoints: eps } of Object.values(endpointsOf)) for (const e of eps) {
    if (!e.shape) continue;
    const m = spread.get(e.key) || new Map(); spread.set(e.key, m);
    for (const v of new Set((e.shape.leaves || []).filter(l => typeof l.value === 'string').map(l => l.value))) m.set(v, (m.get(v) || 0) + 1);
  }
  // What fix suggestions are built from (suggest.js). Never affects the plan or the grade.
  for (const [key, { endpoints, late, asserted, shown, corpora }] of fixesFrom) {
    const checks = asserted.filter(a => a.k !== 'request' && a.k !== 'count' && a.k !== 'state');
    try { const fixes = fixInputs(withLate(endpoints, late), checks, shown, usage, corpora); if (fixes) info[key].fixes = fixes; } catch {}
  }
  for (const [key, { endpoints, asserted: all, cleanupSaves }] of Object.entries(endpointsOf)) {
    // Assertions on a request the page sent check the app, not the server: no response fault can reach them.
    const asserted = all.filter(a => a.k !== 'request' && a.k !== 'count' && a.k !== 'state');
    const { sent } = info[key];
    const sentChecks = [...new Set([...(sent ? sent.checked : []), ...all.filter(a => a.k === 'request').map(a => a.t)])].slice(0, 3);
    if (sentChecks.length) info[key].requestChecks = sentChecks;
    const { candidates, linkedAny } = candidatesFor(endpoints, asserted, usage, Object.keys(endpointsOf).length, spread);

    const ranked = candidates
      .sort((a, b) => a.score - b.score || (usage.get(a.fault.endpoint) || 0) - (usage.get(b.fault.endpoint) || 0));
    // Linked faults first, then failed writes, then fallbacks; spread within each tier.
    const targeted = [];
    // A value the test created itself is the most specific evidence there is, so it always gets a slot.
    // Without this, an exact match on a generic word ('Text' in a type dropdown's config) can take every
    // slot and the list holding the created row is never changed.
    // Only when the normal pick left it out does it replace the last pick from the linked tier (or the last
    // pick), so tests whose created row was already targeted keep their plan.
    for (const tier of [r => r.score < 1, r => r.score >= 1 && r.score < 2, r => r.score >= 2]) {
      if (targeted.length >= maxTargeted) break;
      targeted.push(...pickDiverse(ranked.filter(tier), maxTargeted - targeted.length));
    }
    const fid = f => `${f.op}|${f.endpoint}|${JSON.stringify(f.path || [])}`;
    const ownRow = ranked.find(c => c.created);
    if (ownRow && targeted.length && !targeted.some(f => fid(f) === fid(ownRow.fault))) {
      const linkedIdx = targeted.map((f, i) => [f, i]).filter(([f]) => f.linked === true && f.op === 'change-value').map(([, i]) => i);
      targeted[linkedIdx.length ? linkedIdx[linkedIdx.length - 1] : targeted.length - 1] = ownRow.fault;
    }
    // The flip gets a slot of its own, so it never displaces a fault that already proves something.
    if ((info[key].expects || []).some(m => BOOL_MATCHERS.has(m))) {
      const flip = flipCandidate(endpoints, asserted);
      if (flip) targeted.push(flip);
      const named = cleanupSaves ? null : namedFlip(endpoints, all.filter(a => a.k === 'state'));
      if (named && !(flip && flip.endpoint === named.endpoint && JSON.stringify(flip.path) === JSON.stringify(named.path))) targeted.push(named);
    }
    // With a wrong true/false, a page or test that saves nothing otherwise may save: `if (!on) await box.click()`. Any save
    // in such a run comes from the wrong value, so none is let through (fixture.js).
    if (!cleanupSaves && !pageSaves(endpoints)) targeted.forEach((f, i) => { if (f.op === 'flip-booleans' || changesBoolean(f, endpoints)) targeted[i] = { ...f, readOnly: true }; });
    info[key].assertionsLinked = linkedAny;
    // The page's main list: the largest list in any response the test read. Always probe it,
    // because "still passes with no data" is the most common way a test fails to test anything.
    // Prefer the largest list whose rows the test's checked text comes from.
    let main = null;
    for (const e of endpoints) {
      if (e.write || e.telemetry || e.auth || (e.mocked && !e.real) || !e.shape?.arrays?.length) continue;
      for (const a of e.shape.arrays) {
        if (a.length < 2) continue;
        const inList = l => a.path.every((p, i) => l.path[i] === p) && l.path.length > a.path.length;
        const rowLeaves = (e.shape.leaves || []).filter(inList);
        const touched = rowLeaves.some(l => asserted.some(x => leafLink(l, x) !== null));
        const checked = rowLeaves.some(l => asserted.some(x => { const s = leafLink(l, x); return s !== null && s < 1; }));
        const better = !main || (touched && !main.touched) || (touched === main.touched && a.length > main.length);
        if (better) main = { endpoint: e.key, path: a.path, length: a.length, touched, checked };
      }
    }
    if (main) {
      const { touched, checked } = main;
      info[key].mainList = { endpoint: main.endpoint, path: main.path, touched, checked };
      const has = targeted.some(f => f.op === 'empty-list' && f.endpoint === main.endpoint && JSON.stringify(f.path) === JSON.stringify(main.path));
      const count = Object.keys(endpointsOf).length;
      const wide = count >= 4 && (usage.get(main.endpoint) || 0) > 0.6 * count ? { sessionWide: true } : {};
      if (!has) targeted.push({ op: 'empty-list', endpoint: main.endpoint, path: main.path, mainList: true, ...wide });
      // No assertion we can read is tied to the rows' values (they may be checked through a
      // boolean or a computed value), so change the visible text in every row and see.
      if (!checked) targeted.push({ op: 'change-rows', endpoint: main.endpoint, path: main.path, mainList: true, ...wide });
    }
    // Experimental: drop the second half of a list's rows. A test that checks the first row stays green;
    // only a check on how many rows there are (or on a later row) notices. It never lowers a grade.
    // It picks its own list: the main list above is the largest one, which in an admin app is often the
    // home page's widget or the app's own config, loaded before the test reaches the page it tests.
    if (halve) {
      const h = halveTarget(endpoints, asserted, usage);
      if (h) {
        const count = Object.keys(endpointsOf).length;
        const wide = count >= 4 && (usage.get(h.endpoint) || 0) > 0.6 * count ? { sessionWide: true } : {};
        info[key].halveList = { endpoint: h.endpoint, path: h.path };
        if (all.some(a => a.k === 'count' && !a.m.startsWith('not.'))) info[key].countsRows = true;
        targeted.push({ op: 'halve-list', endpoint: h.endpoint, path: h.path, of: h.length,
          ...(h.touched ? { touched: true } : {}), ...(h.readsDropped ? { readsDropped: true } : {}), ...wide });
      }
    }
    // The test's own write (made in its body, by few tests) is usually what it is about: always fail it once.
    if (!targeted.some(f => f.op === 'fail-write')) {
      // How often a write appears says little: a folder about one feature makes that feature's write
      // common. Incidental writes are recognisable by name instead (preferences, tracking, heartbeats).
      const persists = e => savesData(e) ? 1 : 0;
      const INCIDENTAL = /preference|track|analytic|telemetry|log(ging)?event|ping|heartbeat|seen|visit|lastactive|session|beacon|metric/i;
      const own = endpoints.filter(e => e.write && !e.telemetry && !e.auth && e.inBody !== 0 && !(e.mocked && !e.real) &&
        !INCIDENTAL.test(e.key.split('#')[1] || new URL(e.url).pathname))
        // Prefer the write that persists something over helper calls (previews, validations), then the rarest.
        .sort((a, b) => persists(b) - persists(a) || (usage.get(a.key) || 0) - (usage.get(b.key) || 0))[0];
      if (own) targeted.push({ op: 'fail-write', endpoint: own.key, ownWrite: true, ...(persists(own) ? { persisting: true } : {}) });
    }
    const mocked = endpoints.filter(e => e.mocked && !e.real);
    info[key].mockedEndpoints = mocked.map(e => e.key);
    // The test makes a request fail itself (a mocked 4xx/5xx): an outage is the condition it creates, so
    // staying green under a real outage is expected there, not a sign the test is empty.
    info[key].mocksFailure = mocked.some(e => e.status >= 400);
    info[key].checksMockedData = mocked.some(e => (e.shape?.leaves || []).some(l => asserted.some(a => linkStrength(l.value, a) !== null)));
    // A run of its own, on top of the others: the only one that can show what those checks are worth.
    if (sent) targeted.push(changeSent(sent));
    if (info[key].signIn?.about) targeted.push(signInFault(info[key].signIn));
    if (info[key].survivesOutage && !targeted.length) {
      excluded[key] = `Tagged ${OUTAGE_TAG}, so it was not run with every API call failing, and no other fault could be aimed at its data.`;
      continue;
    }
    tests[key] = { faults: [...(info[key].survivesOutage ? [] : [{ op: 'blackout' }]), ...targeted], endpoints: endpoints.length };
  }

  // Serial groups: a failure in one test makes Playwright skip the rest of the group in that run.
  // So each test of a group gets its own block of runs, in which the other tests are skipped (a skip
  // does not stop the group). The block starts with a no-fault run of the test on its own, which shows
  // whether it depends on the tests before it.
  const serialGroups = new Map();
  for (const key of Object.keys(tests)) {
    const g = info[key].serialGroup;
    if (!g) continue;
    if (!serialGroups.has(g)) serialGroups.set(g, []);
    serialGroups.get(g).push(key);
  }
  for (const keys of serialGroups.values()) {
    if (keys.length < 2) continue;
    keys.sort((a, b) => info[a].line - info[b].line);
    let offset = 0;
    for (const key of keys) {
      const own = [{ op: 'alone', ...(info[key].api ? { api: true } : {}) }, ...tests[key].faults];
      const schedule = new Array(offset).fill(null).concat(own);
      tests[key].faults = schedule;
      offset += own.length;
    }
  }
  const maxFaults = Math.max(1, ...Object.values(tests).map(t => t.faults.length));
  const slowestExpect = Math.max(0, ...Object.values(info).map(i => i.maxExpectMs));
  return { setupProjects, maxFaults, tests, excluded, info, slowestExpectMs: slowestExpect };
}

module.exports = { buildPlan, linkStrength };
// For mustfail's own tests only.
module.exports._internal = { isCreated, leafLink, halveTarget, isConfigList, candidatesFor, flipCandidate, namedFlip, pickDiverse, mergeTraffic };
