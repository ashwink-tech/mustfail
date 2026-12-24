'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { upload, noticeLine, _internal: { trim, gitInfo } } = require('../../lib/upload');

const REPORT = { meta: { when: '2026-12-06 01:00 UTC', playwright: '1.62.0', seconds: 300, root: 'tests' },
  results: [{ key: 'chromium › a.spec.ts › t', title: 't', file: 'a.spec.ts', line: 3, grade: 'decorative', reason: 'r', notes: ['n'],
    suggestions: [{ kind: 'add-check', why: "The page showed 'Asha Rao'", code: "await expect(page.locator('#user')).toHaveText('Asha Rao');", edits: [] }] }] };

test('trim: names, grades and suggestion kinds only, never suggestion code or values', () => {
  const t = trim(REPORT);
  assert.deepEqual(t.results[0], { key: 'chromium › a.spec.ts › t', title: 't', file: 'a.spec.ts', line: 3, project: null, grade: 'decorative', reason: 'r', notes: ['n'], suggestions: ['add-check'] });
  assert.ok(!JSON.stringify(t).includes('Asha Rao'));
  assert.equal(t.meta.root, undefined);
});

test('gitInfo: the CI provider variables win over git', () => {
  assert.deepEqual(gitInfo({ GITHUB_ACTIONS: 'true', GITHUB_HEAD_REF: 'feature/x', GITHUB_SHA: 'abc123' }, '/nonexistent'), { branch: 'feature/x', commit: 'abc123', ci: 'github' });
  assert.deepEqual(gitInfo({ GITLAB_CI: 'true', CI_COMMIT_REF_NAME: 'main', CI_COMMIT_SHA: 'def' }, '/nonexistent'), { branch: 'main', commit: 'def', ci: 'gitlab' });
});

test('gitInfo: on a GitHub pull request, the head commit comes from the event file, not the merge commit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustfail-event-'));
  const event = path.join(dir, 'event.json');
  const head = 'a'.repeat(40);
  fs.writeFileSync(event, JSON.stringify({ pull_request: { number: 12, head: { sha: head, ref: 'feature/x' } } }));
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: event, GITHUB_HEAD_REF: 'feature/x', GITHUB_SHA: 'b'.repeat(40) };
  assert.deepEqual(gitInfo(env, '/nonexistent'), { branch: 'feature/x', commit: 'b'.repeat(40), ci: 'github', head });
  assert.equal(gitInfo({ ...env, GITHUB_EVENT_NAME: 'push' }, '/nonexistent').head, undefined, 'a push has no pull request');
  assert.equal(gitInfo({ ...env, GITHUB_EVENT_PATH: path.join(dir, 'missing.json') }, '/nonexistent').head, undefined);
  fs.writeFileSync(event, '{ not json');
  assert.equal(gitInfo(env, '/nonexistent').head, undefined, 'a broken event file is ignored, not fatal');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('upload: posts to /api/v1/runs with the key, and reports a refusal plainly', async () => {
  let seen;
  const ok = async (url, init) => { seen = { url, init }; return { ok: true, status: 201, json: async () => ({ run: 7, url: 'http://x/p/1' }) }; };
  const r = await upload({ report: REPORT, server: 'http://cloud.test/', key: 'mfu_k', project: 'shop', env: {}, cwd: '/nonexistent', fetchImpl: ok });
  assert.equal(seen.url, 'http://cloud.test/api/v1/runs');
  assert.equal(seen.init.headers.authorization, 'Bearer mfu_k');
  assert.equal(JSON.parse(seen.init.body).project, 'shop');
  assert.equal(r.run, 7);
  const refused = async () => ({ ok: false, status: 402, statusText: 'Payment Required', json: async () => ({ error: 'The Free plan keeps 1 project' }) });
  await assert.rejects(upload({ report: REPORT, server: 'http://x', key: 'k', project: 'p', env: {}, cwd: '/nonexistent', fetchImpl: refused }), /Upload refused \(402\): The Free plan keeps 1 project/);
  await assert.rejects(upload({ report: REPORT, server: '', key: 'k', env: {}, fetchImpl: ok }), /No server/);
});

test('noticeLine: the notice from the server is printed, as a warning annotation on GitHub Actions', () => {
  const out = { notice: 'The mustfail cloud free trial ends in 2 days (2027-01-01).\nUpgrade at https://x/settings#billing' };
  assert.equal(noticeLine(out, {}), 'Note: The mustfail cloud free trial ends in 2 days (2027-01-01). Upgrade at https://x/settings#billing');
  assert.match(noticeLine(out, { GITHUB_ACTIONS: 'true' }), /^::warning title=mustfail cloud::The mustfail cloud free trial ends in 2 days/);
  assert.equal(noticeLine({}, {}), null);
  assert.equal(noticeLine({ notice: 42 }, {}), null);
  assert.equal(noticeLine(null, {}), null);
});

test('trim: a --changed run says so, and any other run sends no scope', () => {
  assert.equal(trim({ meta: { scope: 'changed', base: 'origin/main', filtered: true }, results: [] }).meta.scope, 'changed');
  assert.equal('scope' in trim({ meta: { filtered: true }, results: [] }).meta, false);
  assert.equal('base' in trim({ meta: { scope: 'changed', base: 'origin/main' }, results: [] }).meta, false);
});

test('upload: a server that never answers, cannot be reached or is not an address fails with a plain reason', async () => {
  const send = o => upload({ report: { results: [] }, key: 'k', authors: false, env: {}, cwd: os.tmpdir(), ...o });
  const server = require('http').createServer(() => {});
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(send({ server: at, timeoutMs: 200 }), /Could not upload to http:\/\/127.*no answer in 0 s/);
  server.closeAllConnections(); await new Promise(r => server.close(r));
  await assert.rejects(send({ server: at }), /Could not upload .*ECONNREFUSED/);
  await assert.rejects(send({ server: 'app.mustfail.com' }), /Not a server address: app\.mustfail\.com/);
});
