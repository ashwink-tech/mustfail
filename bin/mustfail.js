#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { buildPlan } = require('../lib/plan');
// Faults behind --experimental until their grades have been checked on real suites.
const EXPERIMENTAL = ['halve-list', 'api-tests'];
const { grade } = require('../lib/grade');
const { printConsole, writeHtml } = require('../lib/report');
const { suggest } = require('../lib/suggest');
const { retryPlan, mergeRetry } = require('../lib/lost');
const { GRADES } = require('../lib/report');
const { confirmPlan, mergeConfirm } = require('../lib/confirm');
const { compare, compareLines } = require('../lib/compare');
const { branchPoint, changedSince, filesByProject, plainGitPaths } = require('../lib/changed');
const saved = require('../lib/saved');
const { writeSummary } = require('../lib/summary');
const { paidFeatures } = require('../lib/paid');
const { wantsColour, painter } = require('../lib/colour');
const { OUTAGE_TAG, printable } = require('../lib/shared');
const { isLocalUrl, remoteWrites } = require('../lib/target');

const LIB = path.join(__dirname, '..', 'lib');
const VERSION = require('../package.json').version;
// The shape of report.json. Goes up when a tool reading it would get something wrong: a field removed, renamed or given
// another meaning. A field added does not change it.
const REPORT_VERSION = 1;
const HELP = `mustfail: find Playwright tests that stay green when the app is broken.

Usage:
  npx mustfail run [options] [-- <extra playwright test args>]
  npx mustfail fix [--dry-run] [-o <dir>]   Apply the last run's fix suggestions that need no judgment
  npx mustfail save [--grades <file>]       Save the last run's grades to a file you commit, for
                                            --fail-on weaker
  npx mustfail upload --server <url> --key <key> [--project <name>] [--no-authors] [-o <dir>]
                                            Send the last run's grades to a mustfail cloud dashboard
                                            (names, grades, reasons, git branch and commit, and who last
                                            changed each test by git blame; never response samples or
                                            email addresses). Also MUSTFAIL_SERVER, MUSTFAIL_UPLOAD_KEY.

Options:
  -c, --config <file>        Playwright config (default: playwright.config.{ts,js,mts,mjs,cjs,cts})
  -o, --out <dir>            Output folder (default: .mustfail)
      --changed [ref]        Grade only the spec files this branch changed, or whose imports it changed.
                             Compared with where the branch left the pull request's target (in CI) or
                             origin's default branch, or with the ref you name
      --max-targeted <n>     Targeted faults per test after the blackout (default: 3)
      --experimental <names> Faults still being validated, comma-separated. halve-list: drop the second
                             half of the rows of the list the test reads; never lowers a grade. api-tests:
                             grade tests that call the API with \`request\` and open no browser
      --expect-timeout <ms>  Assertion timeout during fault runs (default: derived from baseline)
      --action-timeout <ms>  Action timeout during fault runs (default: your config's)
      --allow-remote         Allow a baseURL, or saves, that are not local (fault runs repeat real writes)
      --fail-on <grades>     Exit with code 1 if any test gets one of these grades
                             (comma-separated, e.g. decorative,weak) — for CI. "weaker" fails only tests
                             graded lower than in the saved grades file; a grade listed beside it then
                             counts only for tests not saved at that grade, such as new ones
      --grades <file>        The saved grades file (default: ${saved.FILE})
      --no-confirm           Do not repeat the run each strong or write-gated grade rests on
      --no-summary           In GitHub Actions, do not add the grades to the run's summary page
      --yes                  Skip the confirmation prompt
  -h, --help                 Show this help
  -v, --version              Show mustfail's version

With a mustfail cloud plan or trial (run finds the upload key in MUSTFAIL_UPLOAD_KEY or --key):
  tag a test ${OUTAGE_TAG} if it should pass in an outage: it is not run with every API call failing.
  Output on a terminal is coloured; NO_COLOR turns that off.

Run it against a local or disposable environment: fault runs repeat each test's
requests, including writes the fault does not target.

Examples:
  npx mustfail run
  npx mustfail run -- --project=chromium tests/checkout
  npx mustfail run --yes --changed --fail-on weaker`;

function parseArgs(argv) {
  if (argv[0] === '-h' || argv[0] === '--help') argv = ['help', ...argv.slice(1)];
  if (argv[0] === '-v' || argv[0] === '--version') argv = ['version', ...argv.slice(1)];
  const value = (i, name) => {
    const v = argv[i];
    // An empty value is most often an unset variable in CI: `--fail-on "$GRADES"` must not turn the check off.
    if (!v || !v.trim() || v.startsWith('-')) fail(`${name} needs a value.\n\n${HELP}`);
    return v;
  };
  const number = (i, name, min) => {
    const n = Number(value(i, name));
    if (!Number.isInteger(n) || n < min) fail(`${name} needs a number, got: ${argv[i]} (a whole number, ${min} or more)`);
    return n;
  };
  const list = (i, name) => {
    const items = value(i, name).split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    if (!items.length) fail(`${name} needs a value, got: ${argv[i]}`);
    return items;
  };
  const opts = { cmd: argv[0], config: null, out: '.mustfail', maxTargeted: 3, expectTimeout: null, actionTimeout: null, allowRemote: false, yes: false, confirm: true, summary: true, changed: false, baseRef: null, grades: saved.FILE, experimental: [], extra: [] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    refuseForeign(argv[0], a);
    if (a === '--') { opts.extra = argv.slice(i + 1); break; }
    else if (a === '-c' || a === '--config') opts.config = value(++i, a);
    else if (a === '-o' || a === '--out') opts.out = value(++i, a);
    else if (a === '--max-targeted') opts.maxTargeted = number(++i, a, 0);
    else if (a === '--experimental') {
      opts.experimental = list(++i, a);
      const bad = opts.experimental.filter(x => !EXPERIMENTAL.includes(x));
      if (bad.length) fail(`--experimental: unknown ${bad.join(', ')}. Known: ${EXPERIMENTAL.join(', ')}.`);
    }
    else if (a === '--expect-timeout') opts.expectTimeout = number(++i, a, 1);
    else if (a === '--action-timeout') opts.actionTimeout = number(++i, a, 1);
    else if (a === '--allow-remote') opts.allowRemote = true;
    else if (a === '--no-confirm') opts.confirm = false;
    else if (a === '--no-summary') opts.summary = false;
    else if (a === '--fail-on') {
      opts.failOn = list(++i, a);
      const bad = opts.failOn.filter(g => g !== 'weaker' && !GRADES.includes(g));
      if (bad.length) fail(`--fail-on: unknown grade ${bad.join(', ')}. Grades: ${GRADES.join(', ')}; or weaker, against saved grades.`);
    }
    // The ref is optional: `--changed`, `--changed origin/main` or `--changed=origin/main`.
    else if (a === '--changed' || a.startsWith('--changed=')) {
      opts.changed = true;
      if (a !== '--changed') opts.baseRef = a.slice('--changed='.length);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('-')) opts.baseRef = argv[++i];
      if (opts.baseRef !== null && !/^[^-\s]\S*$/.test(opts.baseRef)) fail(`--changed: not a branch or commit: ${opts.baseRef || '(empty)'}`);
    }
    else if (a === '--grades') opts.grades = value(++i, a);
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--server') opts.server = value(++i, a);
    else if (a === '--key') opts.key = value(++i, a);
    else if (a === '--project') opts.project = value(++i, a);
    else if (a === '--no-authors') opts.authors = false;
    else if (a === '-h' || a === '--help') opts.cmd = 'help';
    else fail(`Unknown option: ${a}\n\n${HELP}`);
  }
  // Playwright flags that would undo what mustfail sets in its config or cut fault runs short.
  const sharded = 'Playwright would give the baseline and the fault runs different tests, since each repeat of a test counts as one of its own. Give each job its own files or --project instead';
  const ownConfig = 'it would replace the config mustfail generates. Put it before the --';
  const clash = { '--shard': sharded, '-c': ownConfig, '--config': ownConfig,
    '--retries': 'mustfail runs with retries off', '--repeat-each': 'mustfail sets the repeat count itself',
    '--reporter': 'mustfail needs its own reporter', '--max-failures': 'fault runs are meant to fail; it would stop the run early',
    '-x': 'fault runs are meant to fail; it would stop the run early', '--ui': 'mustfail runs headless from the command line',
    '--debug': 'mustfail runs headless from the command line', '--list': 'mustfail lists tests itself',
    '-u': 'fault runs must not rewrite your snapshots', '--update-snapshots': 'fault runs must not rewrite your snapshots',
    '--only-changed': 'use mustfail\'s own: npx mustfail run --changed [ref]',
    '--last-failed': 'fault runs change which tests failed last, so the phases would run different tests',
    '--global-timeout': 'mustfail runs each test several times; it scales your config\'s globalTimeout itself' };
  for (const a of opts.extra) {
    const flag = a.split('=')[0];
    if (clash[flag]) fail(`${flag} cannot be passed to Playwright through mustfail: ${clash[flag]}.`);
  }
  return opts;
}
// Options that mean something to only some commands. Taking one silently is a trap: `run --dry-run` ran everything,
// writes included, and `run --project x` ran every project.
const ONLY_FOR = {
  '-c': ['run'], '--config': ['run'], '--max-targeted': ['run'], '--experimental': ['run'], '--expect-timeout': ['run'],
  '--action-timeout': ['run'], '--allow-remote': ['run'], '--no-confirm': ['run'], '--no-summary': ['run'], '--fail-on': ['run'], '--changed': ['run'],
  '--grades': ['run', 'save'], '--dry-run': ['fix'],
  '--server': ['run', 'upload'], '--key': ['run', 'upload'], '--project': ['upload'], '--no-authors': ['upload'],
};
function refuseForeign(cmd, arg) {
  const flag = arg.startsWith('--changed=') ? '--changed' : arg;
  const owners = ONLY_FOR[flag];
  if (!owners || !['run', 'fix', 'save', 'upload'].includes(cmd) || owners.includes(cmd)) return;
  if (cmd === 'run' && flag === '--project') fail('To pick a Playwright project, put it after --: npx mustfail run -- --project=<name>');
  fail(`${flag} is not an option of \`mustfail ${cmd}\`: it belongs to \`mustfail ${owners.join('\` and \`mustfail ')}\`.`);
}
class Stop extends Error {}
function fail(msg) { throw new Stop(msg); }

function findConfig(explicit) {
  if (explicit) {
    const p = path.resolve(explicit);
    if (!fs.existsSync(p)) fail(`Config not found: ${explicit}`);
    return p;
  }
  for (const ext of ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs']) {
    const p = path.resolve(`playwright.config.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  fail('No playwright.config found in this folder. Run from your project root or pass --config.');
}

// The hook that redirects @playwright/test: --require for CommonJS, plus an ESM loader wherever Node has
// module.register (20.6+). A "type": "module" project needs the loader; a CommonJS project needs it too when a
// fixtures package it uses is ES modules (its `import '@playwright/test'` never passes through require).
let IS_MODULE = false;
const CAN_REGISTER = typeof require('module').register === 'function';
function nodeOptions() {
  const parts = [process.env.NODE_OPTIONS || '', `--require ${JSON.stringify(path.join(LIB, 'register.js'))}`];
  if (IS_MODULE || CAN_REGISTER) parts.push(`--import ${JSON.stringify(require('url').pathToFileURL(path.join(LIB, 'register-esm.mjs')).href)}`);
  return parts.join(' ').trim();
}

function nearestPackageJson(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    const p = path.join(d, 'package.json');
    if (fs.existsSync(p)) return p;
    if (path.dirname(d) === d) return null;
  }
}

function checkProject(configPath) {
  const ext = path.extname(configPath);
  const pkg = nearestPackageJson(path.dirname(configPath));
  let pkgType = null;
  if (pkg) { try { pkgType = JSON.parse(fs.readFileSync(pkg, 'utf8')).type; } catch (e) { fail(`Cannot read ${pkg}: ${e.message}`); } }
  const isModule = ext === '.mjs' || ext === '.mts' || (pkgType === 'module' && !['.cjs', '.cts'].includes(ext));
  if (isModule) {
    // ES modules: imports are redirected by a loader hook registered with module.register (Node 20.6+).
    const [maj, min] = process.versions.node.split('.').map(Number);
    if (maj < 20 || (maj === 20 && min < 6)) {
      fail('This project loads its tests as ES modules. mustfail needs Node 20.6 or newer for that (you have ' + process.versions.node + ').');
    }
  }
  let playwrightVersion = 'unknown';
  try {
    const pj = require.resolve('@playwright/test/package.json', { paths: [path.dirname(configPath)] });
    playwrightVersion = JSON.parse(fs.readFileSync(pj, 'utf8')).version;
  } catch {
    fail('Could not find @playwright/test in this project. Install your dependencies first.');
  }
  const [pmaj, pmin] = playwrightVersion.split('.').map(Number);
  if (pmaj === 1 && pmin < 50) console.warn(`mustfail: Playwright ${playwrightVersion} is older than 1.50, the oldest version mustfail is tested on. It may still work.`);
  return { playwrightVersion, isModule };
}

// Wrapper configs left by a run that was killed (its process is gone) are ours to remove.
function removeStaleWrappers(dir) {
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(/^playwright\.mustfail-(\d+)\.config\.(ts|js|mjs|cjs)$/);
    if (!m || Number(m[1]) === process.pid) continue;
    let alive = true;
    try { process.kill(Number(m[1]), 0); } catch (e) { alive = e.code === 'EPERM'; }
    if (!alive) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch {} }
  }
}
// `only` limits each project to some spec files: { project name: [absolute paths] } (--changed).
function writeWrapper(configPath, outDir, only = null) {
  const dir = path.dirname(configPath);
  // The wrapper is plain JavaScript whatever the user's config is written in (Playwright compiles the
  // config it loads). .mjs/.cjs fix its module type by name, so it does not depend on which package.json
  // happens to sit above the output folder.
  const wrapExt = IS_MODULE ? '.mjs' : '.cjs';
  // The wrapper lives in mustfail's output folder, not next to the user's config: test suites that reset
  // their folder between tests (git clean) would delete it while Playwright still reloads it in new
  // workers. Paths the user's config gives relative to its own folder are made absolute below.
  const wrapper = path.join(outDir, `playwright.mustfail-${process.pid}.config${wrapExt}`);
  const reporter = JSON.stringify(path.join(LIB, 'reporter.js'));
  const userFile = JSON.stringify(IS_MODULE ? require('url').pathToFileURL(configPath).href : configPath);
  const head = IS_MODULE
    ? `// Generated by mustfail. Safe to delete.
import * as loadedNs from ${userFile};
import * as FS from 'node:fs';
import * as PATH from 'node:path';
const loaded = loadedNs.default ?? loadedNs;
const raw = loaded.default || loaded;`
    : `// Generated by mustfail. Safe to delete.
const FS = require('fs');
const PATH = require('path');
const loaded = require(${userFile});
const raw = loaded.default || loaded;`;
  // Each file as a pattern that matches its absolute path and nothing else.
  const pattern = f => `^${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
  // `only` holds real paths; the run may reach the same files through a link, so both spellings match.
  const real = path.dirname(fs.realpathSync.native(configPath));
  const spellings = f => [...new Set([f, path.join(dir, path.relative(real, f))])];
  const patterns = only && Object.fromEntries(Object.entries(only).map(([name, list]) => [name, list.flatMap(spellings).map(pattern)]));
  const body = `${head}
// Relative paths in the user's config are relative to its folder; this file sits elsewhere.
const USER_DIR = ${JSON.stringify(dir)};
const abs = p => (typeof p === 'string' && p && !PATH.isAbsolute(p)) ? PATH.resolve(USER_DIR, p) : p;
// Module paths ('./setup.ts', 'setup.ts') are resolved when the file exists there, as Playwright does;
// package names ('my-pkg/setup') are left for Node to find.
const absModule = p => {
  if (typeof p !== 'string' || !p || PATH.isAbsolute(p)) return p;
  const local = PATH.resolve(USER_DIR, p);
  return p.startsWith('.') || FS.existsSync(local) ? local : p;
};
// A snapshot path template is relative to the config's folder unless it starts with an absolute token.
const absTemplate = t => (typeof t === 'string' && t && !PATH.isAbsolute(t) && !/^\{(testDir|snapshotDir)\}/.test(t)) ? PATH.join(USER_DIR, t) : t;
const tmpl = (e, k) => (e[k] && typeof e[k].pathTemplate === 'string') ? { ...e, [k]: { ...e[k], pathTemplate: absTemplate(e[k].pathTemplate) } } : e;
const dirFields = o => ({
  ...(o.testDir !== undefined ? { testDir: abs(o.testDir) } : {}),
  ...(o.outputDir !== undefined ? { outputDir: abs(o.outputDir) } : {}),
  ...(o.snapshotDir !== undefined ? { snapshotDir: abs(o.snapshotDir) } : {}),
  ...(typeof o.snapshotPathTemplate === 'string' ? { snapshotPathTemplate: absTemplate(o.snapshotPathTemplate) } : {}),
  ...(o.expect ? { expect: tmpl(tmpl(o.expect, 'toHaveScreenshot'), 'toMatchAriaSnapshot') } : {}),
});
const servers = ws => (Array.isArray(ws) ? ws : [ws]).map(w => ({ ...w, cwd: abs(w.cwd !== undefined ? w.cwd : '.') }));
const user = {
  ...raw,
  ...dirFields(raw),
  testDir: abs(raw.testDir !== undefined ? raw.testDir : '.'),
  ...(raw.outputDir === undefined ? { outputDir: abs('test-results') } : {}),
  ...(raw.globalSetup ? { globalSetup: Array.isArray(raw.globalSetup) ? raw.globalSetup.map(absModule) : absModule(raw.globalSetup) } : {}),
  ...(raw.globalTeardown ? { globalTeardown: Array.isArray(raw.globalTeardown) ? raw.globalTeardown.map(absModule) : absModule(raw.globalTeardown) } : {}),
  ...(typeof raw.tsconfig === 'string' ? { tsconfig: abs(raw.tsconfig) } : {}),
  ...(raw.projects ? { projects: raw.projects.map(p => ({ ...p, ...dirFields(p) })) } : {}),
  ...(raw.webServer ? { webServer: Array.isArray(raw.webServer) ? servers(raw.webServer) : servers(raw.webServer)[0] } : {}),
};
const expectMs = Number(process.env.MUSTFAIL_EXPECT_MS || 0);
const userExpect = (user.expect && user.expect.timeout) || 5000;
if (process.env.MUSTFAIL_PREFLIGHT) {
  const pick = u => (u && u.baseURL) || null;
  FS.writeFileSync(process.env.MUSTFAIL_PREFLIGHT, JSON.stringify({
    baseURL: pick(user.use),
    shard: !!user.shard,
    projects: (user.projects || []).map(p => ({ name: p.name || '', baseURL: pick(p.use), dependencies: p.dependencies || [], teardown: p.teardown || null })),
  }));
}
const actionMs = Number(process.env.MUSTFAIL_ACTION_MS || 0);
// Projects other projects depend on (login, seeding, teardown) run once, not once per repeat: their
// repeats would all run up front, before the first real test, as so many extra logins.
const support = new Set((user.projects || []).flatMap(p => [...(p.dependencies || []), ...(p.teardown ? [p.teardown] : [])]));
// --changed: the spec files each project runs. Projects others depend on keep all of theirs.
const ONLY = ${JSON.stringify(patterns)};
const exactly = p => new RegExp(p, process.platform === 'win32' ? 'i' : '');
const onlyFiles = name => (ONLY ? { testMatch: ONLY[name] ? ONLY[name].map(exactly) : /(?!)/ } : {});
// A setting a project makes for itself wins over the config's, so what mustfail changes is set in both places:
// with a project's own repeatEach: 1, most fault runs would never happen.
const REPEAT = Number(process.env.MUSTFAIL_REPEAT || 1);
// No fault applies to the projects others depend on, and when one fails Playwright skips every test after it. So they keep
// the config's own time limits: the short ones come from the tests' assertions, and a sign-in can be slower than those.
const ownLimits = p => {
  const limit = k => (p.use && p.use[k] !== undefined ? p.use[k] : (user.use && user.use[k]) || 0);
  return { expect: p.expect || user.expect || {},
    ...(actionMs ? { use: { ...(p.use || {}), actionTimeout: limit('actionTimeout'), navigationTimeout: limit('navigationTimeout') } } : {}) };
};
const projects = user.projects && user.projects.map(p => (support.has(p.name) ? { ...p, repeatEach: 1, ...ownLimits(p) } : {
  ...p,
  repeatEach: REPEAT, retries: 0, ...onlyFiles(p.name || ''),
  ...(p.expect && expectMs ? { expect: { ...p.expect, timeout: Math.min(p.expect.timeout || 5000, expectMs) } } : {}),
  ...(actionMs ? { use: { ...(p.use || {}), actionTimeout: actionMs } } : {}),
}));
${IS_MODULE ? 'export default' : 'module.exports ='} {
  ...user,
  retries: 0,
  forbidOnly: false,
  // Fault runs fail on purpose: a failure limit from the config (often set for CI) would stop them early.
  maxFailures: 0,
  // Every test runs several times, so a whole-run time limit scales with the repeat count.
  ...(user.globalTimeout ? { globalTimeout: user.globalTimeout * Math.max(1, REPEAT) } : {}),
  // A fault run must never write or rewrite a snapshot from a page showing wrong data.
  ...(process.env.MUSTFAIL_MODE === 'fault' ? { updateSnapshots: 'none' } : {}),
  reporter: [[${reporter}]],
  repeatEach: REPEAT,
  expect: { ...(user.expect || {}), ...(expectMs ? { timeout: Math.min(userExpect, expectMs) } : {}) },
  ...(actionMs ? { use: { ...(user.use || {}), actionTimeout: actionMs, navigationTimeout: Math.max(actionMs, 30000) } } : {}),
  ...(projects ? { projects } : onlyFiles('')),
};
`;
  fs.writeFileSync(wrapper, body);
  return wrapper;
}

// Always run the project's own Playwright, never a copy next to mustfail.
function playwrightCli(configPath) {
  return require.resolve('@playwright/test/cli', { paths: [path.dirname(configPath)] });
}

// The running Playwright child, so a signal sent to mustfail (Ctrl-C, CI timeout, closed terminal)
// reaches it too. spawnSync would block signal handling until the whole phase finished.
let child = null;
function runPlaywright({ configPath, wrapper, env, extra, phase }) {
  // Playwright runs in the directory mustfail was started from, as `npx playwright test -c <config>` would:
  // configs often hold paths relative to it (storage state, test data), and so do file filters in `extra`.
  return new Promise(resolve => {
    child = spawn(process.execPath, [playwrightCli(configPath), 'test', '-c', wrapper, ...extra], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: {
        ...process.env,
        ...env,
        MUSTFAIL_PHASE: phase,
        MUSTFAIL_ROOT: path.dirname(configPath),
        NODE_OPTIONS: nodeOptions(),
        PW_TEST_HTML_REPORT_OPEN: 'never',
      },
    });
    child.on('error', e => { child = null; resolve({ status: null, error: e }); });
    child.on('exit', (status, signal) => { child = null; resolve({ status, signal }); });
  });
}

function preflight({ configPath, wrapper, extra, out }) {
  const infoFile = path.join(out, 'preflight.json');
  fs.rmSync(infoFile, { force: true });
  const res = spawnSync(process.execPath, [playwrightCli(configPath), 'test', '-c', wrapper, '--list', '--reporter=list', ...extra], {
    cwd: process.cwd(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, MUSTFAIL_PREFLIGHT: infoFile, MUSTFAIL_ROOT: path.dirname(configPath),
      NODE_OPTIONS: nodeOptions() },
  });
  const info = readJson(infoFile) || { baseURL: null, projects: [] };
  const perProject = {};
  for (const line of (res.stdout || '').split('\n')) {
    // "  [project] › dir/file.spec.ts:3:5 › title" (the file path may hold spaces)
    const m = /^\s+(?:\[(.+?)\] › )?[^›]+:\d+:\d+ › /.exec(line);
    if (m) { const name = m[1] || ''; perProject[name] = (perProject[name] || 0) + 1; }
  }
  const total = Object.values(perProject).reduce((a, b) => a + b, 0);
  if (!total) fail(`Playwright listed no tests${extra.length ? ` for: ${extra.join(' ')}` : ''}. Check that \`npx playwright test --list\` works with the same arguments.\n${(res.stderr || res.stdout || '').trim().slice(-2000)}`);
  return { ...info, perProject, total };
}

// --changed: the spec files to grade, per project (`only`: null when the branch changed none), and the changed
// files that every test depends on without importing them (`shared`: the config, a setup project). The list comes from
// Playwright's --only-changed, which reads git from the folder of the config it is given: the wrapper goes next to
// the user's config for this one listing (no test runs), so a new spec file git does not track yet is seen too.
function changedSpecs({ configPath, out, base, extra }) {
  // By its real path: git reports real paths, and Playwright compares them as text. Through a link, or a Windows
  // short name (RUNNER~1), nothing would match and a changed test would read as "nothing changed".
  const realConfig = fs.realpathSync.native(configPath);
  const dir = path.dirname(realConfig);
  const listFile = path.join(out, 'changed.json'), infoFile = path.join(out, 'preflight.json');
  for (const f of [listFile, infoFile]) fs.rmSync(f, { force: true });
  let wrapper, res;
  try {
    wrapper = writeWrapper(realConfig, dir);
    res = spawnSync(process.execPath, [playwrightCli(configPath), 'test', '-c', wrapper, '--list', '--reporter=json', `--only-changed=${base.commit}`, ...extra], {
      cwd: process.cwd(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: { ...plainGitPaths(process.env), PLAYWRIGHT_JSON_OUTPUT_NAME: listFile, MUSTFAIL_PREFLIGHT: infoFile, MUSTFAIL_ROOT: dir, NODE_OPTIONS: nodeOptions() },
    });
  } catch (e) {
    fail(`--changed could not write its temporary config next to yours (${e.code || e.message}).`);
  } finally {
    if (wrapper) fs.rmSync(wrapper, { force: true });
  }
  const list = readJson(listFile);
  const errors = list ? (list.errors || []).map(e => e.message || '') : [(res.stderr || res.stdout || '').trim()];
  if (!list || errors.length) fail(`Playwright could not list the changed tests:\n${errors.join('\n').replace(/\u001b\[[\d;]*m/g, '').slice(-2000)}`);
  // Which projects others depend on comes from the config: Playwright's JSON report does not say.
  const support = new Set((readJson(infoFile)?.projects || []).flatMap(p => [...p.dependencies, ...(p.teardown ? [p.teardown] : [])]));
  const only = {}, setup = [];
  for (const [project, files] of Object.entries(filesByProject(list))) {
    const found = files.map(f => path.resolve(list.config.rootDir, f));
    if (support.has(project)) setup.push(...found); else only[project] = found;
  }
  // Playwright lists setup files beside every spec that needs them, changed or not. When it lists nothing else and
  // none of them changed itself, something they import did.
  const edited = setup.filter(f => changedSince(base.commit, f));
  const shared = edited.length || Object.keys(only).length ? edited : setup;
  // Changes that can affect every test and that no import shows: named, not silently skipped.
  if (changedSince(base.commit, realConfig)) shared.unshift(realConfig);
  return { only: Object.keys(only).length ? only : null, shared: [...new Set(shared)] };
}

function askYesNo(question) {
  process.stdout.write(question);
  const buf = Buffer.alloc(64);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let answer = '';
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    try {
      const n = fs.readSync(0, buf, 0, buf.length, null);
      if (n === 0) break;
      answer += buf.toString('utf8', 0, n);
      if (answer.includes('\n')) break;
    } catch (e) {
      if (e.code === 'EAGAIN') { Atomics.wait(pause, 0, 0, 50); continue; }
      break;
    }
  }
  return /^y/i.test(answer.trim());
}

function readJson(p) {
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { fail(`Cannot read ${p} (${e.message}). Playwright may have been stopped while writing it: run mustfail again.`); }
}

// `mustfail fix`: apply the mechanical suggestions from the last report, list the rest.
function runFix(opts) {
  const { fixAll } = require('../lib/fix');
  const reportFile = path.resolve(opts.out, 'report.json');
  let report;
  try { report = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch { fail(`No report at ${reportFile}. Run \`npx mustfail run\` first.`); }
  if (!report.results.some(r => r.suggestions)) { console.log('No fix suggestions in the last report.'); return; }
  const root = path.resolve(report.meta?.root || '.');
  const { applied, skipped, changed } = fixAll(report.results, root, { write: !opts.dryRun });
  const files = Object.keys(changed);
  console.log(opts.dryRun ? `Would change ${files.length} file(s):` : `Changed ${files.length} file(s):`);
  for (const f of files) console.log(`  ${path.relative(process.cwd(), path.resolve(root, f))}`);
  for (const a of applied) console.log(`  ${opts.dryRun ? 'would apply' : 'applied'}  ${a.kind.padEnd(15)} ${a.file}  ${a.title}`);
  if (skipped.length) {
    console.log(`\nLeft for you (${skipped.length}):`);
    for (const s of skipped) console.log(`  ${s.kind.padEnd(15)} ${s.file}  ${s.title}\n      ${s.reason}: ${s.why.replace(/`/g, '')}`);
  }
  if (!opts.dryRun && files.length) console.log('\nRun `npx mustfail run` again to see the new grades. Review the changes with `git diff` first.');
}

// `mustfail save`: write the last report's grades to the file --fail-on weaker reads.
function runSave(opts) {
  const reportFile = path.resolve(opts.out, 'report.json');
  let report;
  try { report = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch { fail(`No report at ${reportFile}. Run \`npx mustfail run\` first.`); }
  if (!report.results.length) { console.log('The last run graded no tests, so there is nothing to save.'); return; }
  const file = path.resolve(opts.grades);
  if (saved.mostlyBroken(report.results)) {
    fail('Most tests in the last run failed with no fault at all, so its grades say nothing. Nothing was saved.\nCheck the app is up and the suite passes on its own (npx playwright test), then run mustfail again.');
  }
  const before = savedGrades(file);
  const used = report.meta?.experimental || [];
  // After a full run every grade is replaced, so there is nothing to mix.
  const partial = report.meta?.filtered || report.meta?.scope === 'changed';
  const mismatch = before && partial && saved.experimentalMismatch(before, used);
  if (mismatch) fail(`The grades in ${opts.grades} ${mismatch}. Nothing was saved.\nRun the same way as before, or save from a full run.`);
  const u = saved.update(before, report);
  try { saved.writeSaved(file, u.grades, used); } catch (e) { fail(`Cannot write ${opts.grades}: ${e.message}`); }
  console.log(`Saved ${u.grades.size} grades to ${opts.grades} (${u.added} new, ${u.changed} changed, ${u.removed} removed).`);
  if (u.lowered.length) {
    console.log('Saved at a lower grade than before, or no longer measurable:');
    for (const t of u.lowered) console.log(`  ${t.file}:${t.line}  ${t.title}: ${t.from} -> ${t.grade}`);
  }
  if (u.keptTag.length) {
    console.log(`Kept the grade saved before, since the last run could not use the ${OUTAGE_TAG} tag these were saved with:`);
    for (const t of u.keptTag) console.log(`  ${t.file}:${t.line}  ${t.title}: ${t.from}`);
  }
  if (u.kept.length) {
    console.log('Kept the grade saved before, since the last run could not judge these (they failed or wavered with no fault, or were skipped):');
    for (const t of u.kept) console.log(`  ${t.file}:${t.line}  ${t.title}: ${t.from}`);
  }
  console.log(`Commit it, and run \`npx mustfail run --fail-on weaker${used.length ? ` --experimental ${used.join(',')}` : ''}\` in CI.`);
}
function savedGrades(file) {
  try { return saved.readSaved(file); } catch (e) { fail(e.message); }
}

// `mustfail upload`: send the last report's grades to a mustfail cloud server.
async function runUpload(opts) {
  const { upload, noticeLine } = require('../lib/upload');
  const reportFile = path.resolve(opts.out, 'report.json');
  let report;
  try { report = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch { fail(`No report at ${reportFile}. Run \`npx mustfail run\` first.`); }
  try {
    const r = await upload({ report, server: opts.server || process.env.MUSTFAIL_SERVER, key: opts.key || process.env.MUSTFAIL_UPLOAD_KEY, project: opts.project, authors: opts.authors !== false });
    if (r.authors) console.log(r.authors);
    console.log(`Uploaded ${r.sent.report.results.length} tests to ${r.sent.project}${r.sent.git.branch ? ` (${r.sent.git.branch})` : ''}.${r.url ? ` ${r.url}` : ''}`);
    const notice = noticeLine(r);
    if (notice) console.log(notice);
  } catch (e) { fail(e.message); }
}

// The GitHub Actions summary page, for orgs whose plan includes it. No plan, or a problem writing it, is a line in the
// log and never the run's exit code.
async function summarize(opts, report, about) {
  if (!opts.summary || !process.env.GITHUB_STEP_SUMMARY) return;
  const plan = await paidFeatures(opts);
  const problem = plan.ok ? writeSummary(report, { failOn: opts.failOn || [], file: opts.grades, ...about })
    : `Grades not added to the GitHub summary page (--no-summary hides this note). ${plan.message}`;
  if (problem) console.log(problem);
}

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

/** A path with its links resolved, for one that may not exist yet: on macOS /var is a link to /private/var. */
function realPath(p) {
  try { return fs.realpathSync.native(p); } catch { return path.dirname(p) === p ? p : path.join(realPath(path.dirname(p)), path.basename(p)); }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.cmd || opts.cmd === 'help') { console.log(HELP); return; }
  if (opts.cmd === 'version') { console.log(VERSION); return; }
  if (opts.cmd === 'fix') return runFix(opts);
  if (opts.cmd === 'save') return runSave(opts);
  if (opts.cmd === 'upload') return runUpload(opts);
  if (opts.cmd !== 'run') fail(`Unknown command: ${opts.cmd}\n\n${HELP}`);

  // Read before the run: a missing or broken file should not cost a whole run to find out.
  const known = opts.failOn?.includes('weaker') ? savedGrades(path.resolve(opts.grades)) : null;
  if (opts.failOn?.includes('weaker') && !known) {
    fail(`--fail-on weaker compares with saved grades, and there is no ${opts.grades}.\nMake one from a full run: npx mustfail run, then npx mustfail save. Commit the file.`);
  }
  const mismatch = known && saved.experimentalMismatch(known, opts.experimental);
  if (mismatch) fail(`The grades in ${opts.grades} ${mismatch}.\nRun the same way as they were saved, or save them again from a full run.`);
  const configPath = findConfig(opts.config);
  const { playwrightVersion, isModule } = checkProject(configPath);
  IS_MODULE = !!isModule;
  const out = path.resolve(opts.out);
  // The output folder gets a .gitignore for everything in it, and files of ours are deleted from it.
  const inside = path.relative(realPath(out), realPath(path.dirname(configPath)));
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) fail(`--out ${opts.out} holds your Playwright config. Give mustfail a folder of its own.`);
  try {
    if (!fs.existsSync(out)) fs.mkdirSync(out, { recursive: true });
    fs.accessSync(out, fs.constants.W_OK);
    // baseline.json and plan.json hold samples of what the API returned (names, emails, whatever the app
    // shows). Keep the folder out of git unless the user decides otherwise.
    const ignore = path.join(out, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '# Created by mustfail: this folder holds samples of API responses.\n*\n');
  } catch (e) {
    fail(`Cannot write to the output folder ${out} (${e.code || e.message}). Pick another with --out.`);
  }
  const files = {
    baseline: path.join(out, 'baseline.json'),
    plan: path.join(out, 'plan.json'),
    faults: path.join(out, 'faults.json'),
    retryPlan: path.join(out, 'retry-plan.json'),
    retry: path.join(out, 'retry.json'),
    confirmPlan: path.join(out, 'confirm-plan.json'),
    confirm: path.join(out, 'confirm.json'),
    report: path.join(out, 'report.json'),
    html: path.join(out, 'report.html'),
  };

  removeStaleWrappers(path.dirname(configPath)); // left next to the config by mustfail before alpha.36
  removeStaleWrappers(out);
  const wrapper = writeWrapper(configPath, out);
  // Ctrl-C, a closed terminal or a sleeping laptop that kills the run must not leave our config behind.
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      const kill = how => { try { child && child.kill(how); } catch {} };
      // Asked twice (GitHub Actions sends SIGINT, then SIGTERM): do not wait any longer.
      if (stopping) return kill('SIGTERM');
      stopping = true;
      // Stop Playwright first (it shuts down its workers and web server), then remove our config.
      const done = () => { try { fs.rmSync(wrapper, { force: true }); } catch {} process.exit(sig === 'SIGINT' ? 130 : 143); };
      if (!child) return done();
      child.once('exit', done);
      // Always SIGINT first: it is what Playwright cleans up on. Ctrl-C in a terminal already reached it (same
      // process group), and a second SIGINT would make it skip its own cleanup, so give it a moment to stop by itself.
      if (sig === 'SIGINT') setTimeout(kill, 3000, 'SIGINT').unref(); else kill('SIGINT');
      // Interrupted while its workers start, Playwright can wait minutes for one that never got the message. SIGTERM
      // makes our reporter end that process, which still stops the web server (reporter.js). SIGKILL would not.
      setTimeout(kill, 8000, 'SIGTERM').unref();
      setTimeout(() => { kill('SIGKILL'); done(); }, 15000).unref();
    });
  }
  const started = Date.now();
  try {
    console.log(`mustfail: Playwright ${playwrightVersion}, config ${path.relative(process.cwd(), configPath) || configPath}`);
    const scope = { ...(saved.narrows(opts.extra) ? { filtered: true } : {}), ...(opts.experimental.length ? { experimental: opts.experimental } : {}) };
    if (opts.changed) {
      let base;
      try { base = branchPoint(opts.baseRef, { cwd: path.dirname(configPath) }); } catch (e) { fail(e.message); }
      Object.assign(scope, { scope: 'changed', base: base.ref, baseCommit: base.commit });
      const { only, shared } = changedSpecs({ configPath, out, base, extra: opts.extra });
      const against = `${base.ref} (${base.commit.slice(0, 7)})`;
      if (shared.length) {
        console.log(`Note: ${shared.map(f => path.relative(process.cwd(), f)).join(', ')} changed too, which can affect any test. Only a full run checks the others.`);
      }
      if (!only) {
        // The old report goes: `upload` or `save` after this must not send or keep grades from another run.
        for (const f of Object.values(files)) fs.rmSync(f, { force: true });
        const graded = { counts: {}, results: [] };
        const meta = { when: stamp(), mustfail: VERSION, playwright: playwrightVersion, seconds: Math.round((Date.now() - started) / 1000), root: '.', ...scope };
        fs.writeFileSync(files.report, JSON.stringify({ version: REPORT_VERSION, meta, ...graded }, null, 1));
        writeHtml(files.html, graded, meta);
        await summarize(opts, { meta, ...graded });
        console.log(`No spec file changed since ${against}, nor anything one imports. Nothing to grade.`);
        if (base.atHead) console.log(`This checkout is at that commit, so there was no branch to compare. After a merge, name the commit before it: --changed HEAD~1`);
        return;
      }
      const specs = [...new Set(Object.values(only).flat())];
      console.log(`Changed since ${against}: ${specs.length} spec file${specs.length === 1 ? '' : 's'}`);
      for (const f of specs.slice(0, 20)) console.log(`  ${path.relative(process.cwd(), f)}`);
      if (specs.length > 20) console.log(`  and ${specs.length - 20} more`);
      writeWrapper(configPath, out, only);
    }
    const pre = preflight({ configPath, wrapper, extra: opts.extra, out });
    if (pre.shard) fail('Your config sets `shard`, which mustfail cannot run with: Playwright would give the baseline and the fault runs different tests.\nLeave it out for mustfail, and give each job its own files or --project instead.');
    const support = new Set(pre.projects.flatMap(p => [...p.dependencies, ...(p.teardown ? [p.teardown] : [])]));
    const selected = Object.keys(pre.perProject);
    const topLevel = selected.filter(p => !support.has(p));
    const projectArg = opts.extra.some(a => a === '--project' || a.startsWith('--project='));
    if (topLevel.length > 1 && !projectArg) {
      fail(`This selection runs ${topLevel.length} projects: ${topLevel.join(', ')}.\n` +
        'Running every project at once can include cleanup or destructive projects, and runs shared tests more than once.\n' +
        'Pick one with: npx mustfail run -- --project=<name> [files or folders]');
    }
    const urls = [...new Set([pre.baseURL, ...pre.projects.filter(p => selected.includes(p.name)).map(p => p.baseURL)].filter(Boolean))];
    const remote = urls.filter(u => !isLocalUrl(u));
    const testRuns = pre.total;
    console.log(`Selected ${testRuns} tests${selected.some(Boolean) ? ` in ${selected.length} project(s): ${selected.map(p => `${p} (${pre.perProject[p]})`).join(', ')}` : ''}`);
    console.log(`Target: ${urls.join(', ') || 'no baseURL set'}`);
    const halve = opts.experimental.includes('halve-list');
    const api = opts.experimental.includes('api-tests') ? { MUSTFAIL_API: '1' } : {};
    console.log(`This will run each test up to ${2 + 1 + opts.maxTargeted + 4 + (halve ? 1 : 0)} times (2 baseline, 1 blackout, up to ${opts.maxTargeted} targeted faults, up to 2 probes of the page's main list, ${halve ? '1 halved list, ' : ''}1 failed write, 1 flip of true/false fields).`);
    if (remote.length && !opts.allowRemote) {
      fail(`\nThe target is not local (${remote.join(', ')}).\n` +
        'Fault runs repeat every request your tests make, including creates, updates and deletes that the fault does not target.\n' +
        'On a shared environment that means extra test data and load. If you accept that, rerun with --allow-remote.');
    }
    if (!opts.yes && process.stdin.isTTY && !askYesNo('Continue? [y/N] ')) { console.log('Stopped.'); return; }
    let previous = null;
    try { previous = readJson(files.report); } catch {}
    for (const f of Object.values(files)) fs.rmSync(f, { force: true });
    console.log('1/3 Baseline: running the suite twice with no faults');
    await runPlaywright({ configPath, wrapper, extra: opts.extra, phase: 'baseline',
      env: { ...api, MUSTFAIL_MODE: 'baseline', MUSTFAIL_REPEAT: '2', MUSTFAIL_RESULTS: files.baseline } });
    const baseline = readJson(files.baseline);
    if (!baseline || baseline.rows.length === 0) fail('The baseline run produced no results. Check that `npx playwright test` works in this project.');

    // baseURL says where the page is, not where its API is: a local page can save to a shared one. The baseline shows it.
    const outside = opts.allowRemote ? [] : remoteWrites(baseline.rows);
    if (outside.length) {
      fail(`\nYour tests save data to an address that is not local:\n${outside.slice(0, 5).map(w => `  ${w}`).join('\n')}${outside.length > 5 ? `\n  and ${outside.length - 5} more` : ''}\n` +
        'Stopped before the fault runs, which would repeat those writes many times over. If you accept that, rerun with --allow-remote.');
    }

    const ran = baseline.rows.filter(r => r.status !== 'skipped' && !(baseline.setupProjects || []).includes(r.project));
    if (ran.length && !ran.some(r => r.traffic)) {
      console.log('Note: mustfail saw no test using its `test` object, so it could record nothing. It hooks `@playwright/test` imports in your own files ' +
        'and in shared fixtures packages; tests that create their own browser context, never open a page, or get `test` from a package while ' +
        'MUSTFAIL_HOOK_PACKAGES=0 is set are out of its reach.');
    } else if (ran.some(r => r.traffic && r.traffic.noBodyTracking)) {
      console.log(`Note: this Playwright version (${playwrightVersion}) changed an internal mustfail uses to tell a test's body from its setup and teardown. ` +
        'Faults will also apply during setup and teardown, and setup writes count as the test\'s own. Please report this.');
    }
    // Tests tagged as surviving an outage skip the run with every API call failing, if the plan includes the tag.
    const tagged = new Set(ran.filter(r => r.survivesOutage).map(r => r.key)).size;
    const tagOn = tagged ? await paidFeatures(opts) : null;
    if (tagged) {
      const count = `${tagged} test${tagged === 1 ? '' : 's'} tagged ${OUTAGE_TAG}`;
      console.log(tagOn.ok ? `   ${count}: not run with every API call failing.` : `Note: ${count}, graded as if untagged.`);
      if (tagOn.message) console.log(`   ${tagOn.message}`);
    }
    const plan = buildPlan(baseline, { maxTargeted: opts.maxTargeted, experimental: opts.experimental, outageTag: !!tagOn?.ok });
    const expectMs = opts.expectTimeout || Math.max(1500, Math.ceil(plan.slowestExpectMs * 3));
    fs.writeFileSync(files.plan, JSON.stringify(plan, null, 1));
    const planned = Object.keys(plan.tests).length;
    const faultRuns = Object.values(plan.tests).reduce((n, t) => n + t.faults.length, 0);
    console.log(`2/3 Planned ${faultRuns} fault runs for ${planned} tests (${Object.keys(plan.excluded).length} not measurable); assertion timeout ${expectMs} ms`);

    if (planned > 0) {
      console.log('3/3 Fault runs (failures here are expected: a failure means the test noticed)');
      await runPlaywright({ configPath, wrapper, extra: opts.extra, phase: 'faults',
        env: { ...api, MUSTFAIL_MODE: 'fault', MUSTFAIL_PLAN: files.plan, MUSTFAIL_REPEAT: String(plan.maxFaults),
          MUSTFAIL_RESULTS: files.faults, MUSTFAIL_EXPECT_MS: String(expectMs),
          ...(opts.actionTimeout ? { MUSTFAIL_ACTION_MS: String(opts.actionTimeout) } : {}) } });
    }
    const faults = readJson(files.faults);
    if (planned > 0 && (!faults || !faults.rows.some(r => r.fault))) {
      const setup = faults && faults.rows.find(r => (faults.setupProjects || []).includes(r.project) && r.status !== 'passed' && r.status !== 'skipped');
      if (setup) fail(`The setup test "${printable(setup.title)}" (${setup.file}:${setup.line}) failed before the fault runs, so Playwright skipped them all. Nothing was graded.\n  ${setup.error}`);
      fail('The fault runs produced no results: Playwright stopped before any of them finished (see its output above). Nothing was graded.');
    }
    // Runs that broke in setup for a reason the fault cannot explain: re-run the likely culprits clean,
    // then retry those runs once (lost.js).
    const retry = planned > 0 ? retryPlan(plan, faults.rows) : null;
    if (retry) {
      const retryFiles = { plan: files.retryPlan, faults: files.retry };
      fs.writeFileSync(retryFiles.plan, JSON.stringify(retry.plan, null, 1));
      console.log(`   ${retry.lost} fault runs broke in setup before their fault touched anything. Re-running ${retry.clean.length} tests that failed just before them with no fault, then retrying those runs.`);
      await runPlaywright({ configPath, wrapper, extra: opts.extra, phase: 'retry',
        env: { ...api, MUSTFAIL_MODE: 'fault', MUSTFAIL_PLAN: retryFiles.plan, MUSTFAIL_REPEAT: String(retry.plan.maxFaults),
          MUSTFAIL_RESULTS: retryFiles.faults, MUSTFAIL_EXPECT_MS: String(expectMs),
          ...(opts.actionTimeout ? { MUSTFAIL_ACTION_MS: String(opts.actionTimeout) } : {}) } });
      const again = readJson(retryFiles.faults) || { rows: [] };
      const merged = mergeRetry(faults.rows, again.rows, retry.clean);
      faults.rows = merged.rows;
      const name = k => { const m = plan.info[k]; return m ? `${m.file}:${m.line} ${printable(m.title)}` : k; };
      faults.lost = merged.info && { ...merged.info, suspects: retry.clean.map(name) };
      fs.writeFileSync(files.faults, JSON.stringify(faults, null, 1));
    }
    const faultEnv = { ...api, MUSTFAIL_MODE: 'fault', MUSTFAIL_EXPECT_MS: String(expectMs),
      ...(opts.actionTimeout ? { MUSTFAIL_ACTION_MS: String(opts.actionTimeout) } : {}) };
    let graded = grade(plan, faults || { rows: [] });
    // Each strong or write-gated grade rests on one run. Repeat that run once; where the two disagree the
    // weaker result counts (confirm.js).
    const recheck = planned > 0 && opts.confirm ? confirmPlan(plan, faults.rows, graded) : null;
    if (recheck) {
      const confirmFiles = { plan: files.confirmPlan, faults: files.confirm };
      fs.writeFileSync(confirmFiles.plan, JSON.stringify(recheck.plan, null, 1));
      console.log(`   Repeating the ${recheck.count} ${recheck.count === 1 ? 'run a strong or write-gated grade rests' : 'runs that strong and write-gated grades rest'} on`);
      await runPlaywright({ configPath, wrapper, extra: opts.extra, phase: 'confirm',
        env: { ...faultEnv, MUSTFAIL_PLAN: confirmFiles.plan, MUSTFAIL_REPEAT: String(recheck.plan.maxFaults), MUSTFAIL_RESULTS: confirmFiles.faults } });
      const again = readJson(confirmFiles.faults) || { rows: [] };
      const merged = mergeConfirm(faults.rows, again.rows);
      faults.rows = merged.rows;
      faults.confirm = { repeated: recheck.count, same: merged.same, differed: merged.differed };
      fs.writeFileSync(files.faults, JSON.stringify(faults, null, 1));
      graded = grade(plan, faults);
      if (merged.differed) console.log(`   ${merged.differed} of them came out differently the second time; the weaker result is counted (see the notes).`);
    }
    for (const r of graded.results) delete r.decidedBy;
    // Phase 2: what to change in each test graded below strong. Reads the baseline only; grades stay as they are.
    try { suggest(graded, plan, (faults && faults.rootDir) || process.cwd()); } catch (e) { console.log(`   Could not build fix suggestions: ${e.message}`); }
    for (const r of graded.results) { delete r.ownWriteSurvived; delete r.stoppedAt; delete r.emptyListSurvived; delete r.halveSurvived; }
    const since = compare(previous, graded);
    if (since) graded.since = since;
    const meta = { when: stamp(), mustfail: VERSION, playwright: playwrightVersion,
      seconds: Math.round((Date.now() - started) / 1000),
      // Suggestion paths are relative to this folder (Playwright's rootDir), itself relative to here.
      root: path.relative(process.cwd(), (faults && faults.rootDir) || process.cwd()) || '.', ...scope };
    fs.writeFileSync(files.report, JSON.stringify({ version: REPORT_VERSION, meta, ...graded }, null, 1));
    writeHtml(files.html, graded, meta);
    const paint = painter(wantsColour() && (await paidFeatures(opts)).ok);
    printConsole(graded, paint);
    for (const line of compareLines(since, paint)) console.log(line);
    if (since) console.log('');
    const unusable = saved.mostlyBroken(graded.results);
    const broken = graded.results.filter(saved.failedClean).length;
    if (unusable) {
      console.log(`Note: ${broken} of ${graded.results.length} tests fail with no fault at all. Check the app is up and the suite passes on its own (npx playwright test) before reading these grades.`);
    }
    console.log(`Report: ${path.relative(process.cwd(), files.html)}  (${meta.seconds} s total)`);
    let result = null, hit = [];
    if (known) {
      result = saved.check(known, { meta, results: graded.results }, opts.failOn);
      for (const line of saved.checkLines(result, opts.grades, paint)) console.log(line);
      if (result.weaker.length || result.failing.length) process.exitCode = 1;
    } else if (opts.failOn?.length) {
      hit = graded.results.filter(r => opts.failOn.includes(r.grade));
      if (hit.length) { console.log(paint.red(`--fail-on: ${hit.length} tests graded ${[...new Set(hit.map(r => r.grade))].join(', ')}.`)); process.exitCode = 1; }
    }
    // Not a pass: with the app down no test can get a listed grade, and CI would go green on a run that checked nothing.
    if (unusable && opts.failOn?.length && !process.exitCode) {
      console.log(paint.red('--fail-on: too few tests could be judged to say this run passed.'));
      process.exitCode = 2;
    }
    await summarize(opts, { meta, ...graded }, { check: result, hit, unusable });
  } finally {
    fs.rmSync(wrapper, { force: true });
  }
}

main().catch(e => {
  if (e instanceof Stop) { console.error(e.message); process.exitCode = 2; }
  else { console.error(e && e.stack || e); process.exitCode = 1; }
});
