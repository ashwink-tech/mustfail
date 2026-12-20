'use strict';
// Which files get mustfail's `@playwright/test` (the shim) when they import it: register.js (CommonJS) and
// esm-hooks.mjs (ES modules) both ask here.
//
// Every file gets the shim except Playwright's own packages and mustfail itself. Playwright must keep the real
// module: @playwright/test is itself a re-export of 'playwright/test', so shimming it would loop. Anything
// else in node_modules is shimmed too, so a shared fixtures package (a `test` built with base.extend and
// published to a registry) gives its tests mustfail's fixtures, as the project's own files do.
// MUSTFAIL_HOOK_PACKAGES=0 goes back to the project's own files only, in case a package misbehaves.
const PLAYWRIGHT_PKG = /^(@playwright\/[^/]+|playwright|playwright-core)(\/|$)/;

// `file` is an absolute path; `own` is mustfail's lib folder, ending in a separator. Both are compared with
// forward slashes, and case-insensitively on Windows (drive letters differ between loaders).
function wantsShim(file, own, { env = process.env, platform = process.platform } = {}) {
  if (!file) return false;
  const norm = p => { const s = String(p).replace(/\\/g, '/'); return platform === 'win32' ? s.toLowerCase() : s; };
  const f = norm(file);
  if (f.startsWith(norm(own))) return false;
  const at = f.lastIndexOf('/node_modules/');
  if (at < 0) return true;
  if (/^(0|false|no|off)$/i.test(env.MUSTFAIL_HOOK_PACKAGES || '')) return false;
  // The package the file belongs to: the path after the last node_modules (pnpm nests them, and a package can
  // carry its own copy of Playwright).
  return !PLAYWRIGHT_PKG.test(f.slice(at + '/node_modules/'.length));
}

module.exports = { wantsShim };
