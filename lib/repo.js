'use strict';
// The git repository the tests are in: running git, and a file's path in the repository.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function git(args, cwd, timeout = 20_000) {
  try {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
  } catch { return null; }
}

// The top folder of the repository `cwd` is in, or null. git gives the real path; a folder reached through a link
// (macOS's /var is /private/var) or a short Windows name (RUNNER~1) must match it.
function topOf(cwd) {
  const shown = (git(['rev-parse', '--show-toplevel'], cwd) || '').trim();
  return shown ? fs.realpathSync.native(shown) : null;
}

// A file's path from the top folder, with forward slashes, as git names it; null when the file is not there or is outside.
function pathIn(top, file) {
  if (!fs.existsSync(file)) return null;
  const rel = path.relative(top, fs.realpathSync.native(file)).split(path.sep).join('/');
  return rel && !rel.startsWith('../') && !path.isAbsolute(rel) ? rel : null;
}

module.exports = { git, topOf, pathIn };
