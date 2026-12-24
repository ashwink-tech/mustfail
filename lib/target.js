'use strict';
// Where the tests send their requests. Fault runs repeat every write a test makes, so a target other people share
// needs --allow-remote.
const { isPersistingWrite, shortEndpoint } = require('./shared');

/** Whether a URL points at this machine. A baseURL that is no URL at all counts as local: Playwright fails on it itself. */
function isLocalUrl(u) {
  let host; try { host = new URL(u).hostname; } catch { return true; }
  return ['localhost', '0.0.0.0', '[::1]'].includes(host) || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/**
 * The writes in baseline rows that reached another machine, as 'POST /api/tasks at https://staging.example.com'.
 * Only ones that save something (isPersistingWrite): a POST that searches, or reports to an analytics service, repeats
 * harmlessly. A response the test mocked itself never left the browser.
 */
function remoteWrites(rows) {
  const found = new Set();
  for (const row of rows) for (const e of (row.traffic && row.traffic.endpoints) || []) {
    if (!e.write || e.auth || e.telemetry || (e.mocked && !e.real) || isLocalUrl(e.url) || !isPersistingWrite(e.key, e.status)) continue;
    found.add(`${shortEndpoint(e.key)} at ${new URL(e.url).origin}`);
  }
  return [...found];
}

module.exports = { isLocalUrl, remoteWrites };
