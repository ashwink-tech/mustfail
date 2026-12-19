'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { authorsOf, _internal: { aiTool } } = require('../../lib/authors');
const { upload, _internal: { authorsLine } } = require('../../lib/upload');

const run = (cwd, args, env = {}) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: cwd, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const as = (name, email) => ({ GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email });
let tick = 1_700_000_000;
function commit(dir, message, who) {
  tick += 60;
  const at = `${tick} +0000`;
  run(dir, ['add', '-A']);
  run(dir, ['commit', '-q', '-m', message], { ...who, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at });
}

// A repo with two tests in one spec: Asha writes both, then a commit co-authored by Claude changes the second.
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-authors-'));
  run(dir, ['init', '-q', '-b', 'main']);
  fs.mkdirSync(path.join(dir, 'tests'));
  const spec = path.join(dir, 'tests', 'cart.spec.ts');
  const lines = ["import { test, expect } from '@playwright/test';", '', "test('adds', async ({ page }) => {", '  await page.goto("/");', '});', '',
    "test('removes', async ({ page }) => {", '  await page.goto("/");', '});', ''];
  fs.writeFileSync(spec, lines.join('\n'));
  commit(dir, 'Add cart tests', as('Asha Rao', 'asha@example.com'));
  lines[7] = '  await page.goto("/cart");';
  fs.writeFileSync(spec, lines.join('\n'));
  commit(dir, 'Go to the cart\n\nCo-authored-by: Claude <noreply@anthropic.com>', as('Ben Ito', 'ben@example.com'));
  return dir;
}
const RESULTS = [
  { key: 'adds', file: 'cart.spec.ts', line: 3 },
  { key: 'removes', file: 'cart.spec.ts', line: 7 },
  { key: 'elsewhere', file: 'missing.spec.ts', line: 1 },
];

test('authorsOf: the newest commit on a test\'s lines, with the AI tool from its Co-authored-by trailer', () => {
  const dir = repo();
  const { found, missing } = authorsOf(RESULTS, { cwd: dir, root: 'tests' });
  assert.deepEqual(found.get('adds'), { author: 'Asha Rao', ai: null });
  assert.deepEqual(found.get('removes'), { author: 'Ben Ito', ai: 'Claude' });
  assert.equal(found.has('elsewhere'), false, 'a file that is not there is skipped');
  assert.equal(missing, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('authorsOf: a shallow clone leaves out lines it has no history for, and says so', () => {
  const dir = repo();
  const shallow = fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-shallow-'));
  run(shallow, ['clone', '-q', '--depth', '1', require('url').pathToFileURL(dir).href, 'c']);
  const { found, missing } = authorsOf(RESULTS, { cwd: path.join(shallow, 'c'), root: 'tests' });
  assert.equal(found.size, 0, 'every line blames to the one commit the clone has');
  assert.equal(missing, 'shallow');
  assert.match(authorsLine(found.size, 3, missing), /fetch-depth: 0/);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(shallow, { recursive: true, force: true });
});

test('authorsOf: outside git, nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-nogit-'));
  assert.deepEqual(authorsOf(RESULTS, { cwd: dir }).missing, 'no-git');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('aiTool: tools by their commit names and addresses, not people who share a name', () => {
  assert.equal(aiTool('Claude <noreply@anthropic.com>'), 'Claude');
  assert.equal(aiTool('Copilot <175728472+Copilot@users.noreply.github.com>'), 'Copilot');
  assert.equal(aiTool('Cursor Agent <cursoragent@cursor.com>'), 'Cursor');
  assert.equal(aiTool('devin-ai-integration[bot]', '158243242+devin-ai-integration[bot]@users.noreply.github.com'), 'Devin');
  assert.equal(aiTool('aider (anthropic/claude-sonnet) <noreply@aider.chat>'), 'Aider');
  assert.equal(aiTool('Claude Dupont <claude@example.com>'), null, 'a person called Claude');
  assert.equal(aiTool('Devin Shah <devin@example.com>'), null, 'a person called Devin');
  assert.equal(aiTool('Asha Rao', 'asha@example.com'), null);
});

test('upload: sends author names and AI tools, never addresses; --no-authors and MUSTFAIL_NO_AUTHORS turn it off', async () => {
  const dir = repo();
  const report = { meta: { root: 'tests' }, results: RESULTS.map(r => ({ ...r, title: r.key, grade: 'weak', reason: '', notes: [], suggestions: [] })) };
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push(JSON.parse(init.body)); return Response.json({ run: 1 }, { status: 201 }); };
  const env = { MUSTFAIL_PROJECT: 'shop' };
  const r = await upload({ report, server: 'https://cloud.test', key: 'mfu_x', env, cwd: dir, fetchImpl });
  const [adds, removes, elsewhere] = sent[0].report.results;
  assert.equal(adds.author, 'Asha Rao');
  assert.equal(adds.ai, undefined);
  assert.deepEqual([removes.author, removes.ai], ['Ben Ito', 'Claude']);
  assert.equal(elsewhere.author, undefined);
  assert.ok(!JSON.stringify(sent[0]).includes('@example.com'), 'no email address leaves the machine');
  assert.match(sent[0].report.meta.mustfail, /^0\.1\.0/);
  assert.equal(r.authors, 'Authors: 2 of 3 tests (git blame).');

  await upload({ report, server: 'https://cloud.test', key: 'mfu_x', env, cwd: dir, fetchImpl, authors: false });
  await upload({ report, server: 'https://cloud.test', key: 'mfu_x', env: { ...env, MUSTFAIL_NO_AUTHORS: '1' }, cwd: dir, fetchImpl });
  for (const body of sent.slice(1)) assert.ok(body.report.results.every(x => x.author === undefined));
  await upload({ report, server: 'https://cloud.test', key: 'mfu_x', env: { ...env, MUSTFAIL_NO_AUTHORS: '0' }, cwd: dir, fetchImpl });
  assert.equal(sent[3].report.results[0].author, 'Asha Rao', 'MUSTFAIL_NO_AUTHORS=0 leaves authors on');
  fs.rmSync(dir, { recursive: true, force: true });
});
