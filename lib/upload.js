'use strict';
// `mustfail upload`: send the last run's grades to a mustfail cloud server. Off unless called.
// Sends only what a dashboard needs: a random id of the run, test names, files, grades, reasons, notes, the kinds of fix
// suggestions, the git branch and commit, and who last changed each test (a name, never an address; off with
// --no-authors). Never response samples (baseline.json and plan.json stay
// on this machine), and no suggestion code, which can hold values from API responses, unless asked for with --send-fixes.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { authorsOf } = require('./authors');
const { fixesOf, showFixes } = require('./send-fixes');
const { isLocalUrl } = require('./target');
const VERSION = require('../package.json').version;

function git(args, cwd) {
  try {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000 });
    return r.status === 0 ? r.stdout.trim() || null : null;
  } catch { return null; }
}

// The pull request's own head commit, on GitHub Actions. There GITHUB_SHA is a merge commit GitHub makes for
// the run, which no pull request shows, so the dashboard needs the head to mark the right commit.
function pullRequestHead(env) {
  if (!env.GITHUB_EVENT_PATH || !/^pull_request(_target)?$/.test(env.GITHUB_EVENT_NAME || '')) return null;
  try {
    const sha = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).pull_request?.head?.sha;
    return /^[0-9a-f]{40}$/.test(sha || '') ? sha : null;
  } catch { return null; }
}

// Whether this is a build of a pull request, on the CI systems gitInfo knows.
const isPullRequest = env => /^pull_request(_target)?$/.test(env.GITHUB_EVENT_NAME || '')
  || !!(env.GITHUB_HEAD_REF || env.CI_MERGE_REQUEST_IID || env.BITBUCKET_PR_ID || env.CIRCLE_PULL_REQUEST || env.CHANGE_ID);

// Branch and commit from the CI provider's variables first (a detached checkout has no branch name), then git.
function gitInfo(env, cwd) {
  const ci = env.GITHUB_ACTIONS ? 'github' : env.GITLAB_CI ? 'gitlab' : env.BITBUCKET_BUILD_NUMBER ? 'bitbucket'
    : env.CIRCLECI ? 'circleci' : env.JENKINS_URL ? 'jenkins' : env.CI ? 'ci' : null;
  const branch = env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || env.CI_COMMIT_REF_NAME || env.BITBUCKET_BRANCH
    || env.CIRCLE_BRANCH || env.BRANCH_NAME || git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  const commit = env.GITHUB_SHA || env.CI_COMMIT_SHA || env.BITBUCKET_COMMIT || env.CIRCLE_SHA1 || env.GIT_COMMIT
    || git(['rev-parse', 'HEAD'], cwd);
  const head = pullRequestHead(env);
  return { branch: branch && branch !== 'HEAD' ? branch : null, commit: commit || null, ci, ...(head ? { head } : {}) };
}

// The project a run belongs to: --project, MUSTFAIL_PROJECT, the git remote's repo name, then the folder.
function projectName(opt, env, cwd) {
  if (opt) return opt;
  if (env.MUSTFAIL_PROJECT) return env.MUSTFAIL_PROJECT;
  const remote = git(['config', '--get', 'remote.origin.url'], cwd);
  const m = remote && /([^/:]+?)(\.git)?$/.exec(remote);
  return (m && m[1]) || path.basename(cwd);
}

// The report as it is uploaded. `authors` maps a result key to { author, ai }, `fixes` to the edits that
// would fix the test (--send-fixes).
function trim(report, authors = new Map(), fixes = new Map()) {
  return {
    // The run's id: the server stores a report once, however often it is sent. Reports written before alpha.55 have none.
    meta: { ...(report.meta?.id ? { id: report.meta.id } : {}), when: report.meta?.when, playwright: report.meta?.playwright, seconds: report.meta?.seconds, mustfail: VERSION,
      // Only some tests ran (--changed): the dashboard must not read the others as deleted.
      ...(report.meta?.scope === 'changed' ? { scope: 'changed' } : {}) },
    results: (report.results || []).map(r => {
      const who = authors.get(r.key);
      return {
        key: r.key, title: r.title, file: r.file, line: r.line, project: r.project || null,
        grade: r.grade, reason: r.reason || '', notes: r.notes || [],
        suggestions: (r.suggestions || []).map(s => s.kind),
        ...(who ? { author: who.author, ...(who.ai ? { ai: who.ai } : {}) } : {}),
        ...(fixes.has(r.key) ? { fix: fixes.get(r.key) } : {}),
      };
    }),
  };
}

// The server's notice for the account, such as a free trial about to end, as the line to print. On GitHub
// Actions it is a warning annotation, so it shows on the run's summary page and not only in the log.
function noticeLine(out, env = process.env) {
  const text = out && typeof out.notice === 'string' ? out.notice.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  if (!text) return null;
  return env.GITHUB_ACTIONS ? `::warning title=mustfail cloud::${text}` : `Note: ${text}`;
}

// What the upload says about authors, for the log: how many tests have one, and why the rest do not.
function authorsLine(found, total, missing) {
  if (missing === 'shallow') {
    return `Authors: ${found} of ${total} tests. The git clone is shallow, so the rest were left out: in GitHub Actions, set fetch-depth: 0 on actions/checkout.`;
  }
  return found ? `Authors: ${found} of ${total} tests (git blame).` : null;
}

// What the upload says about fixes, for the log, when it was asked to send them.
function fixesLine(found, weak, dryRun) {
  if (!weak) return 'Fixes: no decorative or weak test has one that can be applied by itself.';
  return `Fixes: ${dryRun ? 'would send' : 'sent'} the code for ${found} of ${weak} decorative or weak tests.${found < weak ? ' The rest cannot be applied by themselves, are too large, or are in files that changed since the run or the last commit.' : ''}`;
}

// What came of the upload, for the log.
function resultLine({ sent, url, duplicate }) {
  const to = `${sent.project}${sent.git.branch ? ` (${sent.git.branch})` : ''}`;
  return `${duplicate ? `${to} already has this run, so it was not stored again.` : `Uploaded ${sent.report.results.length} tests to ${to}.`}${url ? ` ${url}` : ''}`;
}

/**
 * Sends the report, and gives back the server's answer with what to print about it. The code of fixes is shown with `log`
 * before it is sent. With `dryRun` that is all that happens.
 */
async function upload({ report, server, key, project, authors = true, sendFixes = false, dryRun = false, log = () => {}, env = process.env, cwd = process.cwd(), fetchImpl = globalThis.fetch, timeoutMs = 60000 }) {
  if (!server && !dryRun) throw new Error('No server: pass --server <url> or set MUSTFAIL_SERVER.');
  if (!key && !dryRun) throw new Error('No upload key: pass --key <key> or set MUSTFAIL_UPLOAD_KEY.');
  if (server && (!/^https?:\/\//i.test(server) || !URL.canParse(server))) throw new Error(`Not a server address: ${server}. It starts with https://`);
  const results = report.results || [];
  const off = /^(1|true|yes)$/i.test(env.MUSTFAIL_NO_AUTHORS || '');
  const who = authors && !off ? authorsOf(results, { cwd, root: report.meta?.root || '.' }) : { found: new Map(), missing: null };
  const asked = sendFixes || /^(1|true|yes)$/i.test(env.MUSTFAIL_SEND_FIXES || '');
  // mustfail cloud keeps only the default branch's fixes, so a pull request's code would leave the machine for nothing.
  const kept = asked && isPullRequest(env);
  if (asked && !kept && server && /^http:/i.test(server) && !isLocalUrl(server)) {
    throw new Error(`--send-fixes (or MUSTFAIL_SEND_FIXES) sends code, so the server's address must start with https://, not ${server}. Nothing was sent.`);
  }
  const fixes = asked && !kept ? fixesOf(results, { cwd, root: report.meta?.root || '.' }) : null;
  const body = { project: projectName(project, env, cwd), git: gitInfo(env, cwd), report: trim(report, who.found, fixes ? fixes.found : undefined) };
  if (fixes) for (const line of showFixes(fixes.found, dryRun || !(body.git.ci || env.TF_BUILD || env.TEAMCITY_VERSION))) log(line);
  const said = { sent: body, authors: authorsLine(who.found.size, results.length, who.missing),
    fixes: kept ? 'Fixes: not sent, because this is a pull request build. mustfail cloud keeps only those of your default branch.' : fixes && fixesLine(fixes.found.size, fixes.weak, dryRun) };
  if (dryRun) return said;
  const url = server.replace(/\/+$/, '') + '/api/v1/runs';
  let res;
  try {
    res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body),
      // Followed, a redirect could take the code to another address, one without https:// included.
      ...(fixes ? { redirect: 'error' } : {}),
      // A server that accepts the connection and never answers would hold a CI job until its own time limit.
      signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const why = e.name === 'TimeoutError' ? `no answer in ${Math.round(timeoutMs / 1000)} s` : (e.cause && (e.cause.code || e.cause.message)) || e.message;
    throw new Error(`Could not upload to ${server}: ${why}.`);
  }
  let out = null; try { out = await res.json(); } catch {}
  if (!res.ok) throw new Error(`Upload refused (${res.status}): ${(out && out.error) || res.statusText}`);
  return { ...out, ...said };
}

module.exports = { upload, resultLine, noticeLine, pullRequestHead, _internal: { trim, gitInfo, projectName, pullRequestHead, authorsLine } };
