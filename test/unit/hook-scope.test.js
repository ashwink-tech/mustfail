'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { wantsShim } = require('../../lib/hook-scope');

const OWN = '/repo/node_modules/mustfail/lib/';
const posix = { env: {}, platform: 'linux' };

test('wantsShim: the project\'s own files and shared fixtures packages get the shim', () => {
  assert.equal(wantsShim('/app/tests/fixtures.ts', OWN, posix), true);
  assert.equal(wantsShim('/app/node_modules/@acme/pw-fixtures/dist/index.js', OWN, posix), true, 'a published fixtures package');
  assert.equal(wantsShim('/app/node_modules/pw-fixtures/index.js', OWN, posix), true);
  // pnpm keeps each package under node_modules/.pnpm/<name>@<version>/node_modules/<name>.
  assert.equal(wantsShim('/app/node_modules/.pnpm/pw-fixtures@1.0.0/node_modules/pw-fixtures/index.js', OWN, posix), true);
});

test('wantsShim: Playwright\'s own packages and mustfail keep the real module', () => {
  assert.equal(wantsShim('/app/node_modules/@playwright/test/index.js', OWN, posix), false, '@playwright/test re-exports playwright/test');
  assert.equal(wantsShim('/app/node_modules/@playwright/test/index.mjs', OWN, posix), false);
  assert.equal(wantsShim('/app/node_modules/playwright/lib/index.js', OWN, posix), false);
  assert.equal(wantsShim('/app/node_modules/playwright-core/lib/server/index.js', OWN, posix), false);
  assert.equal(wantsShim('/app/node_modules/@playwright/experimental-ct-react/index.js', OWN, posix), false);
  assert.equal(wantsShim('/app/node_modules/.pnpm/@playwright+test@1.65.0/node_modules/@playwright/test/index.js', OWN, posix), false);
  // A package carrying its own copy of Playwright: the file belongs to that copy.
  assert.equal(wantsShim('/app/node_modules/pw-fixtures/node_modules/@playwright/test/index.js', OWN, posix), false);
  assert.equal(wantsShim(OWN + 'shim.js', OWN, posix), false);
  assert.equal(wantsShim('', OWN, posix), false);
});

test('wantsShim: a package named like Playwright but not Playwright gets the shim', () => {
  assert.equal(wantsShim('/app/node_modules/playwright-bdd/dist/index.js', OWN, posix), true);
  assert.equal(wantsShim('/app/node_modules/playwright-core-utils/index.js', OWN, posix), true);
});

test('wantsShim: MUSTFAIL_HOOK_PACKAGES=0 limits it to the project\'s own files', () => {
  const off = { env: { MUSTFAIL_HOOK_PACKAGES: '0' }, platform: 'linux' };
  assert.equal(wantsShim('/app/node_modules/pw-fixtures/index.js', OWN, off), false);
  assert.equal(wantsShim('/app/tests/fixtures.ts', OWN, off), true);
  assert.equal(wantsShim('/app/node_modules/pw-fixtures/index.js', OWN, { env: { MUSTFAIL_HOOK_PACKAGES: '1' }, platform: 'linux' }), true);
});

test('wantsShim: Windows paths, backslashes and drive-letter case', () => {
  const win = { env: {}, platform: 'win32' };
  const own = 'C:\\repo\\node_modules\\mustfail\\lib\\';
  assert.equal(wantsShim('c:\\repo\\node_modules\\mustfail\\lib\\shim.js', own, win), false);
  assert.equal(wantsShim('C:\\app\\node_modules\\@playwright\\test\\index.js', own, win), false);
  assert.equal(wantsShim('C:\\app\\node_modules\\@acme\\pw-fixtures\\index.js', own, win), true);
  assert.equal(wantsShim('C:\\app\\tests\\fixtures.ts', own, win), true);
});
