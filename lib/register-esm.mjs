// Preloaded with NODE_OPTIONS=--import, so that an `import` of @playwright/test gets our shim.
import module from 'node:module';
import { redirect } from './esm-hooks.mjs';

// Node 26 warns about module.register, which runs hooks in a thread of their own; registerHooks runs them here. Older
// versions keep the one they have been tested with, though the newer of them have both.
if (typeof module.registerHooks === 'function' && Number(process.versions.node.split('.')[0]) >= 26) {
  module.registerHooks({
    resolve(specifier, context, next) {
      // These hooks see `require` too. register.js answers that, with the CommonJS shim.
      return (!context.conditions?.includes('require') && redirect(specifier, context)) || next(specifier, context);
    },
  });
} else module.register('./esm-hooks.mjs', import.meta.url);
