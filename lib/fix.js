'use strict';
// `mustfail fix`: applies the suggestions from the last run that are mechanical (a line rewritten in
// place, a check added at the end of a test, a line inserted after another) to the test files.
// Every edit names the exact line it expects; if the file changed since the run, that suggestion is
// skipped, never forced. A suggestion is applied whole or not at all. Nothing that needs judgment
// (where a save starts, how to fix a helper that throws) is applied: those are listed for you.
const fs = require('fs');
const path = require('path');

const splitAt = at => { const m = /^(.*):(\d+)$/.exec(at || ''); return m ? { file: m[1], line: +m[2] } : null; };
const indentOf = l => (/^\s*/.exec(l) || [''])[0];

// The line holding the `}` that closes the test's body, for a test whose call starts on `startLine`
// (1-based). Skips strings, template literals and comments. -1 when it cannot be found.
function testBodyEnd(lines, startLine) {
  const src = lines.slice(startLine - 1).join('\n');
  const arrow = src.search(/=>\s*\{|function\s*\w*\s*\([^)]*\)\s*\{/);
  if (arrow < 0) return -1;
  let i = src.indexOf('{', arrow), depth = 0;
  const tpl = []; // brace depth at each `${` inside a template literal
  for (; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { i = src.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (c === '/' && n === '*') { i = src.indexOf('*/', i + 2); if (i < 0) return -1; i++; continue; }
    if (c === "'" || c === '"') { for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++; continue; }
    if (c === '`' || (c === '}' && tpl.length && tpl[tpl.length - 1] === depth)) {
      if (c === '}') tpl.pop();
      for (i++; i < src.length; i++) {
        if (src[i] === '\\') { i++; continue; }
        if (src[i] === '`') break;
        if (src[i] === '$' && src[i + 1] === '{') { tpl.push(depth); i++; break; }
      }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return startLine - 1 + src.slice(0, i).split('\n').length - 1;
  }
  return -1;
}

// Turns one suggestion's edits into concrete line operations, or a reason it cannot be applied.
function plan(sug, read) {
  const ops = [];
  for (const e of sug.edits || []) {
    if (e.op === 'insert-end-of-test') {
      const lines = read(e.file); if (!lines) return { skip: `cannot read ${e.file}` };
      const end = testBodyEnd(lines, e.line);
      if (end < 0) return { skip: `cannot find the end of the test at ${e.file}:${e.line}` };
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

// results: report.json's results; root: folder the suggestion paths are relative to.
// Returns { applied: [{title, kind, files}], skipped: [{title, kind, why, reason}], changed: {file: newText} }.
function fixAll(results, root, { write = true } = {}) {
  const cache = new Map();
  const read = f => {
    if (!cache.has(f)) { try { cache.set(f, fs.readFileSync(path.resolve(root, f), 'utf8').split(/\r?\n/)); } catch { cache.set(f, null); } }
    return cache.get(f);
  };
  const applied = [], skipped = [], allOps = [];
  const seen = new Set();
  for (const r of results) for (const s of r.suggestions || []) {
    const key = JSON.stringify(s.edits || s.code);
    if (seen.has(key)) continue; // the same helper line suggested for several tests
    seen.add(key);
    if (!s.edits) { skipped.push({ title: r.title, file: r.file, kind: s.kind, why: s.why, reason: 'needs your judgment' }); continue; }
    const p = plan(s, read);
    if (p.skip) { skipped.push({ title: r.title, file: r.file, kind: s.kind, why: s.why, reason: p.skip }); continue; }
    // Two suggestions must not touch the same line.
    if (p.ops.some(o => allOps.some(x => x.file === o.file && x.idx === o.idx && (x.kind !== 'insert' || o.kind !== 'insert')))) {
      skipped.push({ title: r.title, file: r.file, kind: s.kind, why: s.why, reason: 'touches a line another fix changes' }); continue;
    }
    p.ops.forEach((o, i) => allOps.push({ ...o, order: allOps.length + i }));
    applied.push({ title: r.title, file: r.file, kind: s.kind, files: [...new Set(p.ops.map(o => o.file))] });
  }
  // Bottom-up per file, so earlier line numbers stay valid; inserts at one spot keep suggestion order.
  const changed = {};
  for (const file of new Set(allOps.map(o => o.file))) {
    const lines = read(file).slice();
    const ops = allOps.filter(o => o.file === file).sort((a, b) => b.idx - a.idx || b.order - a.order);
    for (const o of ops) {
      if (o.kind === 'replace') lines[o.idx] = o.text;
      else if (o.kind === 'delete') lines.splice(o.idx, 1);
      else lines.splice(o.idx, 0, ...o.text.split('\n').map(t => o.indent + t.trim()));
    }
    changed[file] = lines.join('\n');
    if (write) fs.writeFileSync(path.resolve(root, file), changed[file]);
  }
  return { applied, skipped, changed };
}

module.exports = { fixAll, _internal: { testBodyEnd, plan } };
