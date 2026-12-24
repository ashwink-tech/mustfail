'use strict';
// Saved grades (`mustfail save`, `--fail-on weaker`): a file the team commits, holding the grade each test is
// known to have, so CI fails when a test gets weaker and not for the backlog that was there before.
// Not called a baseline: in mustfail that is the two runs with no fault (.mustfail/baseline.json).
const fs = require('fs');
const { RANK } = require('./compare');
const { plain } = require('./colour');
const { SEP, OUTAGE_TAG } = require('./shared');

const FILE = 'mustfail-grades.json';
const ABOUT = 'Grades saved by `npx mustfail save`. `npx mustfail run --fail-on weaker` fails when a test drops below its grade here.';

// Test keys name the spec file after the project. Slashes only, so a file saved on Windows works in CI on Linux.
// Reasons that say how a run went, not what a test is: it failed or wavered with no fault, or was skipped.
const ONE_RUN = /^(Fails without any fault|Unstable: |The test skipped itself)/;
const failedClean = r => /^Fails without any fault/.test(r.reason || '');
/** Whether most tests failed with no fault at all: the app was down or the suite is broken, so the grades say nothing. */
const mostlyBroken = results => results.filter(failedClean).length * 2 > results.length;

const keyOf = key => { const parts = String(key).split(SEP); if (parts.length > 1) parts[1] = parts[1].replace(/\\/g, '/'); return parts.join(SEP); };
const placeOf = key => keyOf(key).split(SEP).slice(0, 2).join(SEP);
const projectOf = key => String(key).split(SEP)[0];

/**
 * The saved grades as a Map, or null when there is no file. Throws when the file cannot be used. Its `experimental`
 * lists the experimental faults they were graded with, and `tagged` the tests graded with their @survives-outage tag.
 */
function readSaved(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`Cannot read ${file}: ${e.message}`); }
  let data;
  try { data = JSON.parse(text); } catch {
    throw new Error(`${file} is not valid JSON${/^<{7} /m.test(text) ? ': it has merge conflict markers' : ''}. Fix it, or restore it from git.`);
  }
  if (!data || typeof data.grades !== 'object' || !data.grades || Array.isArray(data.grades)) throw new Error(`${file} holds no grades. Create it with: npx mustfail save`);
  const out = new Map(Object.entries(data.grades).map(([k, g]) => [keyOf(k), String(g)]));
  out.experimental = Array.isArray(data.experimental) ? data.experimental.map(String) : [];
  out.tagged = new Set(Array.isArray(data.tagged) ? data.tagged.map(keyOf) : []);
  return out;
}

// One test per line, sorted, with no dates or versions: a diff shows only grades that moved.
function writeSaved(file, grades, experimental = []) {
  const sorted = [...grades].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const tagged = [...(grades.tagged || [])].sort();
  fs.writeFileSync(file, JSON.stringify({ about: ABOUT, ...(experimental.length ? { experimental } : {}), ...(tagged.length ? { tagged } : {}), grades: Object.fromEntries(sorted) }, null, 2) + '\n');
}

// An experimental fault can raise a grade, so grades from a run with it and one without do not compare: a raised test
// would read as weaker. Returns what to say, or null when they match.
function experimentalMismatch(saved, used = []) {
  const had = [...(saved.experimental || [])].sort().join(','), now = [...used].sort().join(',');
  if (had === now) return null;
  const how = x => (x ? `with --experimental ${x}` : 'without --experimental');
  return `were saved from a run ${how(had)}, and this one is ${how(now)}, which can change grades by itself`;
}

function direction(from, to) {
  if (from === to) return 'same';
  const a = RANK[from], b = RANK[to];
  return a === undefined || b === undefined ? 'other' : b > a ? 'stronger' : 'weaker';
}

// A test saved with its @survives-outage tag in use, in a run that could not use it (no upload key, as in a pull
// request from a fork): its grade differs for that reason alone. It has to be in the saved file: a tag added since then
// must not get a test past --fail-on weaker.
const tagLost = (saved, r) => r.tag === 'ignored' && !!saved && !!saved.tagged && saved.tagged.has(keyOf(r.key));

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

// Saved tests a run should have shown and did not: deleted, renamed or moved. Only where the run looked: anywhere in
// its project for a full run, in the files graded for a --changed run, nowhere when arguments narrowed the run.
function goneFrom(saved, { meta = {}, results = [] }) {
  if (meta.filtered) return [];
  const place = meta.scope === 'changed' ? placeOf : projectOf;
  const now = new Set(results.map(r => keyOf(r.key))), covered = new Set(results.map(r => place(r.key)));
  return [...saved.keys()].filter(k => !now.has(k) && covered.has(place(k)));
}

/**
 * The saved grades after a run. Tests the run did not cover keep theirs. Ones that are gone (goneFrom)
 * are dropped. A test that could not be judged this time (ONE_RUN) keeps its grade (`kept`): saving "not measurable"
 * over it would stop --fail-on weaker from ever seeing it drop. So does one graded without the tag it was saved with
 * (`keptTag`).
 */
function update(saved, report) {
  const results = report.results || [];
  const next = new Map(saved || []);
  next.tagged = new Set(saved && saved.tagged);
  const out = { grades: next, added: 0, changed: 0, removed: 0, lowered: [], kept: [], keptTag: [] };
  for (const k of saved ? goneFrom(saved, report) : []) { next.delete(k); next.tagged.delete(k); out.removed++; }
  for (const r of results) {
    const k = keyOf(r.key), had = next.get(k);
    if (tagLost(saved, r)) { if (had !== r.grade) out.keptTag.push({ ...r, from: had }); continue; }
    if (RANK[had] !== undefined && r.grade === 'not measurable' && ONE_RUN.test(r.reason || '')) { out.kept.push({ ...r, from: had }); continue; }
    if (had === undefined) out.added++;
    else if (had !== r.grade) {
      out.changed++;
      if (direction(had, r.grade) !== 'stronger') out.lowered.push({ ...r, from: had });
    }
    next.set(k, r.grade);
    if (r.tag === 'used') next.tagged.add(k); else next.tagged.delete(k);
  }
  return out;
}

/**
 * A run against the saved grades. `weaker` always fails the run. `failing` holds tests at a grade in `grades`
 * (what --fail-on lists beside "weaker") that they were not saved at: new tests, and ones that could not be ranked
 * before. A test that improved never fails, and nor does one that is `gone`: they are listed, since a renamed test
 * counts as new and so loses its saved grade. `tagLost` tests are not compared, and listed.
 */
function check(saved, report, grades = []) {
  const out = { weaker: [], failing: [], stronger: [], unranked: [], tagLost: [], added: 0, gone: goneFrom(saved, report).map(key => ({ key, from: saved.get(key) })) };
  for (const r of report.results) {
    const from = saved.get(keyOf(r.key));
    const item = { title: r.title, file: r.file, line: r.line, project: r.project, reason: r.reason, from, to: r.grade };
    const move = from === undefined ? 'new' : direction(from, r.grade);
    if (move !== 'same' && tagLost(saved, r)) { out.tagLost.push(item); continue; }
    if (move === 'new') out.added++;
    if (move === 'weaker') out.weaker.push(item);
    else if (move === 'stronger') out.stronger.push(item);
    else if (move !== 'same' && grades.includes(r.grade)) out.failing.push(item);
    else if (move === 'other') out.unranked.push(item);
  }
  return out;
}

const GONE_SHOWN = 20;
const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;

function checkLines(c, file, paint = plain) {
  const failed = c.weaker.length + c.failing.length;
  const out = [];
  const list = (items, colour = s => s) => { for (const t of items) out.push(colour(`  ${t.file}:${t.line}  ${t.title}: ${t.from ? `${t.from} -> ${t.to}` : `new, ${t.to}`}`)); };
  if (c.weaker.length) { out.push(paint.red(`--fail-on weaker: ${n(c.weaker.length, 'test')} got weaker than in ${file}.`)); list(c.weaker, paint.red); }
  if (c.failing.length) { out.push(paint.red(`--fail-on: ${n(c.failing.length, 'test')} at a grade you listed, and not saved at it in ${file}.`)); list(c.failing, paint.red); }
  if (!failed) out.push(`No ${c.tagLost.length ? 'other ' : ''}test got weaker than in ${file}.`);
  if (c.tagLost.length) { out.push(`Not compared: ${n(c.tagLost.length, 'test')} saved with the ${OUTAGE_TAG} tag, which this run could not use (see the note above).`); list(c.tagLost); }
  if (c.unranked.length) { out.push(`Became or stopped being measurable (not counted as weaker): ${n(c.unranked.length, 'test')}.`); list(c.unranked); }
  if (c.gone.length) {
    out.push(`Saved but no longer there (deleted, moved or renamed; a renamed test counts as new): ${n(c.gone.length, 'test')}.`);
    for (const t of c.gone.slice(0, GONE_SHOWN)) out.push(`  ${t.key.replace(/^ › /, '')}: was ${t.from}`);
    if (c.gone.length > GONE_SHOWN) out.push(`  and ${c.gone.length - GONE_SHOWN} more`);
  }
  if (!failed && (c.stronger.length || c.added)) {
    const parts = [...(c.stronger.length ? [`${n(c.stronger.length, 'test')} stronger than saved`] : []), ...(c.added ? [`${n(c.added, 'test')} not saved yet`] : [])];
    out.push(`${parts.join(', ')}. To save the grades of this run: npx mustfail save, then commit ${file}.`);
  }
  if (failed) out.push(`If a lower grade is intended, save it with npx mustfail save and commit ${file}.`);
  return out;
}

module.exports = { FILE, readSaved, writeSaved, update, narrows, check, checkLines, failedClean, mostlyBroken, experimentalMismatch };
