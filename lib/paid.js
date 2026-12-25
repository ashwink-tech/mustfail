'use strict';
// The features that come with a mustfail cloud plan: the @survives-outage tag, coloured output and the GitHub
// Actions summary. Grading, reasons and fixes never ask. mustfail sends the upload key, and nothing else, to the server, only when a run could use one of these.
const DEFAULT_SERVER = 'https://app.mustfail.com';
const TIMEOUT_MS = 5000;

/**
 * Whether the org behind the upload key has the paid features. Never throws and never changes the exit code.
 * Returns { ok, reason, message }:
 *   ok true:  reason 'included', or 'unreachable' when the server could not answer: an outage of ours must not turn a
 *             paying team's CI red.
 *   ok false: reason 'no-key', 'bad-key' (unknown or revoked) or 'not-included' (the trial ended).
 * `message` is one sentence to print, null for 'included'.
 */
async function checkPlan({ server, key, env = process.env, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  key = key || env.MUSTFAIL_UPLOAD_KEY;
  server = (server || env.MUSTFAIL_SERVER || DEFAULT_SERVER).replace(/\/+$/, '');
  if (!key) return { ok: false, reason: 'no-key', message: 'It comes with a mustfail cloud plan or trial: set MUSTFAIL_UPLOAD_KEY to an upload key from ' + server + '/settings#keys' };
  const unreachable = why => ({ ok: true, reason: 'unreachable', message: `Could not check the mustfail cloud plan (${why}), so its features stay on for this run.` });
  try {
    const res = await fetchImpl(`${server}/api/v1/plan`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401) return { ok: false, reason: 'bad-key', message: `${server} does not know this upload key, or it was revoked.` };
    if (!res.ok) return unreachable(`${server} answered ${res.status}`);
    const out = await res.json();
    if (out && out.paidFeatures === true) return { ok: true, reason: 'included', message: null };
    if (!out || out.paidFeatures !== false) return unreachable(`${server} sent an answer mustfail does not know`);
    return { ok: false, reason: 'not-included', message: typeof out.message === 'string' ? out.message.replace(/\s+/g, ' ').slice(0, 300) : 'Your mustfail cloud plan does not include it.' };
  } catch (e) {
    return unreachable(e && e.name === 'TimeoutError' ? `no answer in ${timeoutMs / 1000} s` : `${(e && e.cause && e.cause.code) || (e && e.message) || e}`);
  }
}

// One question per run, however many features ask.
let asked = null;
function paidFeatures(opts) { return (asked ||= checkPlan(opts)); }

module.exports = { paidFeatures, checkPlan };
