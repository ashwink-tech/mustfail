'use strict';
// Who made the assertion that failed: the test itself, or a helper it called. Reads the user's source files.
const fs = require('fs'), path = require('path');

// The failed assertion's call site, when the reporter recorded it (alpha.30 on). inSpec false = the
// assertion sits in a helper the test called, often a page object checking its own setup.
const failedExpect = row => (row.expects || []).find(e => e.failed);
// The name of the function an assertion sits in, read from the source at the recorded line.
const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'await', 'expect', 'test', 'describe', 'step']);
function enclosingName(at, rootDir, srcCache = new Map()) {
  const m = /^(.*):(\d+)$/.exec(at || ''); if (!m) return null;
  const file = path.resolve(rootDir || '.', m[1]);
  if (!srcCache.has(file)) { try { srcCache.set(file, fs.readFileSync(file, 'utf8').split(/\r?\n/)); } catch { srcCache.set(file, null); } }
  const lines = srcCache.get(file); if (!lines) return null;
  const re = [
    // method or function declaration: name(args) [: Type] {   (also single-line bodies, or params split over lines)
    /^\s*(?:(?:public|private|protected|static|readonly|export|async)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\((?:[^;]*\)\s*(?::[^={;]+)?\{.*|[^)]*)$/,
    // arrow assigned to a variable or class field: name = async (args) =>
    /^\s*(?:(?:export|const|let|var|public|private|protected|static|readonly)\s+)*([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
    /function\s+([A-Za-z_$][\w$]*)\s*\(/];
  for (let i = Math.min(+m[2] - 1, lines.length - 1); i >= 0; i--) {
    for (const r of re) { const x = r.exec(lines[i]); if (x && !NOT_A_NAME.has(x[1])) return x[1]; }
  }
  return null;
}
// A helper named for checking (expectTaskTitle, verifyRow, assertSaved) holds the test's own check moved
// into a page object. Any other helper (createUser, waitForRow, seedProducts) is doing setup.
// The verb may lead (expectRow) or follow a feature prefix (cartExpectItemsAbsent).
const CHECK_HELPER = /^(expect|verify|assert|validate|should)|(Expect|Verify|Assert|Validate|Should)/;

/** For one report: finds the setup helper a run's failed assertion sits in, as { at, name }, or null for the test's own check. */
function helperFinder(rootDir) {
  const srcCache = new Map();
  return row => {
    const e = failedExpect(row); if (!e || e.inSpec !== false) return null;
    const name = enclosingName(e.at, rootDir, srcCache);
    // Source not readable (moved, or graded on another machine): say nothing rather than guess "setup".
    if (!name || CHECK_HELPER.test(name)) return null;
    return { at: e.at, name };
  };
}

module.exports = { helperFinder, enclosingName, CHECK_HELPER };
