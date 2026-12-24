'use strict';
// Checks what a release needs before it goes out, and prints its notes.
//   node test/release.js           the package holds what it should, and the changelog covers this version
//   node test/release.js --notes   this version's part of the changelog, for the GitHub release
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** The changelog's text for a version, without its heading, or null. "alpha.5" does not match "alpha.51". */
function notesFor(version, changelog) {
  const part = changelog.split(/^## /m).slice(1).find(p => p.split(/[\s(]/, 1)[0] === version);
  return (part && part.slice(part.indexOf('\n') + 1).trim()) || null;
}

/** What is wrong with a package that would hold `files`: something missing from it, or something that should not ship. */
function packageProblems(files, sources) {
  const wanted = [...sources, 'package.json', 'README.md', 'CHANGELOG.md', 'LICENSE'];
  return [...wanted.filter(f => !files.includes(f)).map(f => `missing from the package: ${f}`),
    ...files.filter(f => !wanted.includes(f)).map(f => `should not be in the package: ${f}`)];
}

function packed() {
  const r = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`npm pack failed: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  // A list of packages, or since npm 12 an object keyed by package name.
  const [pkg] = Array.isArray(out) ? out : Object.values(out);
  return pkg.files.map(f => f.path);
}

function main() {
  const { version } = JSON.parse(read('package.json'));
  const notes = notesFor(version, read('CHANGELOG.md'));
  if (!notes) { console.error(`CHANGELOG.md has nothing under "## ${version}".`); process.exit(1); }
  if (process.argv.includes('--notes')) { console.log(notes); return; }
  const tracked = spawnSync('git', ['ls-files', 'bin', 'lib'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const files = packed(), problems = packageProblems(files, tracked);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log(`mustfail ${version}: ${files.length} files, and the changelog covers it.`);
}

if (require.main === module) main();
module.exports = { notesFor, packageProblems };
