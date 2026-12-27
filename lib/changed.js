'use strict';
// PR mode (`mustfail run --changed`): which spec files a branch changed, or changed something they import.
// Git says where the branch left its base; Playwright's own --only-changed says which specs that touches, so a
// changed page object or fixture brings in the specs that use it. Whole files are graded, not single tests: a
// hook or constant in a file can affect any test in it, and tests in a serial group cannot run alone.
const path = require('path');
const { spawnSync } = require('child_process');

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || (r.error && r.error.message) || '').trim() };
}

// The pull request's target as the CI provider names it: a commit, or a branch.
function ciBase(env) {
  if (env.CI_MERGE_REQUEST_DIFF_BASE_SHA) return { commit: env.CI_MERGE_REQUEST_DIFF_BASE_SHA };
  const branch = env.GITHUB_BASE_REF || env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME || env.BITBUCKET_PR_DESTINATION_BRANCH || env.CHANGE_TARGET;
  return branch ? { branch } : null;
}

// Refs to try, best first. A base the user or the CI provider named is never swapped for another one.
function candidates(ref, env, cwd) {
  if (ref) return [ref, `origin/${ref}`];
  const ci = ciBase(env);
  if (ci) return ci.commit ? [ci.commit] : [`origin/${ci.branch}`, ci.branch];
  const head = git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], cwd);
  return [...(head.ok && head.out ? [head.out] : []), 'origin/main', 'origin/master', 'main', 'master'];
}

/** Where this branch left its base: { ref, commit, atHead } (atHead: it has no commits of its own). Throws an Error that says what to do when git cannot tell. */
function branchPoint(ref, { cwd, env = process.env }) {
  const inside = git(['rev-parse', '--show-toplevel'], cwd);
  if (!inside.ok) throw new Error(`--changed needs a git repository: ${inside.err || 'git could not read this folder'}`);
  const shallow = git(['rev-parse', '--is-shallow-repository'], cwd).out === 'true';
  const deepen = shallow ? '\nThis git clone is shallow. In GitHub Actions, set fetch-depth: 0 on actions/checkout; elsewhere, run: git fetch --unshallow' : '';
  const tried = candidates(ref, env, cwd);
  const found = tried.find(r => git(['rev-parse', '--verify', '--quiet', `${r}^{commit}`], cwd).ok);
  if (!found) {
    throw new Error(`--changed could not find the branch to compare with (tried ${tried.join(', ')}).` +
      (deepen || '\nFetch it, or name one: npx mustfail run --changed <branch or commit>'));
  }
  const base = git(['merge-base', found, 'HEAD'], cwd);
  if (!base.ok || !base.out) throw new Error(`--changed could not find where this branch left ${found}: they share no commit here.${deepen}`);
  const commit = base.out.split('\n')[0];
  return { ref: found, commit, atHead: git(['rev-parse', 'HEAD'], cwd).out === commit };
}

// The environment for a program that reads file names from git. By default git prints a name outside ASCII as an escaped
// string ("caf\\303\\251.spec.ts"), which Playwright may take for the name: the changed spec would be missed.
function plainGitPaths(env) {
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: 'core.quotePath', [`GIT_CONFIG_VALUE_${n}`]: 'false' };
}

// Whether a file differs from how it was at a commit (a new file git does not track yet does not count).
function changedSince(commit, file) {
  return spawnSync('git', ['diff', '--quiet', commit, '--', path.basename(file)], { cwd: path.dirname(file) }).status === 1;
}

/** The files edited since a commit, uncommitted edits too: { file, was }[], the path now and the path in that commit. */
function changedFiles(commit, cwd) {
  const top = git(['rev-parse', '--show-toplevel'], cwd).out;
  const { out } = git(['diff', '--name-status', '-z', '-M', '--diff-filter=MR', commit], top);
  const parts = out.split('\0'), files = [];
  for (let i = 0; i + 1 < parts.length;) {
    const renamed = parts[i++][0] === 'R', was = parts[i++];
    files.push({ file: path.join(top, renamed ? parts[i++] : was), was });
  }
  return files;
}

/** A file's text in a commit, or null. `was` as changedFiles gives it. */
function fileAt(commit, was, cwd) {
  const r = git(['show', `${commit}:${was}`], cwd);
  return r.ok ? r.out : null;
}

// The spec files in a Playwright JSON report, per project, as paths relative to its rootDir.
function filesByProject(report) {
  const out = {};
  const walk = s => {
    for (const spec of s.specs || []) for (const t of spec.tests || []) {
      const files = (out[t.projectName || ''] ||= []);
      if (!files.includes(spec.file)) files.push(spec.file);
    }
    for (const c of s.suites || []) walk(c);
  };
  for (const s of report.suites || []) walk(s);
  return out;
}

module.exports = { branchPoint, changedFiles, changedSince, fileAt, filesByProject, plainGitPaths, _internal: { candidates, ciBase } };
