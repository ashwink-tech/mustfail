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
