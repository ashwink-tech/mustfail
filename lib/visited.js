'use strict';
// `mustfail prove` runs the same tests against two copies of the app. This notes which addresses each test really used:
// one that names its address in full stays on the same copy both times, and its result would say nothing.

/** Notes the origins a test's pages and requests reach. */
function visitor() {
  const origins = new Set(), watched = new Set();
  const add = url => { try { const u = new URL(url); if (/^https?:$/.test(u.protocol)) origins.add(u.origin); } catch {} };
  /** Calls made with Playwright's `request`, which no page sends. */
  const watchRequest = request => {
    if (!request || typeof request.fetch !== 'function' || watched.has(request)) return;
    watched.add(request);
    const original = request.fetch;
    request.fetch = async function (...args) {
      const response = await original.apply(this, args);
      try { add(response.url()); } catch {}
      return response;
    };
  };
  const watch = context => {
    if (!context || watched.has(context)) return;
    watched.add(context);
    // Pages and the calls they make; not images, fonts or scripts, which often come from an address both copies share.
    context.on('request', r => { try { if (['document', 'fetch', 'xhr'].includes(r.resourceType())) add(r.url()); } catch {} });
    watchRequest(context.request);
  };
  return { watch, watchRequest, origins: () => [...origins] };
}

module.exports = { visitor };
