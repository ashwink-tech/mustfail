'use strict';
// `mustfail fix`: applies the suggestions from the last run that are mechanical (a line rewritten in
// place, a check added at the end of a test, a line inserted after another) to the test files.
// Every edit names the exact line it expects and the file it was made from; one whose line may be another
// by now is skipped, never forced. A suggestion is applied whole or not at all. Nothing that needs judgment
// (where a save starts, how to fix a helper that throws) is applied: those are listed for you.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');

const splitAt = at => { const m = /^(.*):(\d+)$/.exec(at || ''); return m ? { file: m[1], line: +m[2] } : null; };
const indentOf = l => (/^\s*/.exec(l) || [''])[0];

// Where the string, comment, regular expression or stretch of template literal starting at `i` ends (the index of its
// last character), or `i` when none starts there. `tpl` holds the brace depth at each open `${`.
const BEFORE_REGEX = /(^|[(,=:[!&|?{};+\-*%<>~^]|\b(return|typeof|case|in|of|await|void))\s*$/;
function skipLiteral(src, i, depth, tpl) {
  const c = src[i], n = src[i + 1];
  const to = k => (k < 0 ? src.length : k);
  if (c === '/' && n === '/') return to(src.indexOf('\n', i));
  if (c === '/' && n === '*') return to(src.indexOf('*/', i + 2) + 1 || -1);
  if (c === "'" || c === '"') { for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++; return i; }
  if (c === '/' && BEFORE_REGEX.test(src.slice(Math.max(0, i - 40), i))) {
    let set = false; // inside [...], where a / does not end it
    for (let k = i + 1; k < src.length && src[k] !== '\n'; k++) {
      if (src[k] === '\\') k++;
      else if (src[k] === '[') set = true;
      else if (src[k] === ']') set = false;
      else if (src[k] === '/' && !set) return k;
    }
    return i; // no end on this line: a division
  }
  if (c === '`' || (c === '}' && tpl.length && tpl[tpl.length - 1] === depth)) {
    if (c === '}') tpl.pop();
    for (i++; i < src.length; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '`') return i;
      if (src[i] === '$' && src[i + 1] === '{') { tpl.push(depth); return i + 1; }
    }
  }
  return i;
}

// The `}` that closes the test's body, for a test whose call starts on `startLine` (1-based): its line, counted from 0,
// and whether code comes before it on that line. null when it cannot be found.
function testBodyEnd(lines, startLine) {
  const src = lines.slice(startLine - 1).join('\n');
  const tpl = [];
  let depth = 0, inBody = false;
  for (let i = 0; i < src.length; i++) {
    const end = skipLiteral(src, i, depth, tpl);
    if (end !== i) { i = end; continue; }
    if (!inBody) {
      const open = src[i] === '=' && src[i + 1] === '>' ? /^=>\s*\{/.exec(src.slice(i, i + 200))
        : src[i] === 'f' ? /^function\s*\w*\s*\([^)]*\)\s*\{/.exec(src.slice(i)) : null;
      if (open) { inBody = true; i += open[0].length - 1; depth = 1; }
    } else if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) {
      const before = src.slice(0, i).split('\n');
      return { idx: startLine - 1 + before.length - 1, shared: before[before.length - 1].trim() !== '' };
    }
  }
  return null;
}

// What a file held, in short. Line endings aside: another checkout can have others.
const seenAs = lines => createHash('sha1').update(lines.join('\n')).digest('hex').slice(0, 16);

/**
 * Has every edit say which file it was made from (`seen`), and an added check which line its test starts with (`before`):
 * a line number alone points into another test once a line is added above it. A file saved after `since`, when the run
 * started, may not be the one the tests ran from, so its suggestions keep their code and lose their edits.
 */
function stampEdits(results, root, since = Infinity) {
  const files = new Map();
  const load = f => {
    if (!files.has(f)) {
      const abs = path.resolve(root || '.', f);
      try { files.set(f, { lines: fs.readFileSync(abs, 'utf8').split(/\r?\n/), late: fs.statSync(abs).mtimeMs > since }); } catch { files.set(f, null); }
    }
    return files.get(f);
  };
  for (const r of results) for (const s of r.suggestions || []) {
    if (!s.edits) continue;
    const of = s.edits.map(e => load(e.file || splitAt(e.at)?.file || ''));
    if (of.some(f => f?.late)) { delete s.edits; s.late = true; continue; }
    s.edits = s.edits.map((e, i) => (!of[i] ? e : { ...e, seen: seenAs(of[i].lines), ...(e.op === 'insert-end-of-test' ? { before: of[i].lines[e.line - 1] } : {}) }));
  }
}

// Whether `line` (1-based) is still the one the edit was made for: the file is the same, or the line is in its place and
// no other is like it. Tests are often alike, so the same text on the same line can be another test's.
function inPlace(e, line, lines, title) {
  if (e.seen !== undefined && e.seen === seenAs(lines)) return true;
  const cur = lines[line - 1];
  // An older report does not say how the test started; its title is on that line, as a rule.
  const same = e.before !== undefined ? cur === e.before : !!cur && !!title && cur.includes(title);
  return same && lines.filter(l => l === cur).length === 1;
}
const MOVED = file => `${file} changed since the run, and this may be another test's line now; run mustfail again`;

// Turns one suggestion's edits into concrete line operations, or a reason it cannot be applied.
function plan(sug, read, title) {
  const ops = [];
  for (const e of sug.edits || []) {
    if (e.op === 'insert-end-of-test') {
      const lines = read(e.file); if (!lines) return { skip: `cannot read ${e.file}` };
      if (!inPlace(e, e.line, lines, title)) return { skip: MOVED(e.file) };
      const close = testBodyEnd(lines, e.line);
      if (!close) return { skip: `cannot find the end of the test at ${e.file}:${e.line}` };
      // A test on one line, or one closed on its last statement's line: no line of its own to put the check before.
      if (close.shared) return { skip: `the test at ${e.file}:${e.line} ends on a line with other code` };
      const end = close.idx;
      const body = lines.slice(e.line - 1, end + 1).join('\n');
      if (e.text.split('\n').every(t => body.includes(t.trim()))) return { skip: 'already in the test' };
      const last = lines.slice(e.line, end).reverse().find(l => l.trim()) || lines[end];
      ops.push({ file: e.file, idx: end, kind: 'insert', text: e.text, indent: indentOf(last) });
      continue;
    }
    const at = splitAt(e.at); if (!at) return { skip: 'no line to edit' };
    const lines = read(at.file); if (!lines) return { skip: `cannot read ${at.file}` };
    const cur = lines[at.line - 1];
    if (cur !== e.before) return { skip: `${e.at} changed since the run` };
    if (!inPlace(e, at.line, lines)) return { skip: MOVED(at.file) };
    if (e.op === 'replace') ops.push({ file: at.file, idx: at.line - 1, kind: 'replace', text: e.after });
    else if (e.op === 'delete') ops.push({ file: at.file, idx: at.line - 1, kind: 'delete' });
    else if (e.op === 'insert-before') {
      const prev = lines.slice(Math.max(0, at.line - 3), at.line - 1);
      if (e.text.split('\n').every(t => prev.some(l => l.trim() === t.trim()))) return { skip: 'already in the file' };
      ops.push({ file: at.file, idx: at.line - 1, kind: 'insert', text: e.text, indent: indentOf(cur) });
    }
    else if (e.op === 'insert-after') {
      const next = lines.slice(at.line).join('\n');
      if (e.text.split('\n').every(t => next.split('\n').slice(0, 3).some(l => l.trim() === t.trim()))) return { skip: 'already in the file' };
      ops.push({ file: at.file, idx: at.line, kind: 'insert', text: e.text, indent: indentOf(cur) });
    } else return { skip: `unknown edit ${e.op}` };
  }
  return ops.length ? { ops } : { skip: 'nothing to apply' };
}

const indented = o => o.text.split('\n').map(t => o.indent + t.trim());

// results: report.json's results; root: folder the suggestion paths are relative to.
// Returns { applied: [{title, kind, files}], skipped: [{title, kind, why, reason}], changed: {file: newText},
// edits: {file: [{op, line, before, text}]} }, the same changes line by line, top to bottom; an insert goes above its line.
function fixAll(results, root, { write = true } = {}) {
  const cache = new Map();
  // Lines as they are on disk, each with its own \r when it has one, so a line no fix touches is written back unchanged.
  const raw = f => {
    if (!cache.has(f)) { try { cache.set(f, fs.readFileSync(path.resolve(root, f), 'utf8').split('\n')); } catch { cache.set(f, null); } }
    return cache.get(f);
  };
  const cr = l => (l !== undefined && l.endsWith('\r') ? '\r' : '');
  const read = f => raw(f) && raw(f).map(l => (cr(l) ? l.slice(0, -1) : l));
  const applied = [], skipped = [], allOps = [];
  const seen = new Set();
  for (const r of results) for (const s of r.suggestions || []) {
    const key = JSON.stringify(s.edits || s.code);
    if (seen.has(key)) continue; // the same helper line suggested for several tests
    seen.add(key);
    if (!s.edits) { skipped.push({ title: r.title, file: r.file, kind: s.kind, why: s.why, reason: s.late ? 'its file changed while mustfail ran; run mustfail again' : 'needs your judgment' }); continue; }
    const p = plan(s, read, r.title);
    if (p.skip) { skipped.push({ title: r.title, file: r.file, kind: s.kind, why: s.why, reason: p.skip }); continue; }
    // Two suggestions must not touch the same line.
    if (p.ops.some(o => allOps.some(x => x.file === o.file && x.idx === o.idx && (x.kind !== 'insert' || o.kind !== 'insert')))) {
      skipped.push({ title: r.title, file: r.file, kind: s.kind, why: s.why, reason: 'touches a line another fix changes' }); continue;
    }
    p.ops.forEach((o, i) => allOps.push({ ...o, order: allOps.length + i }));
    applied.push({ title: r.title, file: r.file, kind: s.kind, files: [...new Set(p.ops.map(o => o.file))] });
  }
  // Bottom-up per file, so earlier line numbers stay valid; inserts at one spot keep suggestion order.
  const changed = {}, edits = {};
  for (const file of new Set(allOps.map(o => o.file))) {
    const lines = raw(file).slice();
    const ops = allOps.filter(o => o.file === file).sort((a, b) => b.idx - a.idx || b.order - a.order);
    const now = read(file);
    edits[file] = ops.map(o => ({ op: o.kind, line: o.idx + 1, before: now[o.idx],
      ...(o.kind === 'delete' ? {} : { text: o.kind === 'insert' ? indented(o).join('\n') : o.text }) })).reverse();
    for (const o of ops) {
      if (o.kind === 'replace') lines[o.idx] = o.text + cr(lines[o.idx]);
      else if (o.kind === 'delete') lines.splice(o.idx, 1);
      else lines.splice(o.idx, 0, ...indented(o).map(t => t + cr(lines[o.idx - 1])));
    }
    changed[file] = lines.join('\n');
    if (write) fs.writeFileSync(path.resolve(root, file), changed[file]);
  }
  return { applied, skipped, changed, edits };
}

module.exports = { fixAll, stampEdits, testBodyEnd, skipLiteral, _internal: { testBodyEnd, plan } };
