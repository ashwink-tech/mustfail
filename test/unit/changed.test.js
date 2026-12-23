'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { branchPoint, changedSince, filesByProject, plainGitPaths, _internal: { candidates } } = require('../../lib/changed');

function repo(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-changed-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const commit = (file, text = file) => { fs.writeFileSync(path.join(cwd, file), text); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  return { cwd, git, commit };
}

test('branchPoint: where the branch left main, not where main is now', t => {
  const r = repo(t);
  const left = r.commit('a');
  r.git('checkout', '-qb', 'feature'); r.commit('b');
  r.git('checkout', '-q', 'main'); r.commit('c');
  r.git('checkout', '-q', 'feature');
  assert.deepEqual(branchPoint(null, { cwd: r.cwd, env: {} }), { ref: 'main', commit: left, atHead: false });
  assert.equal(branchPoint('main', { cwd: r.cwd, env: {} }).commit, left);
});

test('branchPoint: the base a CI provider names comes first, and is never swapped for another', t => {
  const r = repo(t);
  r.commit('a');
  assert.deepEqual(candidates(null, { GITHUB_BASE_REF: 'release' }, r.cwd), ['origin/release', 'release']);
  assert.deepEqual(candidates(null, { CI_MERGE_REQUEST_DIFF_BASE_SHA: 'abc', CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'x' }, r.cwd), ['abc']);
  assert.throws(() => branchPoint(null, { cwd: r.cwd, env: { GITHUB_BASE_REF: 'release' } }), /tried origin\/release, release/);
});

test('branchPoint: a shallow clone is told how to get the history', t => {
  const r = repo(t);
  r.commit('a'); r.commit('b');
  const clone = path.join(r.cwd, 'clone');
  r.git('clone', '-q', '--depth', '1', require('url').pathToFileURL(r.cwd).href, clone);
  assert.throws(() => branchPoint('release', { cwd: clone, env: {} }), /shallow[\s\S]*fetch-depth: 0/);
});

test('branchPoint: outside a git repository', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-nogit-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  assert.throws(() => branchPoint(null, { cwd, env: {} }), /needs a git repository/);
});

test('changedSince: committed and uncommitted changes to one file', t => {
  const r = repo(t);
  const first = r.commit('a.config.ts');
  r.commit('b');
  const file = path.join(r.cwd, 'a.config.ts');
  assert.equal(changedSince(first, file), false);
  fs.writeFileSync(file, 'changed');
  assert.equal(changedSince(first, file), true);
});

test('branchPoint: says when the checkout has no commits past its base', t => {
  const r = repo(t);
  const first = r.commit('a'); r.commit('b');
  assert.equal(branchPoint('HEAD', { cwd: r.cwd, env: {} }).atHead, true);
  assert.equal(branchPoint(first, { cwd: r.cwd, env: {} }).atHead, false);
});

test('plainGitPaths: git names files outside ASCII as they are, and config already in the environment stays', t => {
  const r = repo(t);
  const first = r.commit('a'); r.commit('caf\u00e9.spec.ts');
  const names = env => require('child_process').spawnSync('git', ['diff', '--name-only', first], { cwd: r.cwd, encoding: 'utf8', env }).stdout.trim();
  const env = plainGitPaths({ ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.quotePath', GIT_CONFIG_VALUE_0: 'true' });
  assert.equal(names(env).normalize('NFC'), 'caf\u00e9.spec.ts');
  assert.equal(env.GIT_CONFIG_COUNT, '2');
});

test('filesByProject: each file once per project, nested suites included', () => {
  const spec = (file, projectName) => ({ file, tests: [{ projectName }] });
  const suites = [{ specs: [spec('a.spec.ts', 'app'), spec('a.spec.ts', 'app')], suites: [{ specs: [spec('a.spec.ts', 'setup')] }] }, { specs: [spec('b.spec.ts', '')] }];
  assert.deepEqual(filesByProject({ suites }), { app: ['a.spec.ts'], setup: ['a.spec.ts'], '': ['b.spec.ts'] });
});
