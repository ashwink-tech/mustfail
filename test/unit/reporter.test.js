'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Reporter = require('../../lib/reporter');

test('a stuck run is named once, after a quiet spell', () => {
  const r = new Reporter();
  r.rootDir = path.resolve('/app/tests');
  const t0 = r.lastAt, t = { title: 'pays', location: { file: path.join(r.rootDir, 'cart.spec.ts'), line: 7 } }, result = {};
  r.onTestBegin(t, result);
  assert.equal(r.quietLine(t0 + 60000), null, 'a minute is not long');
  assert.match(r.quietLine(t0 + 200000), /no run finished for 3 minutes\. Still running:\n    cart\.spec\.ts:7  pays \(3 min\)/);
  assert.equal(r.quietLine(t0 + 400000), null, 'said once');
});

test('with no test running, the quiet spell is put down to the browser', () => {
  const r = new Reporter();
  assert.match(r.quietLine(r.lastAt + 200000), /No test is running: Playwright is starting or closing a browser/);
});

test('a retry a spec asked for is not a second result, except in a setup project', () => {
  const r = new Reporter();
  r.rootDir = path.resolve('/app/tests'); r.setupProjects = ['login'];
  const write = process.stdout.write;
  const end = (project, retry, status) => {
    const t = { id: project, title: 'pays', expectedStatus: 'passed', repeatEachIndex: 0, location: { file: path.join(r.rootDir, 'cart.spec.ts'), line: 7 },
      parent: { project: () => ({ name: project }), titlePath: () => [] }, titlePath: () => ['', project, 'cart.spec.ts', 'pays'] };
    r.onTestEnd(t, { retry, status, attachments: [], errors: [], duration: 1, workerIndex: 0 });
  };
  process.stdout.write = () => true;
  try { end('app', 0, 'failed'); end('app', 1, 'skipped'); end('login', 0, 'failed'); end('login', 1, 'passed'); } finally { process.stdout.write = write; }
  assert.deepEqual(r.rows.map(x => [x.project, x.status]), [['app', 'failed'], ['login', 'failed'], ['login', 'passed']]);
});
