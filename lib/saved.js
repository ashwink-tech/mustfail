'use strict';
// Saved grades (`mustfail save`, `--fail-on weaker`): a file the team commits, holding the grade each test is
// known to have, so CI fails when a test gets weaker and not for the backlog that was there before.
// Not called a baseline: in mustfail that is the two runs with no fault (.mustfail/baseline.json).
const fs = require('fs');
const { RANK } = require('./compare');
const { SEP } = require('./shared');

const FILE = 'mustfail-grades.json';
const ABOUT = 'Grades saved by `npx mustfail save`. `npx mustfail run --fail-on weaker` fails when a test drops below its grade here.';

// Test keys name the spec file after the project. Slashes only, so a file saved on Windows works in CI on Linux.
const keyOf = key => { const parts = String(key).split(SEP); if (parts.length > 1) parts[1] = parts[1].replace(/\\/g, '/'); return parts.join(SEP); };
const placeOf = key => keyOf(key).split(SEP).slice(0, 2).join(SEP);
const projectOf = key => String(key).split(SEP)[0];

/** The saved grades as a Map, or null when there is no file. Throws when the file cannot be used. */
function readSaved(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`Cannot read ${file}: ${e.message}`); }
  let data;
  try { data = JSON.parse(text); } catch {
    throw new Error(`${file} is not valid JSON${/^<{7} /m.test(text) ? ': it has merge conflict markers' : ''}. Fix it, or restore it from git.`);
  }
  if (!data || typeof data.grades !== 'object' || !data.grades || Array.isArray(data.grades)) throw new Error(`${file} holds no grades. Create it with: npx mustfail save`);
  return new Map(Object.entries(data.grades).map(([k, g]) => [keyOf(k), String(g)]));
}

// One test per line, sorted, with no dates or versions: a diff shows only grades that moved.
function writeSaved(file, grades) {
  const sorted = [...grades].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  fs.writeFileSync(file, JSON.stringify({ about: ABOUT, grades: Object.fromEntries(sorted) }, null, 2) + '\n');
}

function direction(from, to) {
  if (from === to) return 'same';
  const a = RANK[from], b = RANK[to];
  return a === undefined || b === undefined ? 'other' : b > a ? 'stronger' : 'weaker';
}

// Whether Playwright arguments may leave out tests of the projects that ran (a file, --grep, --shard…). Flags
// known not to are listed; anything else counts as narrowing, so `save` never drops a test it did not see.
function narrows(extra) {
  const plain = ['--headed', '--quiet', '--fully-parallel'], withValue = ['--project', '--workers', '-j', '--timeout', '--output', '--trace'];
  for (let i = 0; i < extra.length; i++) {
    const flag = extra[i].split('=')[0];
    if (plain.includes(extra[i])) continue;
    if (!withValue.includes(flag)) return true;
    if (flag === extra[i]) i++;
  }
  return false;
}

/**
 * The saved grades after a run. Tests the run did not cover keep theirs. A test is dropped as deleted or renamed
 * only where the run would have shown it: anywhere in its project after a full run, in the files graded after a
 * --changed run, and nowhere when Playwright arguments narrowed the run.
 */
function update(saved, report) {
  const meta = report.meta || {}, results = report.results || [];
  const now = new Map(results.map(r => [keyOf(r.key), r.grade]));
  const covered = new Set(results.map(r => (meta.scope === 'changed' ? placeOf : projectOf)(r.key)));
  const next = new Map(saved || []);
  const out = { grades: next, added: 0, changed: 0, removed: 0, lowered: [] };
  if (!meta.filtered) {
    for (const k of saved ? saved.keys() : []) {
      if (!now.has(k) && covered.has((meta.scope === 'changed' ? placeOf : projectOf)(k))) { next.delete(k); out.removed++; }
    }
  }
  for (const r of results) {
    const k = keyOf(r.key), had = next.get(k);
    if (had === undefined) out.added++;
    else if (had !== r.grade) {
      out.changed++;
      if (direction(had, r.grade) !== 'stronger') out.lowered.push({ ...r, from: had });
    }
    next.set(k, r.grade);
  }
  return out;
}

/**
 * A run against the saved grades. `weaker` always fails the run. `failing` holds tests at a grade in `grades`
 * (what --fail-on lists beside "weaker") that they were not saved at: new tests, and ones that could not be ranked
 * before. A test that improved never fails.
 */
function check(saved, results, grades = []) {
  const out = { weaker: [], failing: [], stronger: [], unranked: [], added: 0 };
  for (const r of results) {
    const from = saved.get(keyOf(r.key));
    const item = { title: r.title, file: r.file, line: r.line, from, to: r.grade };
    const move = from === undefined ? 'new' : direction(from, r.grade);
    if (move === 'new') out.added++;
    if (move === 'weaker') out.weaker.push(item);
    else if (move === 'stronger') out.stronger.push(item);
    else if (move !== 'same' && grades.includes(r.grade)) out.failing.push(item);
    else if (move === 'other') out.unranked.push(item);
  }
  return out;
}

const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;

function checkLines(c, file) {
  const failed = c.weaker.length + c.failing.length;
  const out = [];
  const list = items => { for (const t of items) out.push(`  ${t.file}:${t.line}  ${t.title}: ${t.from ? `${t.from} -> ${t.to}` : `new, ${t.to}`}`); };
  if (c.weaker.length) { out.push(`--fail-on weaker: ${n(c.weaker.length, 'test')} got weaker than in ${file}.`); list(c.weaker); }
  if (c.failing.length) { out.push(`--fail-on: ${n(c.failing.length, 'test')} at a grade you listed, and not saved at it in ${file}.`); list(c.failing); }
  if (!failed) out.push(`No test got weaker than in ${file}.`);
  if (c.unranked.length) { out.push(`Became or stopped being measurable (not counted as weaker): ${n(c.unranked.length, 'test')}.`); list(c.unranked); }
  if (!failed && (c.stronger.length || c.added)) {
    const parts = [...(c.stronger.length ? [`${n(c.stronger.length, 'test')} stronger than saved`] : []), ...(c.added ? [`${n(c.added, 'test')} not saved yet`] : [])];
    out.push(`${parts.join(', ')}. To save the grades of this run: npx mustfail save, then commit ${file}.`);
  }
  if (failed) out.push(`If a lower grade is intended, save it with npx mustfail save and commit ${file}.`);
  return out;
}

module.exports = { FILE, readSaved, writeSaved, update, narrows, check, checkLines };
