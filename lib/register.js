'use strict';
// Preloaded with NODE_OPTIONS=--require into the Playwright runner and its workers.
// Redirects `@playwright/test` imports to our shim, so no test file needs editing: the user's own files
// (config, specs, fixtures, page objects) and shared fixtures packages, but not Playwright itself or
// mustfail (hook-scope.js decides).
const Module = require('module');
const path = require('path');
const { wantsShim } = require('./hook-scope');

const SHIM = path.join(__dirname, 'shim.js');
const OWN_DIR = __dirname + path.sep;
const original = Module._resolveFilename;

Module._resolveFilename = function (request, parent, ...rest) {
  // 'playwright/test' is the same module under its other name; some projects import it directly.
  if ((request === '@playwright/test' || request === 'playwright/test') && parent && parent.filename) {
    if (wantsShim(parent.filename, OWN_DIR)) return SHIM;
  }
  return original.call(this, request, parent, ...rest);
};
