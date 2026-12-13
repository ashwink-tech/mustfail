'use strict';
// The "Continue? [y/N]" prompt only shows in a terminal without --yes, which no other test (and no e2e
// run) reaches. alpha.39 to alpha.42 crashed there with "Cannot access 'confirm' before initialization".
// This drives the CLI up to that prompt with a stand-in Playwright and a terminal that answers "n".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const BIN = path.join(__dirname, '..', '..', 'bin', 'mustfail.js');

function fakeProject(baseURL) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-prompt-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'playwright.config.js'), 'module.exports = {}');
  const pw = path.join(dir, 'node_modules', '@playwright', 'test');
  fs.mkdirSync(pw, { recursive: true });
  fs.writeFileSync(path.join(pw, 'package.json'), JSON.stringify({ name: '@playwright/test', version: '1.65.0' }));
  // `playwright test --list`: report the baseURL the way mustfail's config hook would, and list two tests.
  fs.writeFileSync(path.join(pw, 'cli.js'), `
    require('fs').writeFileSync(process.env.MUSTFAIL_PREFLIGHT, JSON.stringify({ baseURL: ${JSON.stringify(baseURL)}, projects: [{ name: 'api', dependencies: [], baseURL: null }] }));
    console.log('Listing tests:');
    console.log('  [api] › a.spec.ts:3:5 › one');
    console.log('  [api] › a.spec.ts:9:5 › two');
  `);
  // Runs before mustfail: stdin looks like a terminal and the user types "n".
  const tty = path.join(dir, 'tty.js');
  fs.writeFileSync(tty, `
    const fs = require('fs'), readSync = fs.readSync;
    Object.defineProperty(process.stdin, 'isTTY', { value: true });
    let sent = false;
    fs.readSync = (fd, buf, ...rest) => {
      if (fd !== 0) return readSync(fd, buf, ...rest);
      if (sent) return 0;
      sent = true; return buf.write('n\\n');
    };
  `);
  return { dir, tty };
}

const run = ({ dir, tty }, args) => spawnSync(process.execPath, ['--require', tty, BIN, 'run', ...args], {
  cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' },
});

test('in a terminal, a local run asks before starting and stops on "n"', () => {
  const r = run(fakeProject('http://localhost:3000'), []);
  assert.doesNotMatch(r.stderr, /before initialization/);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Continue\? \[y\/N\] /);
  assert.match(r.stdout, /Stopped\./);
});

test('in a terminal, --allow-remote against a remote target asks before starting and stops on "n"', () => {
  const r = run(fakeProject('https://uat.example.com'), ['--allow-remote', '--', '--project=api']);
  assert.doesNotMatch(r.stderr, /before initialization/);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Target: https:\/\/uat\.example\.com/);
  assert.match(r.stdout, /Continue\? \[y\/N\] /);
  assert.match(r.stdout, /Stopped\./);
});

test('a remote target without --allow-remote still stops before the prompt', () => {
  const r = run(fakeProject('https://uat.example.com'), []);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /rerun with --allow-remote/);
  assert.doesNotMatch(r.stdout, /Continue\?/);
});
