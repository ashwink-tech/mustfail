'use strict';
// `mustfail upload --send-fixes`: the edits `mustfail fix` would make for each decorative or weak test, so that mustfail
// cloud can open a pull request with them. Off unless asked for: the edits are code, and can hold values the page showed.
//
// Each edit names its line and what the line says now, and each file the git blob it was read from. The server applies them
// only to that very blob, so a file that changed since the run is never edited by guesswork.
const path = require('path');
const { fixAll } = require('./fix');
const { git, topOf, pathIn } = require('./repo');

const SENT = new Set(['decorative', 'weak']);
const MAX_BYTES = 20_000; // for one test
const MAX_ALL = 2_000_000; // for the whole upload, which the server takes up to 8 MB of

// The file's path in the repository and its blob in HEAD; null when git does not have the file as it is on disk.
function committed(file, top) {
  const rel = pathIn(top, file);
  if (!rel) return null;
  const blob = (git(['rev-parse', '--verify', '--quiet', `HEAD:${rel}`], top) || '').trim();
  const now = (git(['hash-object', '--', rel], top) || '').trim();
  return blob && blob === now ? { path: rel, blob } : null;
}

/**
 * The fix for each test that has one, as a Map from result key to { kinds, files: [{ path, blob, edits }] }. An edit is
 * { op: 'replace' | 'delete' | 'insert', line, before, text }; an insert goes above its line.
 * @param {any[]} results @param {{ cwd: string, root?: string }} where root: the report's meta.root, as in authors.js.
 */
function fixesOf(results, { cwd, root = '.' }) {
  const found = new Map();
  const weak = results.filter(r => SENT.has(r.grade) && (r.suggestions || []).some(s => s.edits));
  const top = weak.length ? topOf(cwd) : null;
  if (!top) return { found, weak: weak.length };
  const dir = path.resolve(cwd, root);
  const known = new Map();
  const blobOf = f => {
    if (!known.has(f)) known.set(f, committed(path.resolve(dir, f), top));
    return known.get(f);
  };
  let left = MAX_ALL;
  for (const r of weak) {
    const { applied, edits } = fixAll([r], dir, { write: false });
    const files = Object.entries(edits).map(([f, list]) => ({ at: blobOf(f), list }));
    if (!files.length || files.some(f => !f.at || f.list.some(e => e.before === undefined))) continue;
    const fix = { kinds: [...new Set(applied.map(a => a.kind))], files: files.map(f => ({ ...f.at, edits: f.list })) };
    const size = Buffer.byteLength(JSON.stringify(fix));
    if (size > MAX_BYTES || size > left) continue;
    left -= size;
    found.set(r.key, fix);
  }
  return { found, weak: weak.length };
}

module.exports = { fixesOf };
