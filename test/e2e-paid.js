#!/usr/bin/env node
'use strict';
// The features that come with a mustfail cloud plan, end to end on examples/rates: the @survives-outage tag with the
// plan, without a key, after a trial, and with the server down. Uses examples/cart's node_modules. The four runs go two
// at a time: they share one copy of the app, started here, and each has an output folder of its own.
const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'examples', 'rates');
const nm = path.join(DIR, 'node_modules');
if (!fs.existsSync(nm)) fs.symlinkSync(path.join(ROOT, 'examples', 'cart', 'node_modules'), nm, 'junction');

const asked = [];
const answers = { 'Bearer team': { plan: 'team', paidFeatures: true }, 'Bearer ended': { plan: 'free', paidFeatures: false, message: 'The free trial ended on 2026-12-01.' } };
const cloud = http.createServer((q, s) => {
  asked.push(`${q.method} ${q.url} ${q.headers.authorization}`);
  s.setHeader('content-type', 'application/json');
  s.end(JSON.stringify(answers[q.headers.authorization]));
});

function run(name, env, args = []) {
  const clean = { ...process.env };
  for (const k of ['MUSTFAIL_SERVER', 'MUSTFAIL_UPLOAD_KEY', 'NO_COLOR']) delete clean[k];
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'mustfail.js'), 'run', '--yes', '--out', path.join('.mustfail', name), ...args], { cwd: DIR, env: { ...clean, ...env } });
    let out = '';
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    p.on('close', status => {
      const file = path.join(DIR, '.mustfail', name, 'report.json');
      const results = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).results : [];
      resolve({ status, out, results, grades: Object.fromEntries(results.map(r => [r.title, r.grade])) });
    });
  });
}

const TAGGED = {
  'shows the dollar rate': 'decorative',
  'shows the dollar rate, in an outage too': 'strong',
  'page opens @survives-outage': 'no data check',
  'an alert is queued': 'strong',
  'checks nothing': 'decorative',
  'opens the page with no fallback': 'decorative',
};
const UNTAGGED = Object.fromEntries(Object.keys(TAGGED).map(k => [k, 'decorative']));

async function main() {
  await new Promise(r => cloud.listen(0, '127.0.0.1', r));
  const app = spawn(process.execPath, ['server.js'], { cwd: DIR, stdio: 'inherit' });
  process.on('exit', () => app.kill());
  for (let i = 0; !(await fetch('http://localhost:4128/').then(() => true, () => false)); i++) {
    if (i > 100) throw new Error('examples/rates did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  const MUSTFAIL_SERVER = `http://127.0.0.1:${cloud.address().port}`;
  const step = async (name, fn) => { const t0 = Date.now(); await fn(); console.log(`ok   ${name} (${Math.round((Date.now() - t0) / 1000)} s)`); };

  const grades = path.join(DIR, '.mustfail', 'grades.json');
  fs.rmSync(grades, { force: true });
  const save = name => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mustfail.js'), 'save', '--out', path.join('.mustfail', name), '--grades', grades], { cwd: DIR, encoding: 'utf8' });

  await Promise.all([step('with a plan, tagged tests skip the outage run and keep the others', async () => {
    const r = await run('plan', {}, ['--server', MUSTFAIL_SERVER, '--key', 'team']); // the options; the other runs use the variables
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.grades, TAGGED, r.out);
    assert.match(r.out, /4 tests tagged @survives-outage: not run with every API call failing/);
    assert.ok(!r.out.includes('\u001b[3'), 'no colour in a pipe');
    // The page broke in the outage and the test saw nothing: the reason says so, the error stands beside it.
    const strict = r.results.find(x => x.title === 'opens the page with no fallback');
    assert.match(strict.reason, /, while the page threw an uncaught error\.$/);
    assert.ok(strict.pageError && !strict.reason.includes(strict.pageError), JSON.stringify(strict));
    assert.ok(!r.results.some(x => x !== strict && x.pageError), 'the page with a fallback throws nothing');
    // That page is listed as a bug of the app, with the call that failed; the page with a fallback is not.
    const { breaks } = JSON.parse(fs.readFileSync(path.join(DIR, '.mustfail', 'plan', 'report.json'), 'utf8'));
    assert.ok(breaks.length && breaks.every(b => b.page === '/strict' && b.tests[0].title === strict.title), JSON.stringify(breaks));
    assert.deepEqual(breaks.find(b => b.error === strict.pageError).when, ['GET /api/rates returned 500'], JSON.stringify(breaks));
    assert.match(r.out, /PAGES THAT BREAK WHEN AN API CALL FAILS/);
    const alert = r.results.find(x => x.title === 'an alert is queued');
    assert.ok(alert.notes.some(n => /Stayed green when POST \/api\/alerts returned 500, which its tag allows/.test(n)), JSON.stringify(alert));
  }), step('after a trial the tag is not used, and the reason is shown', async () => {
    const r = await run('ended', { MUSTFAIL_SERVER, MUSTFAIL_UPLOAD_KEY: 'ended' });
    assert.deepEqual(r.grades, UNTAGGED, r.out);
    assert.match(r.out, /The free trial ended on 2026-12-01/);
  })]);
  const ONCE_EACH = ['GET /api/v1/plan Bearer ended', 'GET /api/v1/plan Bearer team'];
  assert.deepEqual([...asked].sort(), ONCE_EACH, 'each run asks once');
  assert.equal(save('plan').status, 0);
  const saved = fs.readFileSync(grades, 'utf8');

  // The same tests without a key, as in a pull request from a fork.
  await Promise.all([step('without a key nothing is sent, and tests saved with their tag do not fail --fail-on weaker', async () => {
    const r = await run('no-key', { MUSTFAIL_SERVER }, ['--fail-on', 'weaker', '--grades', grades]);
    assert.deepEqual(r.grades, UNTAGGED, r.out);
    assert.match(r.out, /graded as if untagged\.\n.*MUSTFAIL_UPLOAD_KEY/);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /No other test got weaker .*\nNot compared: 3 tests saved with the @survives-outage tag/);
    assert.deepEqual([...asked].sort(), ONCE_EACH);
    const s = save('no-key');
    assert.match(s.stdout, /Kept the grade saved before, since the last run could not use the @survives-outage tag/);
    assert.equal(fs.readFileSync(grades, 'utf8'), saved, 'saving from that run changes nothing');
  }), step('with the server down the tag still works', async () => {
    // Port 1: nothing listens there.
    const r = await run('down', { MUSTFAIL_SERVER: 'http://127.0.0.1:1', MUSTFAIL_UPLOAD_KEY: 'team' }, ['--fail-on', 'weaker', '--grades', grades]);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.grades, TAGGED, r.out);
    assert.match(r.out, /Could not check the mustfail cloud plan \(.+\), so its features stay on/);
  })]);
}
main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
