'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const BIN = path.join(__dirname, '..', '..', 'bin', 'mustfail.js');
const cli = (args, cwd = os.tmpdir()) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });

test('--help, -h and no command print the help', () => {
  for (const a of [['--help'], ['-h'], [], ['help']]) {
    const r = cli(a); assert.equal(r.status, 0); assert.match(r.stdout, /Usage:/);
  }
});

test('--version prints the package version', () => {
  const r = cli(['--version']);
  assert.equal(r.stdout.trim(), require('../../package.json').version);
});

test('bad arguments stop with exit code 2 and say why', () => {
  const cases = [
    [['frobnicate'], /Unknown command: frobnicate/],
    [['run', '--bogus'], /Unknown option: --bogus/],
    [['run', '--out'], /--out needs a value/],
    [['run', '--max-targeted', 'x'], /--max-targeted needs a number/],
    [['run', '--fail-on', 'weak,nope'], /unknown grade nope/],
    [['run', '--max-targeted', '2.5'], /--max-targeted needs a number.*whole/],
    [['run', '--expect-timeout', '0'], /--expect-timeout needs a number.*1 or more/],
    // An unset variable in CI must not turn the check off.
    [['run', '--fail-on', ''], /--fail-on needs a value/],
    [['run', '--fail-on', ' , '], /--fail-on needs a value/],
    [['run', '--out', ''], /--out needs a value/],
    [['run', '--dry-run'], /--dry-run is not an option of `mustfail run`: it belongs to `mustfail fix` and `mustfail upload`/],
    [['run', '--project', 'chromium'], /mustfail run -- --project=/],
    [['save', '--fail-on', 'weak'], /--fail-on is not an option of `mustfail save`/],
    [['prove'], /needs --before <url>/],
    [['prove', '--before', 'localhost:4000'], /--before needs the address/],
    [['prove', '--fail-on', 'weak'], /--fail-on is not an option of `mustfail prove`/],
    [['run', '--before', 'http://localhost:4000'], /belongs to `mustfail prove`/],
    [['save', '--no-summary'], /--no-summary is not an option of `mustfail save`/],
    [['upload', '--grades', 'x'], /belongs to `mustfail run` and `mustfail save`/],
    [['run', '--changed='], /not a branch or commit/],
    [['run', '--fail-on', 'weaker', '--grades', 'no-such-file.json'], /there is no no-such-file\.json/],
    [['run', '--', '--only-changed'], /mustfail run --changed/],
    [['save', '--out', 'no-such-folder'], /No report at/],
  ];
  for (const [args, msg] of cases) { const r = cli(args); assert.equal(r.status, 2, args.join(' ')); assert.match(r.stderr, msg); }
});

test('a folder with no Playwright config, or no @playwright/test, says so', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-cli-'));
  let r = cli(['run', '--yes'], dir);
  assert.equal(r.status, 2); assert.match(r.stderr, /No playwright.config found/);
  fs.writeFileSync(path.join(dir, 'playwright.config.js'), 'module.exports = {}');
  r = cli(['run', '--yes'], dir);
  assert.equal(r.status, 2); assert.match(r.stderr, /Could not find @playwright\/test/);
  // A folder that holds the project would get a .gitignore for all of it.
  const pkg = path.join(dir, 'node_modules', '@playwright', 'test');
  fs.mkdirSync(pkg, { recursive: true }); fs.writeFileSync(path.join(pkg, 'package.json'), '{ "version": "1.60.0" }');
  // By another name too: the temporary folder of a Mac is reached through a link.
  const link = `${dir}-link`; fs.symlinkSync(dir, link, 'junction');
  for (const out of ['.', '..', dir, link]) {
    r = cli(['run', '--yes', '--out', out], dir);
    assert.equal(r.status, 2); assert.match(r.stderr, /holds your Playwright config/);
  }
  assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false);
});

test('Playwright flags that would break the runs are refused', () => {
  for (const f of ['--retries=2', '--repeat-each', '--reporter=dot', '-x', '--max-failures=1', '--ui']) {
    const r = cli(['run', '--', f]);
    assert.equal(r.status, 2, f); assert.match(r.stderr, /cannot be passed to Playwright through mustfail/);
  }
});

test('snapshot updates and --last-failed are refused too', () => {
  for (const f of ['-u', '--update-snapshots', '--last-failed', '--global-timeout=1000', '--shard=1/2', '-c', '--config=x.ts']) {
    const r = cli(['run', '--', f]);
    assert.equal(r.status, 2, f); assert.match(r.stderr, /cannot be passed to Playwright through mustfail/);
  }
});
