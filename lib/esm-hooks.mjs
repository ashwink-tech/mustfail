// ESM counterpart of register.js: an import of `@playwright/test` resolves to our shim, except from
// Playwright's own packages and from mustfail itself (hook-scope.js decides).
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';

const OWN_DIR = path.dirname(fileURLToPath(import.meta.url)) + path.sep;
const SHIM = pathToFileURL(path.join(OWN_DIR, 'shim.mjs')).href;
const { wantsShim } = createRequire(import.meta.url)('./hook-scope.js');

/** What an import resolves to when it is ours to redirect, or null. */
export function redirect(specifier, context) {
  if ((specifier === '@playwright/test' || specifier === 'playwright/test') && context.parentURL && context.parentURL.startsWith('file:')) {
    if (wantsShim(fileURLToPath(context.parentURL), OWN_DIR)) return { url: SHIM, shortCircuit: true };
  }
  return null;
}

// module.register loads this file for its `resolve` (register-esm.mjs).
export async function resolve(specifier, context, next) {
  return redirect(specifier, context) || next(specifier, context);
}
