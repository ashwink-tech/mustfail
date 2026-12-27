'use strict';
// `--changed`: the assertions whose expected value the branch edited, `toHaveText('42')` to `toHaveText('43')`. Such a
// test keeps its grade, since it still catches a wrong value; only a person can say whether the new answer is the right one.
// So this warns, and never fails a run. It reads source text: where it cannot tell that two assertions are the same
// one before and after, it says nothing.
const fs = require('fs');
const path = require('path');
const { changedFiles, fileAt } = require('./changed');
const { skipLiteral } = require('./fix');

const LITERAL_WORD = /^(true|false|null|undefined|NaN|Infinity)$/;
const OPEN = new Set(['(', '[', '{']), CLOSE = new Set([')', ']', '}']);

// A snapshot written in a template literal, without the indentation all its lines share: moving the test's code to another
// depth does not change what it expects.
function unindent(raw) {
  if (!raw.startsWith('`\n')) return raw;
  const lines = raw.split('\n').slice(1), indent = Math.min(...lines.slice(0, -1).filter(l => l.trim()).map(l => /^\s*/.exec(l)[0].length));
  return ['`', ...lines.map((l, i) => (i === lines.length - 1 ? l.trim() : l.slice(indent).trimEnd()))].join('\n');
}

// The source as tokens, without spaces and comments: { v, start, end, lit }. `lit` marks a literal value. 'a' and "a"
// come out the same, so a formatter's changes are not changes here.
function tokens(src) {
  const out = [], tpl = [];
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    if (/\s/.test(src[i])) continue;
    const end = skipLiteral(src, i, depth, tpl);
    if (end !== i) {
      if (src[i] === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = end; continue; }
      let to = end + 1;
      if (src[i] === '/') while (/[a-z]/.test(src[to] || '')) to++; // a regular expression's flags
      const raw = unindent(src.slice(i, to)), body = raw.slice(1, -1);
      const plain = /^(['"`])[^]*\1$/.test(raw) && !/['"`\\]/.test(body) && !body.includes('${');
      out.push({ v: plain ? `'${body}'` : raw, start: i, end: to, lit: true });
      i = to - 1;
      continue;
    }
    const m = /^(?:\d[\w.]*|[\w$\u0080-\uffff]+)/.exec(src.slice(i, i + 200));
    if (m) {
      out.push({ v: m[0], start: i, end: i + m[0].length, lit: /^\d/.test(m[0]) || LITERAL_WORD.test(m[0]) });
      i += m[0].length - 1;
      continue;
    }
    if (src[i] === '{') depth++; else if (src[i] === '}') depth--;
    out.push({ v: src[i], start: i, end: i + 1, lit: false });
  }
  return out;
}

// The index of the bracket that closes the one at `i`, or -1.
function closing(toks, i) {
  for (let k = i, d = 0; k < toks.length; k++) {
    if (toks[k].lit) continue;
    if (OPEN.has(toks[k].v)) d++; else if (CLOSE.has(toks[k].v) && --d === 0) return k;
  }
  return -1;
}

function splitArgs(toks) {
  const out = [[]];
  let d = 0;
  for (const t of toks) {
    if (!t.lit && OPEN.has(t.v)) d++; else if (!t.lit && CLOSE.has(t.v)) d--;
    if (!t.lit && t.v === ',' && d === 0) out.push([]); else out[out.length - 1].push(t);
  }
  return out.filter(a => a.length);
}

// An options object that says how to compare, not what to expect: { timeout: 5000 }.
const HOW = new Set(['timeout', 'intervals', 'ignoreCase', 'useInnerText']);
const onlyHow = arg => arg[0].v === '{' && splitArgs(arg.slice(1, -1)).every(p => HOW.has(p[0].v));
// Their argument names a file or holds settings; the expected value is not in the source.
const NOT_IN_SOURCE = /^(toHaveScreenshot|toMatchSnapshot|toPass)$/;
const OPPOSITE = { toBeHidden: 'toBeVisible', toBeDisabled: 'toBeEnabled' };
// These expect the text the locator looks for: expect(page.getByText('Paid')).toBeVisible().
const PRESENCE = /^(toBeVisible|toBeAttached|toBeInViewport)$/;
const names = (toks, i) => (toks[i - 1]?.v === '(' && toks[i - 2]?.v === 'getByText') || (toks[i - 1]?.v === ':' && /^(name|hasText)$/.test(toks[i - 2]?.v || ''));

// `const TOTAL = '42.00'`, for names that hold one value in the whole file.
function constants(toks) {
  const out = new Map(), differ = new Set();
  toks.forEach((t, i) => {
    if (t.v !== 'const' || t.lit || toks[i + 2]?.v !== '=') return;
    const name = toks[i + 1].v;
    const k = toks[i + 3]?.v === '-' ? i + 4 : i + 3, after = toks[k + 1];
    const whole = !after || /^(;|as|const|let|export|import|test|function|async|await|return|\})$/.test(after.v);
    const value = toks[k]?.lit && whole ? toks.slice(i + 3, k + 1).map(x => x.v).join('') : null;
    if (value === null || (out.has(name) && out.get(name).value !== value)) differ.add(name);
    out.set(name, { value, at: [...(out.get(name)?.at || []), i + 1] });
  });
  for (const n of differ) out.delete(n);
  return out;
}

// The assertions of a file in order, and the tests they sit in: { test, body, asserts }[]. The first has no test: it is
// what comes before any (in a page object, everything).
function read(src) {
  const toks = tokens(src), lines = src.split('\n').map(l => l.trim());
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  const lineOf = pos => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= pos) lo = m; else hi = m - 1; } return lo; };
  const consts = constants(toks), inArgs = new Set();
  const groups = [{ test: null, from: 0, asserts: [] }];
  toks.forEach((t, i) => {
    if (t.lit) return;
    // test('title', ...), test.only(...), test.describe(...), and a fixture's own name for it (authTest).
    if (/^(it|setup|describe|\w*[tT]est)$/.test(t.v) && toks[i - 1]?.v !== '.') {
      let k = i + 1;
      while (toks[k]?.v === '.' && /^(only|skip|fixme|fail|slow|describe|serial|parallel)$/.test(toks[k + 1]?.v || '')) k += 2;
      if (toks[k]?.v === '(' && toks[k + 1]?.lit && toks[k + 2]?.v === ',') groups.push({ test: toks[k + 1].v, from: lineOf(t.start), asserts: [] });
      return;
    }
    if (t.v !== 'expect' || toks[i - 1]?.v === '.') return;
    let k = i + 1;
    if (toks[k]?.v === '.' && /^(soft|poll)$/.test(toks[k + 1]?.v || '')) k += 2;
    if (toks[k]?.v !== '(') return;
    const shut = closing(toks, k);
    if (shut < 0) return;
    const subject = splitArgs(toks.slice(k + 1, shut))[0];
    let not = false;
    k = shut + 1;
    while (toks[k]?.v === '.' && /^(not|resolves|rejects)$/.test(toks[k + 1]?.v || '')) { if (toks[k + 1].v === 'not') not = !not; k += 2; }
    let matcher = toks[k]?.v === '.' ? toks[k + 1]?.v : null;
    if (!subject || !/^to[A-Z]/.test(matcher || '') || NOT_IN_SOURCE.test(matcher) || toks[k + 2]?.v !== '(') return;
    const last = closing(toks, k + 2);
    if (last < 0) return;
    if (OPPOSITE[matcher]) { matcher = OPPOSITE[matcher]; not = !not; }
    for (let a = k + 3; a < last; a++) inArgs.add(a);
    const args = splitArgs(toks.slice(k + 3, last)).filter(a => !onlyHow(a)).flat();
    const presence = PRESENCE.test(matcher) && !args.length;
    const shown = presence ? subject.filter((_, x) => subject[x].lit && names(subject, x)) : [];
    groups[groups.length - 1].asserts.push({ matcher, not, presence, args, shown: shown.map(x => x.v).join(),
      subject: subject.map(x => (shown.includes(x) ? '…' : x.v)).join(' '),
      line: lineOf(t.start), endLine: lineOf(toks[last].start), source: src.slice(t.start, toks[last].end).replace(/\s+/g, ' ') });
  });
  // A constant the test also types into the page is its input: with another value there, the test expects another one too.
  const uses = new Set();
  toks.forEach((t, i) => { if (consts.get(t.v) && !inArgs.has(i) && !consts.get(t.v).at.includes(i)) uses.add(t.v); });
  groups.forEach((g, i) => {
    g.body = lines.slice(g.from + (g.test ? 1 : 0), groups[i + 1]?.from ?? lines.length).filter(l => l && !/^[\s)};]*$/.test(l) && !l.includes('expect'));
    for (const a of g.asserts) {
      const known = a.args.map(t => (!t.lit && consts.has(t.v) ? t.v : null));
      a.values = a.args.map((t, x) => (known[x] ? consts.get(known[x]).value : t.lit ? t.v : null)).filter(v => v !== null).join();
      // A minus sign belongs to its number.
      a.values += a.args.filter((t, x) => t.v === '-' && a.args[x + 1]?.lit).map(() => '-').join('');
      const named = [...new Set(known.filter(Boolean))];
      if (named.length) a.source += ` with ${named.map(n => `${n} = ${consts.get(n).value}`).join(', ')}`;
      a.input = named.some(n => uses.has(n));
      a.words = a.args.map(t => t.v).join(' ');
      a.same = [a.subject, a.shown, a.not, a.matcher, a.words, a.values].join('\0');
      a.near = [lines.slice(0, a.line).findLast(Boolean), lines.slice(a.endLine + 1).find(Boolean)];
    }
  });
  return groups;
}

// Whether `b` is assertion `a` with another expected value.
function edited(a, b) {
  if (a.subject !== b.subject || a.presence !== b.presence) return false;
  if (a.matcher === b.matcher && a.not !== b.not) return a.values === b.values && a.shown === b.shown;
  if (a.presence) return a.matcher === b.matcher && a.shown !== b.shown;
  if (a.input && b.input && a.words === b.words) return false;
  // A value matcher replaced by toBeVisible() is a dropped check, which grades show; it expects no other value.
  return a.not === b.not && a.values !== b.values && (a.matcher === b.matcher || (a.args.length > 0 && b.args.length > 0));
}

// The longest run of pairs, in order, that `equal` accepts: [index in a, index in b][].
function common(a, b, equal) {
  const len = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i][j] = equal(a[i], b[j]) ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (equal(a[i], b[j])) out.push([i++, j++]); else if (len[i + 1][j] >= len[i][j + 1]) i++; else j++;
  }
  return out;
}

// The edited assertions of one test. The ones left as they were divide it into stretches, and only assertions in the same
// stretch can be one and the same: otherwise a check deleted at the top and one added at the end would read as an edit.
function editsIn(olds, news) {
  const kept = common(olds, news, (a, b) => a.same === b.same);
  const oldKept = new Set(kept.map(p => p[0])), newKept = new Set(kept.map(p => p[1]));
  // One that only moved is no edit either.
  news.forEach((b, j) => {
    if (newKept.has(j)) return;
    const i = olds.findIndex((a, x) => !oldKept.has(x) && a.same === b.same);
    if (i >= 0) { oldKept.add(i); newKept.add(j); }
  });
  const out = [];
  let i = 0, j = 0;
  for (const [ei, ej] of [...kept, [olds.length, news.length]]) {
    const free = news.slice(j, ej).filter((_, x) => !newKept.has(j + x));
    for (const a of olds.slice(i, ei).filter((_, x) => !oldKept.has(i + x))) {
      const score = b => (a.matcher === b.matcher ? 1 : 0) + a.near.filter((l, x) => l !== undefined && l === b.near[x]).length;
      const best = free.filter(b => edited(a, b)).sort((x, y) => score(y) - score(x))[0];
      if (best) { free.splice(free.indexOf(best), 1); out.push([a, best]); }
    }
    i = ei + 1; j = ej + 1;
  }
  return out;
}

// Tests by title, then the renamed ones: "total is 42" often becomes "total is 43" in the same edit. Those must share at
// least half of their other lines.
function samePairs(olds, news) {
  const pairs = [], left = [...news], renamed = [];
  for (const o of olds) {
    const i = left.findIndex(g => g.test === o.test);
    if (i < 0) renamed.push(o); else pairs.push([o, left.splice(i, 1)[0]]);
  }
  for (const o of renamed) {
    const alike = g => (g.test === null ? 0 : o.body.filter(l => g.body.includes(l)).length / Math.max(o.body.length, g.body.length, 1));
    const best = left.map(g => [alike(g), g]).sort((a, b) => b[0] - a[0])[0];
    if (best && best[0] >= 0.5) pairs.push([o, left.splice(left.indexOf(best[1]), 1)[0]]);
  }
  return pairs;
}

/** The assertions of one file whose expected value differs: { line, endLine, test, before, after }[], lines from 1. */
function editedAssertions(before, after) {
  const lf = s => s.replace(/\r\n/g, '\n'); // git may write \r\n on Windows
  return samePairs(read(lf(before)), read(lf(after))).flatMap(([o, g]) => editsIn(o.asserts, g.asserts).map(([a, b]) => ({
    line: b.line + 1, endLine: b.endLine + 1, test: g.test && g.test.replace(/^(['"`])([^]*)\1$/, '$2'), before: a.source, after: b.source })))
    .sort((a, b) => a.line - b.line);
}

const real = f => { try { return fs.realpathSync.native(f); } catch { return path.resolve(f); } };

/**
 * `rows` are the run's, baseline and faults: only fault runs say where a plain expect(n).toBe(1) sits.
 * The expected values changed since `commit`, in the files this run used: the spec files, and the helpers whose
 * assertions ran. Files of other test tools in the repository are left out that way.
 * Returns { file, line, test, before, after }[], `file` relative to `rootDir`. `test` is the test's title,
 * "3 tests" for a helper that several ran, or null when none did.
 */
function expectedChanges({ commit, cwd, rootDir, rows }) {
  const ran = new Map(); // real path -> { file, at: Map of line -> titles }
  const byName = new Map();
  const use = file => {
    if (!byName.has(file)) {
      const key = real(path.resolve(rootDir, file));
      if (!ran.has(key)) ran.set(key, { file, at: new Map() });
      byName.set(file, ran.get(key));
    }
    return byName.get(file);
  };
  for (const r of rows) {
    use(r.file);
    for (const e of [...(r.expects || []), ...(r.traffic?.asserted || [])]) {
      const m = /^(.*):(\d+)$/.exec(e.at || '');
      if (!m) continue;
      const { at } = use(m[1]);
      if (!at.has(+m[2])) at.set(+m[2], new Set());
      at.get(+m[2]).add(r.title);
    }
  }
  const out = [];
  for (const c of changedFiles(commit, cwd)) {
    const used = ran.get(real(c.file));
    const before = used && fileAt(commit, c.was, cwd);
    if (!before) continue;
    for (const { endLine, ...e } of editedAssertions(before, fs.readFileSync(c.file, 'utf8'))) {
      const titles = new Set([...used.at].filter(([l]) => l >= e.line && l <= endLine).flatMap(([, t]) => [...t]));
      out.push({ file: used.file, ...e, test: titles.size > 1 ? `${titles.size} tests` : [...titles][0] || e.test });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

/** Both sides cut to `max` characters, starting a little before they differ, so that a long list still shows what changed. */
function clipPair(before, after, max = 160) {
  const a = [...before], b = [...after];
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  const cut = s => { const from = s.length > max ? Math.max(0, Math.min(same - 40, s.length - max)) : 0; return (from ? '…' : '') + s.slice(from, from + max).join('') + (from + max < s.length ? '…' : ''); };
  return [cut(a), cut(b)];
}

const SHOWN = 20;
/** The warning for the log. */
function expectedLines(changes) {
  if (!changes.length) return [];
  const out = [`Warning: this branch changed the expected value of ${changes.length} assertion${changes.length === 1 ? '' : 's'}. Check that the new answer is right, and not only what the app shows now. This does not fail the run.`];
  for (const c of changes.slice(0, SHOWN)) {
    const [before, after] = clipPair(c.before, c.after);
    out.push(`  ${c.file}:${c.line}${c.test ? `  ${c.test}` : ''}`, `      - ${before}`, `      + ${after}`);
  }
  if (changes.length > SHOWN) out.push(`  and ${changes.length - SHOWN} more, in report.json`);
  return out;
}

module.exports = { expectedChanges, editedAssertions, expectedLines, clipPair };
