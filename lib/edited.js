'use strict';
// Which tests in a spec file the branch wrote or edited, by the lines git says changed. A changed import, hook or
// constant selects the file (changed.js), but makes none of its tests new.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { testBodyEnd } = require('./fix');

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.error?.message || '').trim()}`);
  return r.stdout;
}

/** The changed line ranges of a file since a commit, as [first, last]; null when the whole file is new. */
function changedLines(commit, file) {
  const cwd = path.dirname(file), name = path.basename(file);
  if (!git(['ls-files', '--', `:(literal)${name}`], cwd)) return null; // not tracked yet
  // A renamed file is compared with the one it was, or every test in it would read as new.
  const top = git(['rev-parse', '--show-toplevel'], cwd).trim(), prefix = git(['rev-parse', '--show-prefix'], cwd).replace(/\n$/, '');
  const moves = git(['diff', '--name-status', '-z', '-M', '--diff-filter=R', commit], top).split('\0'); // R100, old name, new name, ...
  let from = null;
  for (let i = 0; i + 2 < moves.length; i += 3) if (moves[i + 2] === prefix + name) from = moves[i + 1];
  // -w: a test that was only indented again is not edited.
  const diff = git(['diff', '-U0', '-w', '-M', '--no-color', '--no-ext-diff', commit, '--', ...(from ? [`:(literal)${from}`] : []), `:(literal)${prefix}${name}`], top);
  return [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].map(([, start, count]) => {
    const first = +start, n = count === undefined ? 1 : +count;
    // Lines only taken away: the change sits between two lines, and is in a test when both are.
    return n ? { first, last: first + n - 1 } : { first, last: first + 1, gap: true };
  });
}

/** Of the tests starting on these lines, the ones whose own lines changed. */
function editedTests(source, starts, changes) {
  const lines = source.split('\n'), sorted = [...new Set(starts)].sort((a, b) => a - b);
  return new Set(sorted.filter((start, i) => {
    const next = sorted[i + 1] ? sorted[i + 1] - 1 : lines.length;
    const close = testBodyEnd(lines, start);
    const end = Math.min(close ? close.idx + 1 : next, next);
    return changes.some(c => (c.gap ? c.first >= start && c.last <= end : c.first <= end && c.last >= start));
  }));
}

/** The lines of the tests a branch wrote or edited in one spec file, out of the tests that start on `starts`. */
function editedSince(commit, file, starts) {
  const changes = changedLines(commit, file);
  return changes ? editedTests(fs.readFileSync(file, 'utf8'), starts, changes) : new Set(starts);
}

module.exports = { editedSince, _internal: { editedTests, changedLines } };
