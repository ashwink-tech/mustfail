'use strict';
// Starting, listing and stopping the project's own Playwright.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { changedSince, filesByProject, plainGitPaths } = require('../changed');
const { fail } = require('./stop');
const { readJson } = require('./output');
const { nodeOptions, playwrightCli } = require('./project');
const { writeWrapper } = require('./wrapper');

/** The projects other projects depend on (login, seeding, teardown), from what the wrapper reported. */
const supportProjects = projects => new Set((projects || []).flatMap(p => [...p.dependencies, ...(p.teardown ? [p.teardown] : [])]));

// The running Playwright child, so a signal sent to mustfail (Ctrl-C, CI timeout, closed terminal)
// reaches it too. spawnSync would block signal handling until the whole phase finished.
let child = null;
function runPlaywright({ project, wrapper, env, extra, phase }) {
  // Playwright runs in the directory mustfail was started from, as `npx playwright test -c <config>` would:
  // configs often hold paths relative to it (storage state, test data), and so do file filters in `extra`.
  return new Promise(resolve => {
    child = spawn(process.execPath, [playwrightCli(project.configPath), 'test', '-c', wrapper, ...extra], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: {
        ...process.env,
        ...env,
        MUSTFAIL_PHASE: phase,
        MUSTFAIL_ROOT: path.dirname(project.configPath),
        NODE_OPTIONS: nodeOptions(project.isModule),
        PW_TEST_HTML_REPORT_OPEN: 'never',
      },
    });
    child.on('error', e => { child = null; resolve({ status: null, error: e }); });
    child.on('exit', (status, signal) => { child = null; resolve({ status, signal }); });
  });
}

/** What a run would select, without running it: tests per project, baseURLs and which projects others depend on. */
function preflight({ project, wrapper, extra, out }) {
  const infoFile = path.join(out, 'preflight.json');
  fs.rmSync(infoFile, { force: true });
  const res = spawnSync(process.execPath, [playwrightCli(project.configPath), 'test', '-c', wrapper, '--list', '--reporter=list', ...extra], {
    cwd: process.cwd(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, MUSTFAIL_PREFLIGHT: infoFile, MUSTFAIL_ROOT: path.dirname(project.configPath),
      NODE_OPTIONS: nodeOptions(project.isModule) },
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

/** Says which tests are about to run and where, and stops when it should not: a shard, or several projects at once.
 * Returns their baseURLs. */
function select({ opts, project, wrapper, out }) {
  const pre = preflight({ project, wrapper, extra: opts.extra, out });
  if (pre.shard) fail('Your config sets `shard`, which mustfail cannot run with: Playwright would give the baseline and the fault runs different tests.\nLeave it out for mustfail, and give each job its own files or --project instead.');
  const support = supportProjects(pre.projects);
  const selected = Object.keys(pre.perProject);
  const topLevel = selected.filter(p => !support.has(p));
  const projectArg = opts.extra.some(a => a === '--project' || a.startsWith('--project='));
  if (topLevel.length > 1 && !projectArg) {
    fail(`This selection runs ${topLevel.length} projects: ${topLevel.join(', ')}.\n` +
      'Running every project at once can include cleanup or destructive projects, and runs shared tests more than once.\n' +
      `Pick one with: npx mustfail ${opts.cmd} -- --project=<name> [files or folders]`);
  }
  const urls = [...new Set([pre.baseURL, ...pre.projects.filter(p => selected.includes(p.name)).map(p => p.baseURL)].filter(Boolean))];
  console.log(`Selected ${pre.total} tests${selected.some(Boolean) ? ` in ${selected.length} project(s): ${selected.map(p => `${p} (${pre.perProject[p]})`).join(', ')}` : ''}`);
  console.log(`Target: ${urls.join(', ') || 'no baseURL set'}`);
  return { urls };
}

// --changed: the spec files to grade, per project (`only`: null when the branch changed none), and the changed
// files that every test depends on without importing them (`shared`: the config, a setup project). The list comes from
// Playwright's --only-changed, which reads git from the folder of the config it is given: the wrapper goes next to
// the user's config for this one listing (no test runs), so a new spec file git does not track yet is seen too.
function changedSpecs({ project, out, base, extra }) {
  // By its real path: git reports real paths, and Playwright compares them as text. Through a link, or a Windows
  // short name (RUNNER~1), nothing would match and a changed test would read as "nothing changed".
  const realConfig = fs.realpathSync.native(project.configPath);
  const dir = path.dirname(realConfig);
  const listFile = path.join(out, 'changed.json'), infoFile = path.join(out, 'preflight.json');
  for (const f of [listFile, infoFile]) fs.rmSync(f, { force: true });
  let wrapper, res;
  try {
    wrapper = writeWrapper({ ...project, configPath: realConfig }, dir);
    res = spawnSync(process.execPath, [playwrightCli(project.configPath), 'test', '-c', wrapper, '--list', '--reporter=json', `--only-changed=${base.commit}`, ...extra], {
      cwd: process.cwd(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: { ...plainGitPaths(process.env), PLAYWRIGHT_JSON_OUTPUT_NAME: listFile, MUSTFAIL_PREFLIGHT: infoFile, MUSTFAIL_ROOT: dir, NODE_OPTIONS: nodeOptions(project.isModule) },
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
  const support = supportProjects(readJson(infoFile)?.projects);
  const only = {}, setup = [];
  for (const [name, files] of Object.entries(filesByProject(list))) {
    const found = files.map(f => path.resolve(list.config.rootDir, f));
    if (support.has(name)) setup.push(...found); else only[name] = found;
  }
  // Playwright lists setup files beside every spec that needs them, changed or not. When it lists nothing else and
  // none of them changed itself, something they import did.
  const edited = setup.filter(f => changedSince(base.commit, f));
  const shared = edited.length || Object.keys(only).length ? edited : setup;
  // Changes that can affect every test and that no import shows: named, not silently skipped.
  if (changedSince(base.commit, realConfig)) shared.unshift(realConfig);
  return { only: Object.keys(only).length ? only : null, shared: [...new Set(shared)] };
}

/** Ctrl-C, a closed terminal or a CI timeout: stops Playwright and its web server, then runs `cleanUp` and exits. */
function stopOnSignals(cleanUp) {
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      const kill = how => { try { child && child.kill(how); } catch {} };
      // Asked twice (GitHub Actions sends SIGINT, then SIGTERM): do not wait any longer.
      if (stopping) return kill('SIGTERM');
      stopping = true;
      // Stop Playwright first (it shuts down its workers and web server), then remove our config.
      const done = () => { cleanUp(); process.exit(sig === 'SIGINT' ? 130 : 143); };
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
}

module.exports = { runPlaywright, select, changedSpecs, stopOnSignals };
