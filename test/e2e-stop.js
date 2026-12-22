#!/usr/bin/env node
'use strict';
// Stopping mustfail (Ctrl-C, a CI timeout, a closed terminal) must stop the web server Playwright started and remove
// the temporary config. On the cart example. Not on Windows, where a signal ends a process without telling it.
const assert = require('node:assert');
const fs = require('fs'), http = require('http'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
if (process.platform === 'win32') { console.log('skip: Windows has no signals to send'); process.exit(0); }

const ROOT = path.resolve(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const up = () => new Promise(resolve => {
  const q = http.get('http://localhost:4123/', r => { r.resume(); resolve(true); });
  q.on('error', () => resolve(false));
});
async function until(want, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await up() === want) return true;
  return false;
}
(async () => {
  assert.equal(await up(), false, 'something already listens on port 4123');
  // The waits after the server answers cover Playwright starting its workers, when an interrupt can leave it stuck.
  const cases = [...[0, 20, 40, 60, 100, 200, 500].map(ms => ['SIGTERM', 143, ms]), ['SIGHUP', 143, 500], ['SIGINT', 130, 500]];
  for (const [sig, code, ms] of cases) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-stop-'));
    const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'mustfail.js'), 'run', '--yes', '--out', out], { cwd: path.join(ROOT, 'examples', 'cart'), stdio: 'ignore' });
    const ended = new Promise(r => p.once('exit', r));
    assert.ok(await until(true, 60000), 'the web server never started');
    await sleep(ms);
    const t0 = Date.now();
    p.kill(sig);
    assert.equal(await ended, code, `${sig}: exit code`);
    const took = Date.now() - t0;
    assert.ok(took < 14000, `${sig} after ${ms} ms: Playwright had to be killed`);
    assert.ok(await until(false, 5000), `${sig} after ${ms} ms: the web server is still running (stopped in ${took} ms)`);
    assert.deepEqual(fs.readdirSync(out).filter(f => f.startsWith('playwright.mustfail')), [], `${sig}: the temporary config is left`);
    fs.rmSync(out, { recursive: true, force: true });
    console.log(`ok   ${sig} after ${ms} ms: web server stopped, temporary config removed (${took} ms)`);
  }
})().catch(e => { console.error(e.message); process.exit(1); });
