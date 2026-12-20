// ESM counterpart of register.js: an import of `@playwright/test` resolves to our shim, except from
// Playwright's own packages and from mustfail itself (hook-scope.js decides).
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';

const OWN_DIR = path.dirname(fileURLToPath(import.meta.url)) + path.sep;
const SHIM = pathToFileURL(path.join(OWN_DIR, 'shim.mjs')).href;
const { wantsShim } = createRequire(import.meta.url)('./hook-scope.js');

export async function resolve(specifier, context, next) {
  if ((specifier === '@playwright/test' || specifier === 'playwright/test') && context.parentURL && context.parentURL.startsWith('file:')) {
    if (wantsShim(fileURLToPath(context.parentURL), OWN_DIR)) return { url: SHIM, shortCircuit: true };
  }
  return next(specifier, context);
}
