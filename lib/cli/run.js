'use strict';
// `mustfail run`: selects the tests, records a baseline, plans the faults, runs them, grades and reports. The order of
// the steps is here; how each one works is in the module it calls.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { buildPlan } = require('../plan');
const { grade } = require('../grade');
const { suggest } = require('../suggest');
const { addUnstarted, retryPlan, mergeRetry } = require('../lost');
const { isLost } = require('../runs');
const { confirmPlan, mergeConfirm } = require('../confirm');
const { compare, compareLines } = require('../compare');
const { printConsole, writeHtml } = require('../report');
const { branchPoint } = require('../changed');
const { isLocalUrl, remoteWrites } = require('../target');
const { paidFeatures } = require('../paid');
const { wantsColour, painter } = require('../colour');
const { writeSummary } = require('../summary');
const { OUTAGE_TAG, printable, partsOf } = require('../shared');
const corrections = require('../corrections');
const saved = require('../saved');
const { fail } = require('./stop');
const { findConfig, checkProject, readCorrections } = require('./project');
const { writeWrapper, removeStaleWrappers } = require('./wrapper');
const { runPlaywright, preflight, changedSpecs, supportProjects, stopOnSignals } = require('./playwright');
const { filesIn, removeAll, prepareFolder, readJson, savedGrades } = require('./output');
const VERSION = require('../../package.json').version;

// The shape of report.json. Goes up when a tool reading it would get something wrong: a field removed, renamed or given
// another meaning. A field added does not change it.
const REPORT_VERSION = 1;

const here = f => path.relative(process.cwd(), f);
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 1));
/** What the worker modules must know about the options, in every phase. */
const optionEnv = opts => ({ MUSTFAIL_CORRECTIONS: opts.corrections?.text || '', ...(opts.experimental.includes('api-tests') ? { MUSTFAIL_API: '1' } : {}) });

/** The baseline runs of the tests themselves: not skipped, and not a setup project's. */
const testRuns = baseline => baseline.rows.filter(r => r.status !== 'skipped' && !(baseline.setupProjects || []).includes(r.project));

/** The saved grades `--fail-on weaker` compares with, or null when it is not asked for. */
function gradesToBeat(opts) {
  if (!opts.failOn?.includes('weaker')) return null;
  const known = savedGrades(path.resolve(opts.grades));
  if (!known) {
    fail(`--fail-on weaker compares with saved grades, and there is no ${opts.grades}.\nMake one from a full run: npx mustfail run, then npx mustfail save. Commit the file.`);
  }
  const mismatch = saved.experimentalMismatch(known, opts.experimental);
  if (mismatch) fail(`The grades in ${opts.grades} ${mismatch}.\nRun the same way as they were saved, or save them again from a full run.`);
  return known;
}

/** --changed: narrows the wrapper to the spec files the branch changed. False when there are none to grade. */
async function narrowToChanged(ctx) {
  const { opts, project, out, scope } = ctx;
  let base;
  try { base = branchPoint(opts.baseRef, { cwd: path.dirname(project.configPath) }); } catch (e) { fail(e.message); }
  Object.assign(scope, { scope: 'changed', base: base.ref, baseCommit: base.commit });
  const { only, shared } = changedSpecs({ project, out, base, extra: opts.extra });
  const against = `${base.ref} (${base.commit.slice(0, 7)})`;
  if (shared.length) {
    console.log(`Note: ${shared.map(here).join(', ')} changed too, which can affect any test. Only a full run checks the others.`);
  }
  if (!only) {
    // The old report goes: `upload` or `save` after this must not send or keep grades from another run.
    removeAll(ctx.files);
    const graded = { counts: {}, results: [] };
    const meta = writeReport(ctx, graded, '.');
    await summarize(opts, { meta, ...graded });
    console.log(`No spec file changed since ${against}, nor anything one imports. Nothing to grade.`);
    if (base.atHead) console.log(`This checkout is at that commit, so there was no branch to compare. After a merge, name the commit before it: --changed HEAD~1`);
    return false;
  }
  const specs = [...new Set(Object.values(only).flat())];
  console.log(`Changed since ${against}: ${specs.length} spec file${specs.length === 1 ? '' : 's'}`);
  for (const f of specs.slice(0, 20)) console.log(`  ${here(f)}`);
  if (specs.length > 20) console.log(`  and ${specs.length - 20} more`);
  writeWrapper(project, out, only);
  return true;
}

/** Says what is about to run and where, and stops when it should not: several projects at once, or a shared target. */
function checkSelection({ opts, project, wrapper, out }) {
  const pre = preflight({ project, wrapper, extra: opts.extra, out });
  if (pre.shard) fail('Your config sets `shard`, which mustfail cannot run with: Playwright would give the baseline and the fault runs different tests.\nLeave it out for mustfail, and give each job its own files or --project instead.');
  const support = supportProjects(pre.projects);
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
  console.log(`Selected ${pre.total} tests${selected.some(Boolean) ? ` in ${selected.length} project(s): ${selected.map(p => `${p} (${pre.perProject[p]})`).join(', ')}` : ''}`);
  console.log(`Target: ${urls.join(', ') || 'no baseURL set'}`);
  const halve = opts.experimental.includes('halve-list');
  console.log(`This will run each test up to ${2 + 1 + opts.maxTargeted + 4 + (halve ? 1 : 0)} times (2 baseline, 1 blackout, up to ${opts.maxTargeted} targeted faults, up to 2 probes of the page's main list, ${halve ? '1 halved list, ' : ''}1 failed write, 1 flip of true/false fields).`);
  if (remote.length && !opts.allowRemote) {
    fail(`\nThe target is not local (${remote.join(', ')}).\n` +
      'Fault runs repeat every request your tests make, including creates, updates and deletes that the fault does not target.\n' +
      'On a shared environment that means extra test data and load. If you accept that, rerun with --allow-remote.');
  }
}

/** Runs the suite twice with no fault, and stops when what it recorded says the fault runs should not go ahead. */
async function recordBaseline({ opts, project, wrapper, files }) {
  console.log('1/3 Baseline: running the suite twice with no faults');
  await runPlaywright({ project, wrapper, extra: opts.extra, phase: 'baseline',
    env: { ...optionEnv(opts), MUSTFAIL_MODE: 'baseline', MUSTFAIL_REPEAT: '2', MUSTFAIL_RESULTS: files.baseline } });
  const baseline = readJson(files.baseline);
  if (!baseline || baseline.rows.length === 0) fail('The baseline run produced no results. Check that `npx playwright test` works in this project.');

  // baseURL says where the page is, not where its API is: a local page can save to a shared one. The baseline shows it.
  const outside = opts.allowRemote ? [] : remoteWrites(baseline.rows);
  if (outside.length) {
    fail(`\nYour tests save data to an address that is not local:\n${outside.slice(0, 5).map(w => `  ${w}`).join('\n')}${outside.length > 5 ? `\n  and ${outside.length - 5} more` : ''}\n` +
      'Stopped before the fault runs, which would repeat those writes many times over. If you accept that, rerun with --allow-remote.');
  }

  // A name with a typing error changes nothing, and would look like a correction that does not work.
  const unused = corrections.unusedCalls(baseline.rows.flatMap(r => r.traffic?.endpoints || []).map(e => partsOf(e.key)));
  if (unused.length) console.log(`Note: no test in this run made ${unused.length === 1 ? 'this call' : 'these calls'} from ${corrections.FILE}: ${unused.join(', ')}`);

  const ran = testRuns(baseline);
  if (ran.length && !ran.some(r => r.traffic)) {
    console.log('Note: mustfail saw no test using its `test` object, so it could record nothing. It hooks `@playwright/test` imports in your own files ' +
      'and in shared fixtures packages; tests that create their own browser context, never open a page, or get `test` from a package while ' +
      'MUSTFAIL_HOOK_PACKAGES=0 is set are out of its reach.');
  } else if (ran.some(r => r.traffic && r.traffic.noBodyTracking)) {
    console.log(`Note: this Playwright version (${project.playwrightVersion}) changed an internal mustfail uses to tell a test's body from its setup and teardown. ` +
      'Faults will also apply during setup and teardown, and setup writes count as the test\'s own. Please report this.');
  }
  return baseline;
}

/** Plans the faults. Tests tagged as surviving an outage skip the run with every API call failing, if the plan the user
 * pays for includes the tag. */
async function planFaults({ opts }, baseline) {
  const ran = testRuns(baseline);
  const tagged = new Set(ran.filter(r => r.survivesOutage).map(r => r.key)).size;
  const tagOn = tagged ? await paidFeatures(opts) : null;
  if (tagged) {
    const count = `${tagged} test${tagged === 1 ? '' : 's'} tagged ${OUTAGE_TAG}`;
    console.log(tagOn.ok ? `   ${count}: not run with every API call failing.` : `Note: ${count}, graded as if untagged.`);
    if (tagOn.message) console.log(`   ${tagOn.message}`);
  }
  return buildPlan(baseline, { maxTargeted: opts.maxTargeted, experimental: opts.experimental, outageTag: !!tagOn?.ok });
}

/** Runs one plan's faults in one Playwright invocation, and returns what the reporter wrote (null when nothing did). */
async function runFaults({ opts, project, wrapper }, { phase, plan, planFile, resultsFile, expectMs }) {
  writeJson(planFile, plan);
  await runPlaywright({ project, wrapper, extra: opts.extra, phase,
    env: { ...optionEnv(opts), MUSTFAIL_MODE: 'fault', MUSTFAIL_PLAN: planFile, MUSTFAIL_REPEAT: String(plan.maxFaults),
      MUSTFAIL_RESULTS: resultsFile, MUSTFAIL_EXPECT_MS: String(expectMs),
      ...(opts.actionTimeout ? { MUSTFAIL_ACTION_MS: String(opts.actionTimeout) } : {}) } });
  const results = readJson(resultsFile);
  return results && { ...results, rows: addUnstarted(plan, results.rows) };
}

/** Runs that broke in setup for a reason the fault cannot explain: re-run the likely culprits clean, then retry those
 * runs once (lost.js). */
async function retryLostRuns(ctx, plan, faults, expectMs) {
  const { files } = ctx;
  const retry = retryPlan(plan, faults.rows);
  if (!retry) return;
  console.log(`   ${retry.lost} fault runs broke in setup before their fault touched anything. ${retry.clean.length ? `Re-running ${retry.clean.length === 1 ? 'the test' : `${retry.clean.length} tests`} that failed just before them with no fault, then retrying` : 'Retrying'} those runs.`);
  const again = await runFaults(ctx, { phase: 'retry', plan: retry.plan, planFile: files.retryPlan, resultsFile: files.retry, expectMs }) || { rows: [] };
  const merged = mergeRetry(faults.rows, again.rows, retry.clean);
  faults.rows = merged.rows;
  const name = k => { const m = plan.info[k]; return m ? `${m.file}:${m.line} ${printable(m.title)}` : k; };
  faults.lost = merged.info && { ...merged.info, suspects: retry.clean.map(name) };
  writeJson(files.faults, faults);
}

/** Each strong or write-gated grade rests on one run. Repeats that run once and grades again; where the two disagree the
 * weaker result counts (confirm.js). */
async function confirmGrades(ctx, plan, faults, graded, expectMs) {
  const { files } = ctx;
  const recheck = confirmPlan(plan, faults.rows, graded);
  if (!recheck) return graded;
  console.log(`   Repeating the ${recheck.count} ${recheck.count === 1 ? 'run a strong or write-gated grade rests' : 'runs that strong and write-gated grades rest'} on`);
  const again = await runFaults(ctx, { phase: 'confirm', plan: recheck.plan, planFile: files.confirmPlan, resultsFile: files.confirm, expectMs }) || { rows: [] };
  const merged = mergeConfirm(faults.rows, again.rows);
  faults.rows = merged.rows;
  faults.confirm = { repeated: recheck.count, same: merged.same, differed: merged.differed };
  writeJson(files.faults, faults);
  if (merged.differed) console.log(`   ${merged.differed} of them came out differently the second time; the weaker result is counted (see the notes).`);
  return grade(plan, faults);
}

/** Runs the planned faults, with their retries and repeats, and grades every test. */
async function gradeWithFaults(ctx, plan, expectMs) {
  if (!Object.keys(plan.tests).length) { writeJson(ctx.files.plan, plan); return { graded: grade(plan, { rows: [] }), rootDir: null }; }
  console.log('3/3 Fault runs (failures here are expected: a failure means the test noticed)');
  const faults = await runFaults(ctx, { phase: 'faults', plan, planFile: ctx.files.plan, resultsFile: ctx.files.faults, expectMs });
  if (!faults || !faults.rows.some(r => r.fault)) {
    const setup = faults && faults.rows.find(r => (faults.setupProjects || []).includes(r.project) && r.status !== 'passed' && r.status !== 'skipped');
    if (setup) fail(`The setup test "${printable(setup.title)}" (${setup.file}:${setup.line}) failed before the fault runs, so Playwright skipped them all. Nothing was graded.\n  ${setup.error}`);
    fail('The fault runs produced no results: Playwright stopped before any of them finished (see its output above). Nothing was graded.');
  }
  await retryLostRuns(ctx, plan, faults, expectMs);
  // Not a pass: with every setup broken (the database went down), CI would go green on a run that checked nothing.
  const tried = faults.rows.filter(r => r.fault && r.fault.op !== 'alone');
  if (tried.length && tried.every(isLost)) {
    fail(`Every fault run broke in setup before its fault touched anything, and again when retried. Nothing was graded.\n  ${faults.lost.error}`);
  }
  let graded = grade(plan, faults);
  if (ctx.opts.confirm) graded = await confirmGrades(ctx, plan, faults, graded, expectMs);
  return { graded, rootDir: faults.rootDir };
}

/** Adds fix suggestions, then drops the fields that only the steps after grading read. */
function addSuggestions(graded, plan, rootDir) {
  // Reads the baseline only; grades stay as they are.
  try { suggest(graded, plan, rootDir); } catch (e) { console.log(`   Could not build fix suggestions: ${e.message}`); }
  for (const r of graded.results) for (const k of ['decidedBy', 'ownWriteSurvived', 'stoppedAt', 'emptyListSurvived', 'halveSurvived']) delete r[k];
}

/** Writes report.json and report.html. `root` is the folder the paths in suggestions are relative to. `id` is random: the
 * dashboard knows by it a report it already has, when `mustfail upload` runs again after a timeout. */
function writeReport({ files, project, started, scope }, graded, root) {
  const meta = { id: randomUUID(), when: stamp(), mustfail: VERSION, playwright: project.playwrightVersion, seconds: Math.round((Date.now() - started) / 1000), root, ...scope };
  writeJson(files.report, { version: REPORT_VERSION, meta, ...graded });
  writeHtml(files.html, graded, meta);
  return meta;
}

/** The GitHub Actions summary page, for orgs whose plan includes it. No plan, or a problem writing it, is a line in the
 * log and never the run's exit code. */
async function summarize(opts, report, about) {
  if (!opts.summary || !process.env.GITHUB_STEP_SUMMARY) return;
  const plan = await paidFeatures(opts);
  const problem = plan.ok ? writeSummary(report, { failOn: opts.failOn || [], file: opts.grades, ...about })
    : `Grades not added to the GitHub summary page (--no-summary hides this note). ${plan.message}`;
  if (problem) console.log(problem);
}

/** Prints the verdict of --fail-on. Returns the exit code, and what decided it for the summary page: `check`, the
 * comparison with the saved grades, or `hit`, the tests at a listed grade. */
function gate(opts, graded, meta, known, unusable, paint) {
  let code = 0, check = null, hit = [];
  if (known) {
    check = saved.check(known, { meta, results: graded.results }, opts.failOn);
    for (const line of saved.checkLines(check, opts.grades, paint)) console.log(line);
    if (check.weaker.length || check.failing.length) code = 1;
  } else if (opts.failOn?.length) {
    hit = graded.results.filter(r => opts.failOn.includes(r.grade));
    if (hit.length) { console.log(paint.red(`--fail-on: ${hit.length} tests graded ${[...new Set(hit.map(r => r.grade))].join(', ')}.`)); code = 1; }
  }
  // Not a pass: with the app down no test can get a listed grade, and CI would go green on a run that checked nothing.
  if (unusable && opts.failOn?.length && !code) {
    console.log(paint.red('--fail-on: too few tests could be judged to say this run passed.'));
    code = 2;
  }
  return { code, check, hit };
}

/** Returns the exit code. */
async function runCommand(opts) {
  // Read before the run: a missing or broken file should not cost a whole run to find out.
  const known = gradesToBeat(opts);
  const project = checkProject(findConfig(opts.config));
  opts.corrections = readCorrections(project.configPath);
  const out = prepareFolder(opts, project.configPath);
  const files = filesIn(out);

  removeStaleWrappers(path.dirname(project.configPath)); // left next to the config by mustfail before alpha.36
  removeStaleWrappers(out);
  const wrapper = writeWrapper(project, out);
  const removeWrapper = () => { try { fs.rmSync(wrapper, { force: true }); } catch {} };
  stopOnSignals(removeWrapper);
  // What kind of run this is, for the report: `save` and `upload` read it to know which tests it did not cover.
  const scope = { ...(saved.narrows(opts.extra) ? { filtered: true } : {}), ...(opts.experimental.length ? { experimental: opts.experimental } : {}) };
  const ctx = { opts, project, out, files, wrapper, scope, started: Date.now() };
  try {
    console.log(`mustfail: Playwright ${project.playwrightVersion}, config ${here(project.configPath) || project.configPath}`);
    if (opts.corrections) console.log(`Corrections from ${corrections.FILE}: ${opts.corrections.calls} ${opts.corrections.calls === 1 ? 'call' : 'calls'}, ${opts.corrections.fields} ${opts.corrections.fields === 1 ? 'field' : 'fields'}`);
    if (opts.changed && !await narrowToChanged(ctx)) return 0;
    checkSelection(ctx);
    if (!opts.yes && process.stdin.isTTY && !askYesNo('Continue? [y/N] ')) { console.log('Stopped.'); return 0; }
    let previous = null;
    try { previous = readJson(files.report); } catch {}
    removeAll(files);

    const baseline = await recordBaseline(ctx);
    const plan = await planFaults(ctx, baseline);
    const expectMs = opts.expectTimeout || Math.max(1500, Math.ceil(plan.slowestExpectMs * 3));
    const faultRuns = Object.values(plan.tests).reduce((n, t) => n + t.faults.length, 0);
    console.log(`2/3 Planned ${faultRuns} fault runs for ${Object.keys(plan.tests).length} tests (${Object.keys(plan.excluded).length} not measurable); assertion timeout ${expectMs} ms`);

    const { graded, rootDir } = await gradeWithFaults(ctx, plan, expectMs);
    const root = rootDir || process.cwd();
    addSuggestions(graded, plan, root);
    const since = compare(previous, graded);
    if (since) graded.since = since;
    const meta = writeReport(ctx, graded, here(root) || '.');

    const paint = painter(wantsColour() && (await paidFeatures(opts)).ok);
    printConsole(graded, paint);
    for (const line of compareLines(since, paint)) console.log(line);
    if (since) console.log('');
    const unusable = saved.mostlyBroken(graded.results);
    if (unusable) {
      const broken = graded.results.filter(saved.failedClean).length;
      console.log(`Note: ${broken} of ${graded.results.length} tests fail with no fault at all. Check the app is up and the suite passes on its own (npx playwright test) before reading these grades.`);
    }
    console.log(`Report: ${here(files.html)}  (${meta.seconds} s total)`);
    const { code, check, hit } = gate(opts, graded, meta, known, unusable, paint);
    await summarize(opts, { meta, ...graded }, { check, hit, unusable });
    return code;
  } finally {
    removeWrapper();
  }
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
module.exports = { runCommand };
