'use strict';
// `mustfail prove`: runs the spec files a branch changed against the app without the change, then with it, and says which
// tests can tell the two apart. The user starts the copy without the change; --before is its address.
const fs = require('fs');
const path = require('path');
const { branchPoint } = require('../changed');
const { editedSince } = require('../edited');
const { proof, requiredCode, originOf } = require('../prove');
const { isLocalUrl } = require('../target');
const { printable } = require('../shared');
const { fail } = require('./stop');
const { findConfig, checkProject } = require('./project');
const { writeWrapper, removeStaleWrappers } = require('./wrapper');
const { runPlaywright, select, changedSpecs, stopOnSignals } = require('./playwright');
const { prepareFolder, readJson } = require('./output');

// Each test runs twice on each copy: one that passes only some of the time would look like proof.
const RUNS = 2;
const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Stops unless there are two copies to compare, both on this machine or allowed not to be. */
async function checkCopies(opts, urls) {
  if (!urls.length) fail('Your Playwright config sets no baseURL, so mustfail cannot point the tests at another copy of the app. Set use.baseURL, and give your tests paths such as page.goto("/cart").');
  const origins = [...new Set(urls.map(originOf))];
  if (origins.length > 1) fail(`These tests use more than one baseURL (${urls.join(', ')}), and --before names one copy. Pick a project with: npx mustfail prove --before <url> -- --project=<name>`);
  if (originOf(opts.before) === origins[0]) fail(`--before is the address your tests already use (${origins[0]}). Start the app without the change on another port and give that address.`);
  const remote = [...urls, opts.before].filter(u => !isLocalUrl(u));
  if (remote.length && !opts.allowRemote) {
    fail(`The target is not local (${remote.join(', ')}).\nThis runs each test ${RUNS} times on each copy of the app, creates, updates and deletes included. If you accept that, rerun with --allow-remote.`);
  }
  let status = null, why = '';
  try { status = (await fetch(opts.before, { redirect: 'manual', signal: AbortSignal.timeout(30000) })).status; }
  catch (e) { why = e.cause?.code || e.name; }
  // Any other problem (a certificate only the browser is told to accept) is left to the tests.
  if (/^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|TimeoutError|UND_ERR_\w*(TIMEOUT|SOCKET))$/.test(why)) fail(`Nothing answers at ${opts.before} (${why}). Start the app without the change there first.`);
  if (status >= 500) fail(`${opts.before} answers with an error (${status}), and a broken copy fails every test. Check the app without the change works there.`);
}

/** One phase: the tests against one copy. */
async function runCopy({ opts, project, wrapper }, { phase, resultsFile, before }) {
  await runPlaywright({ project, wrapper, extra: opts.extra, phase,
    env: { MUSTFAIL_MODE: 'prove', MUSTFAIL_REPEAT: String(RUNS), MUSTFAIL_RESULTS: resultsFile, ...(before ? { MUSTFAIL_BEFORE: before } : {}) } });
  const run = readJson(resultsFile);
  if (!run || !run.rows.length) fail(`The run on the app ${phase} produced no results (see Playwright's output above).`);
  const setup = run.rows.find(r => run.setupProjects.includes(r.project) && !['passed', 'skipped'].includes(r.status));
  if (setup) fail(`The setup test "${printable(setup.title)}" (${setup.file}:${setup.line}) failed on the app ${phase}, so Playwright skipped the tests after it.\n  ${setup.error}`);
  return run;
}

/** Says for a test whether the branch wrote or edited it. */
function editedBy(commit, run) {
  const starts = {};
  for (const r of run.rows) (starts[r.file] ||= new Set()).add(r.line);
  const edited = Object.fromEntries(Object.entries(starts).map(([file, lines]) => {
    const real = fs.realpathSync.native(path.resolve(run.rootDir, file));
    try { return [file, editedSince(commit, real, [...lines])]; } catch (e) { return fail(e.message); }
  }));
  return ({ file, line }) => !!edited[file]?.has(line);
}

function print(results, notes) {
  const own = results.filter(r => r.edited);
  const pick = (list, verdict) => list.filter(r => r.verdict === verdict);
  const section = (title, list) => {
    if (!list.length) return;
    console.log(`\n${title}`);
    for (const r of list) console.log(`  ${r.file}:${r.line}  ${printable(r.title)}${r.edited ? '' : '  (not edited itself)'}\n      ${printable(r.reason)}`);
  };
  // A test the branch did not edit is proof too when it fails without the change: a helper it uses may have the new check.
  const fails = pick(results, 'fails'), passes = pick(own, 'passes'), unclear = pick(own, 'unclear');
  console.log(`\nmustfail prove: ${fails.length} fail${fails.length === 1 ? 's' : ''} without the change · ${passes.length} pass${passes.length === 1 ? 'es' : ''} without it too · ${unclear.length} not judged`);
  section('FAILS WITHOUT THE CHANGE: passes with it, so it can tell the two apart', fails);
  section('PASSES WITHOUT THE CHANGE TOO: new or edited, and does not prove the fix', passes);
  section('NOT JUDGED', unclear);
  const others = results.filter(r => !r.edited), rest = pick(others, 'passes').length, vague = pick(others, 'unclear').length;
  console.log('');
  if (!own.length) console.log('The branch wrote or edited no test itself in these files.');
  if (rest) console.log(`${n(rest, 'other test')} in these files pass${rest === 1 ? 'es' : ''} both times, and the branch did not edit ${rest === 1 ? 'it' : 'them'}.`);
  if (vague) console.log(`${n(vague, 'other test')} the branch did not edit could not be judged.`);
  if (fails.length) console.log('A test of something brand new always fails without it. That says little about what it checks: `npx mustfail run --changed` grades that.');
  for (const note of notes) console.log(`Note: ${note}`);
}

/** Returns the exit code. */
async function runProve(opts) {
  if (!opts.before) fail('mustfail prove needs --before <url>: the address of a copy of the app without your change.\nFor example, start the main branch on another port, then: npx mustfail prove --before http://localhost:4000');
  const project = checkProject(findConfig(opts.config));
  const out = prepareFolder(opts, project.configPath);
  const files = { before: path.join(out, 'before.json'), after: path.join(out, 'after.json'), proof: path.join(out, 'proof.json') };
  for (const f of Object.values(files)) fs.rmSync(f, { force: true });
  removeStaleWrappers(out);

  let base;
  try { base = branchPoint(opts.baseRef, { cwd: path.dirname(project.configPath) }); } catch (e) { fail(e.message); }
  const against = `${base.ref} (${base.commit.slice(0, 7)})`;
  const { only } = changedSpecs({ project, out, base, extra: opts.extra });
  if (!only) {
    console.log(`No spec file changed since ${against}, nor anything one imports, so no test can prove the change.`);
    if (base.atHead) console.log('This checkout is at that commit, so there was no branch to compare. After a merge, name the commit before it: --changed HEAD~1');
    fs.writeFileSync(files.proof, JSON.stringify({ version: 1, before: opts.before, base: base.ref, baseCommit: base.commit, results: [], notes: [] }, null, 1));
    return opts.requireProof ? 1 : 0;
  }
  const wrapper = writeWrapper(project, out, only);
  const removeWrapper = () => { try { fs.rmSync(wrapper, { force: true }); } catch {} };
  stopOnSignals(removeWrapper);
  const ctx = { opts, project, out, wrapper };
  try {
    console.log(`Changed since ${against}: ${n(new Set(Object.values(only).flat()).size, 'spec file')}`);
    const { urls } = select(ctx);
    await checkCopies(opts, urls);
    // The copy without the change goes first: whatever a sign-in saves to disk is then left as a normal run leaves it.
    console.log(`1/2 Without the change: ${opts.before} (failures here are what proves a fix)`);
    const before = await runCopy(ctx, { phase: 'without the change', resultsFile: files.before, before: opts.before });
    console.log(`2/2 With the change: ${urls[0]}`);
    const after = await runCopy(ctx, { phase: 'with the change', resultsFile: files.after });
    const { results, notes } = proof(before, after, { urls: { before: opts.before, after: urls[0] }, edited: editedBy(base.commit, after) });
    fs.writeFileSync(files.proof, JSON.stringify({ version: 1, before: opts.before, after: urls[0], base: base.ref, baseCommit: base.commit, results, notes }, null, 1));
    print(results, notes);
    const code = opts.requireProof ? requiredCode(results) : 0;
    if (code) console.log(code === 1 ? '--require-proof: no test fails without the change and passes with it.' : '--require-proof: no new or edited test could be judged.');
    return code;
  } finally { removeWrapper(); }
}

module.exports = { runProve };
