#!/usr/bin/env node
'use strict';
// End-to-end check: runs mustfail on each example app and compares every test's grade with the saved
// snapshot in test/expected/. Exit code 1 on any difference.
//   node test/e2e.js                 run all examples
//   node test/e2e.js tasks cart      run some (tasks, tasks-esm, cart, cart-odd; tasks-pkg runs only when named)
//   node test/e2e.js --update        rewrite the snapshots from this run (review the diff first)
//   MUSTFAIL_E2E_ARGS="--project=x"  extra Playwright args for every example
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'mustfail.js');
const EXPECTED = path.join(__dirname, 'expected');
const EXAMPLES = ['tasks', 'tasks-esm', 'cart', 'cart-odd', 'cart-fixed', 'cart-autofix'];
// Run only when named (CI runs it in its own job): it repeats the tasks suite to check one way of importing `test`.
const BY_NAME = ['tasks-pkg'];
const os = require('os');

// tasks-esm is the tasks app as an ES-module project: same specs, page objects and server, on its own port.
function syncEsm() {
  const src = path.join(ROOT, 'examples', 'tasks'), dst = path.join(ROOT, 'examples', 'tasks-esm');
  for (const dir of ['tests', 'pages']) {
    fs.rmSync(path.join(dst, dir), { recursive: true, force: true });
    fs.cpSync(path.join(src, dir), path.join(dst, dir), { recursive: true });
  }
  const server = fs.readFileSync(path.join(src, 'server.js'), 'utf8').replace('process.env.PORT || 4124', 'process.env.PORT || 4125');
  fs.writeFileSync(path.join(dst, 'server.cjs'), server);
}

// tasks-pkg is the tasks app with its fixtures and page object in a package (examples/pw-tasks-fixtures),
// copied into node_modules as a registry install leaves it, on its own port. The specs import `test` from
// 'pw-tasks-fixtures'. Its grades must equal tasks' (it is compared with test/expected/tasks.json).
const PKG_DIR = path.join(ROOT, 'examples', 'tasks-pkg');
function syncPkg() {
  const src = path.join(ROOT, 'examples', 'tasks');
  fs.rmSync(PKG_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(PKG_DIR, 'tests'), { recursive: true });
  fs.copyFileSync(path.join(src, 'package.json'), path.join(PKG_DIR, 'package.json'));
  fs.copyFileSync(path.join(src, 'tests', 'auth.setup.ts'), path.join(PKG_DIR, 'tests', 'auth.setup.ts'));
  const spec = fs.readFileSync(path.join(src, 'tests', 'tasks.spec.ts'), 'utf8').replace("from './fixtures'", "from 'pw-tasks-fixtures'");
  if (/from '\.\.?\//.test(spec)) throw new Error('tasks.spec.ts imports another local file: update syncPkg in test/e2e.js');
  fs.writeFileSync(path.join(PKG_DIR, 'tests', 'tasks.spec.ts'), spec);
  const port = s => s.split('4124').join('4127');
  fs.writeFileSync(path.join(PKG_DIR, 'server.js'), port(fs.readFileSync(path.join(src, 'server.js'), 'utf8')));
  fs.writeFileSync(path.join(PKG_DIR, 'playwright.config.ts'), port(fs.readFileSync(path.join(src, 'playwright.config.ts'), 'utf8')));
  // node_modules: tasks' own packages linked in, and the fixtures package as a real copy.
  const nm = path.join(PKG_DIR, 'node_modules');
  fs.mkdirSync(nm);
  for (const e of fs.readdirSync(path.join(src, 'node_modules'))) {
    if (e === '.package-lock.json') continue;
    fs.symlinkSync(path.join(src, 'node_modules', e), path.join(nm, e), 'junction');
  }
  fs.cpSync(path.join(ROOT, 'examples', 'pw-tasks-fixtures'), path.join(nm, 'pw-tasks-fixtures'), { recursive: true });
}

// cart-odd is the cart app set up the awkward ways real projects are: folders and spec files with spaces
// in their names, a globalSetup named without './', a failure limit and a whole-run time limit in the
// config, a spec importing from 'playwright/test', and mustfail's output folder outside the project. Its project sets
// for itself what mustfail sets for the run (repeats, retries, assertion time limit), and a spec asks for retries.
// It depends on a setup project slower than any assertion in the tests, as a sign-in can be.
// Each of those broke mustfail once. Its grades must equal cart's.
const ODD_DIR = path.join(ROOT, 'examples', 'cart odd');
const ODD_OUT = path.join(os.tmpdir(), 'mustfail e2e', 'out dir');
function syncOdd() {
  const src = path.join(ROOT, 'examples', 'cart');
  fs.rmSync(ODD_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(ODD_DIR, 'tests', 'sub dir'), { recursive: true });
  for (const f of ['package.json', 'server.js']) fs.copyFileSync(path.join(src, f), path.join(ODD_DIR, f));
  // On the import's line, so line numbers stay those of cart.
  const spec = fs.readFileSync(path.join(src, 'tests', 'cart.spec.ts'), 'utf8');
  fs.writeFileSync(path.join(ODD_DIR, 'tests', 'cart.spec.ts'), spec.replace("'@playwright/test';", "'@playwright/test'; test.describe.configure({ retries: 2 });"));
  fs.writeFileSync(path.join(ODD_DIR, 'tests', 'sub dir', 'merged spec.spec.ts'),
    fs.readFileSync(path.join(src, 'tests', 'merged.spec.ts'), 'utf8').replace("from '@playwright/test'", "from 'playwright/test'"));
  fs.symlinkSync(path.join(src, 'node_modules'), path.join(ODD_DIR, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(ODD_DIR, 'global-setup.ts'), 'export default async function () {}\n');
  fs.writeFileSync(path.join(ODD_DIR, 'tests', 'slow.setup.ts'), `import { test, expect } from '@playwright/test';
test('slow setup', async ({ page }) => {
  await page.setContent('<p></p><script>setTimeout(() => { document.querySelector("p").textContent = "ready"; }, 3000)</script>');
  await expect(page.locator('p')).toHaveText('ready');
});
`);
  const config = fs.readFileSync(path.join(src, 'playwright.config.ts'), 'utf8')
    .replace("retries: 1,", "retries: 1, maxFailures: 1, globalTimeout: 60_000, globalSetup: 'global-setup.ts', updateSnapshots: 'all', projects: [{ name: 'slow', testMatch: /slow\\.setup\\.ts/ }, { name: 'odd', dependencies: ['slow'], repeatEach: 1, retries: 2, expect: { timeout: 10_000 } }],");
  if (!config.includes('maxFailures')) throw new Error('cart config changed: update syncOdd in test/e2e.js');
  fs.writeFileSync(path.join(ODD_DIR, 'playwright.config.ts'), config);
  fs.rmSync(ODD_OUT, { recursive: true, force: true });
}

// cart-fixed is the cart app with mustfail's fix suggestions applied (only its cart.spec.ts is its own).
// Every test in it must come out strong, and every line mustfail suggests for cart must appear in it
// exactly as printed: a suggestion that does not make its test strong fails this check.
const FIXED_DIR = path.join(ROOT, 'examples', 'cart-fixed');
function syncFixed() {
  const src = path.join(ROOT, 'examples', 'cart');
  for (const f of ['package.json', 'server.js', 'playwright.config.ts']) fs.copyFileSync(path.join(src, f), path.join(FIXED_DIR, f));
  fs.copyFileSync(path.join(src, 'tests', 'merged.spec.ts'), path.join(FIXED_DIR, 'tests', 'merged.spec.ts'));
  const nm = path.join(FIXED_DIR, 'node_modules');
  if (!fs.existsSync(nm)) fs.symlinkSync(path.join(src, 'node_modules'), nm, 'junction');
}
// cart-autofix: the cart example as it is, plus cart's last report, put through `mustfail fix`.
// Every test must then come out strong: the fixer applied the suggestions correctly, unaided.
// Nothing in it is checked in; it is rebuilt from cart each time, after cart has run.
const AUTOFIX_DIR = path.join(ROOT, 'examples', 'cart-autofix');
function syncAutofix() {
  const src = path.join(ROOT, 'examples', 'cart');
  fs.rmSync(AUTOFIX_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(AUTOFIX_DIR, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(AUTOFIX_DIR, '.mustfail'), { recursive: true });
  for (const f of ['package.json', 'server.js', 'playwright.config.ts']) fs.copyFileSync(path.join(src, f), path.join(AUTOFIX_DIR, f));
  for (const f of fs.readdirSync(path.join(src, 'tests'))) fs.copyFileSync(path.join(src, 'tests', f), path.join(AUTOFIX_DIR, 'tests', f));
  fs.symlinkSync(path.join(src, 'node_modules'), path.join(AUTOFIX_DIR, 'node_modules'), 'junction');
  fs.copyFileSync(path.join(src, '.mustfail', 'report.json'), path.join(AUTOFIX_DIR, '.mustfail', 'report.json'));
  const res = spawnSync(process.execPath, [BIN, 'fix'], { cwd: AUTOFIX_DIR, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`mustfail fix exited ${res.status}: ${res.stdout}${res.stderr}`);
  return (res.stdout.match(/^  applied /gm) || []).length;
}

// Lines of cart's suggestions missing from cart-fixed's spec (comments and placeholders aside).
function unappliedSuggestions() {
  const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', 'cart', '.mustfail', 'report.json'), 'utf8'));
  const fixed = fs.readFileSync(path.join(FIXED_DIR, 'tests', 'cart.spec.ts'), 'utf8');
  const missing = [];
  for (const r of report.results) for (const s of r.suggestions || []) for (const line of s.code.split('\n')) {
    if (line.trim().startsWith('//')) continue;
    if (!fixed.includes(line.trim())) missing.push(`  ${r.title}: ${line.trim()}`);
  }
  return missing;
}

// The grade of every test, keyed by file:line and title (stable across runs).
function grades(report) {
  const out = {};
  for (const r of report.results) {
    out[`${r.file} › ${r.title}`] = r.grade + (r.via ? ' (via a helper)' : '') + (r.checksRequest && r.grade !== 'request check' ? ' (+request)' : '');
  }
  return out;
}

function runExample(name, extra) {
  const odd = name === 'cart-odd';
  const dir = odd ? ODD_DIR : name === 'tasks-pkg' ? PKG_DIR : path.join(ROOT, 'examples', name);
  const out = odd ? ODD_OUT : path.join(dir, '.mustfail');
  fs.rmSync(path.join(out, 'report.json'), { force: true });
  const t0 = Date.now();
  // The cart examples take under a minute, the tasks ones about five. A run far past that is stuck: stop it while the
  // job still has time for the others.
  const minutes = name.startsWith('cart') ? 5 : 15;
  const res = spawnSync(process.execPath, [BIN, 'run', '--yes', ...(odd ? ['--out', out] : []), ...(extra.length ? ['--', ...extra] : [])], {
    cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: minutes * 60 * 1000,
  });
  const secs = Math.round((Date.now() - t0) / 1000);
  const reportFile = path.join(out, 'report.json');
  if (res.status !== 0 || !fs.existsSync(reportFile)) {
    if (res.error && res.error.code === 'ETIMEDOUT') return { name, secs, error: `stopped after ${minutes} minutes: stuck\n${(res.stdout || '').slice(-1500)}${(res.stderr || '').slice(-1500)}` };
    return { name, secs, error: `mustfail exited ${res.status}${res.error ? ' (' + res.error.message + ')' : ''}\n${(res.stdout || '').slice(-1500)}${(res.stderr || '').slice(-1500)}` };
  }
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  const reasons = {};
  for (const r of report.results) reasons[`${r.file} › ${r.title}`] = r.reason;
  return { name, secs, out, grades: grades(report), reasons };
}

// What mustfail saw and planned for one mismatched test, printed into the log: CI artifacts are not
// always reachable, and a difference on one OS or browser is explained by this. Example data only.
function explain(out, k) {
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')); } catch { return null; } };
  const lines = [`  why: ${k}`];
  // Report keys are 'file › title'; plan and run keys are 'project › file › describe… › title'.
  const sep = k.indexOf(' › '), file = k.slice(0, sep), title = k.slice(sep + 3);
  const same = x => typeof x === 'string' && x.includes(' › ' + file + ' › ') && x.endsWith(' › ' + title);
  const plan = read('plan.json'), baseline = read('baseline.json'), faults = read('faults.json');
  const pk = plan && Object.keys(plan.tests || {}).find(same);
  if (pk) for (const f of plan.tests[pk].faults) lines.push(`    planned: ${f.op}${f.endpoint ? ' ' + f.endpoint.replace(/https?:\/\/[^/]+/, '') : ''}${f.path ? ' ' + f.path.join('.') : ''}`);
  else lines.push(`    planned: (not in plan${plan && plan.excluded ? '; excluded: ' + Object.entries(plan.excluded).filter(([x]) => same(x)).map(([, v]) => v).join(' ') : ''})`);
  for (const b of (baseline && baseline.rows || []).filter(x => same(x.key))) {
    const t = b.traffic || {};
    lines.push(`    baseline ${b.repeat}: ${b.status} ${b.ms}ms${b.error ? ' error: ' + String(b.error).split('\n')[0].slice(0, 160) : ''}`);
    lines.push(`      asserted: ${JSON.stringify(t.asserted || []).slice(0, 300)}`);
    for (const e of t.endpoints || []) {
      const lists = (e.shape && e.shape.arrays || []).map(a => `${a.path.join('.')}[${a.length}]`).join(' ');
      lines.push(`      ${e.key.replace(/https?:\/\/[^/]+/, '')} n=${e.count}${e.auth ? ' auth' : ''} lists: ${lists || '-'}`);
    }
  }
  for (const f of (faults && faults.rows || []).filter(x => same(x.key) && x.fault)) {
    lines.push(`    fault ${f.fault && f.fault.op} ${f.fault && f.fault.path ? f.fault.path.join('.') : ''}: ${f.status} applied=${f.fault && f.fault.applied} bodyStarted=${f.fault && f.fault.bodyStarted}${f.error ? ' error: ' + String(f.error).split('\n')[0].slice(0, 160) : ''}`);
  }
  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const update = args.includes('--update');
  const names = args.filter(a => !a.startsWith('--'));
  const todo = names.length ? names : EXAMPLES;
  const unknown = todo.filter(n => !EXAMPLES.includes(n) && !BY_NAME.includes(n));
  if (unknown.length) { console.log(`Unknown example: ${unknown.join(', ')}. Examples: ${[...EXAMPLES, ...BY_NAME].join(', ')}`); process.exit(2); }
  const extra = (process.env.MUSTFAIL_E2E_ARGS || '').split(' ').filter(Boolean);
  if (todo.includes('tasks-esm')) syncEsm();
  if (todo.includes('tasks-pkg')) syncPkg();
  if (todo.includes('cart-odd')) syncOdd();
  if (todo.includes('cart-fixed')) syncFixed();
  fs.mkdirSync(EXPECTED, { recursive: true });
  let failed = 0;
  const broke = new Set();
  for (const name of todo) {
    // cart-autofix is built from cart's report, so it runs after cart (in this run or an earlier one).
    if (name === 'cart-autofix' && broke.has('cart')) { console.log('skip cart-autofix: it needs the report cart did not write'); continue; }
    if (name === 'cart-autofix') {
      try { console.log(`     cart-autofix: mustfail fix applied ${syncAutofix()} suggestion(s)`); }
      catch (e) { failed++; console.log(`FAIL cart-autofix: ${e.message}`); continue; }
    }
    const r = runExample(name, extra);
    if (r.error) { failed++; broke.add(name); console.log(`FAIL ${name}: ${r.error}`); continue; }
    // tasks-pkg must grade exactly as tasks does.
    const file = path.join(EXPECTED, `${name === 'tasks-pkg' ? 'tasks' : name}.json`);
    if (name === 'tasks-pkg' && update) { console.log(`     tasks-pkg: not updated (it is checked against ${path.relative(ROOT, file)}; update tasks instead)`); }
    else if (update || !fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(r.grades, null, 2) + '\n');
      console.log(`${update ? 'updated' : 'wrote'} ${path.relative(ROOT, file)} (${Object.keys(r.grades).length} tests, ${r.secs}s)`);
      continue;
    }
    const want = JSON.parse(fs.readFileSync(file, 'utf8'));
    const diffs = [];
    for (const k of new Set([...Object.keys(want), ...Object.keys(r.grades)])) {
      if (want[k] !== r.grades[k]) diffs.push(`  ${k}\n    expected: ${want[k] || '(missing)'}\n    got:      ${r.grades[k] || '(missing)'}\n    reason:   ${r.reasons[k] || ''}`);
    }
    if (diffs.length) {
      // Keep what the run recorded: the next run of this example overwrites it, and an intermittent
      // difference cannot be explained afterwards without it.
      const keep = path.join(__dirname, 'failed', `${name}-${Date.now()}`);
      fs.mkdirSync(keep, { recursive: true });
      for (const f of fs.readdirSync(r.out)) if (f.endsWith('.json')) fs.copyFileSync(path.join(r.out, f), path.join(keep, f));
      failed++; console.log(`FAIL ${name}: ${diffs.length} grade(s) differ (${r.secs}s); run data kept in ${path.relative(ROOT, keep)}\n${diffs.join('\n')}`);
      for (const k of Object.keys(want)) if (want[k] !== r.grades[k]) console.log(explain(r.out, k));
    }
    else console.log(`ok   ${name}: ${Object.keys(want).length} tests match (${r.secs}s)`);
  }
  // Run after cart, so its report holds this run's suggestions.
  if (todo.includes('cart-fixed') && todo.includes('cart') && !broke.has('cart')) {
    const missing = unappliedSuggestions();
    if (missing.length) { failed++; console.log(`FAIL cart-fixed: ${missing.length} suggested line(s) for cart are not in examples/cart-fixed/tests/cart.spec.ts\n${missing.join('\n')}`); }
    else console.log('ok   cart-fixed: every line suggested for cart is applied there');
  }
  process.exit(failed ? 1 : 0);
}
main();
