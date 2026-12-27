'use strict';
// How one fault run ended, read from its row. Grading, retrying lost runs and repeating the deciding ones all ask here,
// so a run cannot count as an assertion failure in one place and a timed-out click in another.

/** The fault run failed: the test noticed something. */
const killed = r => !!r && r.status !== 'passed' && r.status !== 'skipped';

// A kill counts as "the test checked it" only when an assertion failed. If a click or wait timed
// out first (the row it looks for by name is gone or renamed), the test used the data to find its
// way, which proves it needs the data, not that it checks it.
const ACTION_TIMEOUT = /^(TimeoutError: |Error: )?(locator|proxy|page|frame|elementHandle)\.\w+: Timeout/;
/** An assertion failed, as opposed to a click or wait timing out. Only for a run that was killed. */
const assertionFailed = r => (r.errorKind ? r.errorKind === 'assertion' : !ACTION_TIMEOUT.test(r.error || ''));

/** The run failed before the test body started and its fault never touched a request: the fault cannot be why (lost.js).
 * So did one Playwright skipped because a beforeAll hook failed (`notRun`). */
const isLost = r => !!r.fault && r.fault.op !== 'alone' && r.fault.op !== 'clean' &&
  (r.status === 'failed' || r.status === 'timedOut' || (r.status === 'skipped' && !!r.fault.notRun)) && !r.expectedFail &&
  r.fault.bodyStarted === false && !r.fault.applied && !r.fault.handlerErrors;

/** The same error with another number in it ("… at position 12") is the same error. */
const sameError = e => e.replace(/\d+/g, '#');
/** What the page threw in a fault run and nothing caught, without the errors it throws with no fault (`usual`). */
function newPageErrors(row, usual = []) {
  const known = new Set(usual.map(sameError));
  return ((row.fault && row.fault.pageErrors) || []).filter(e => !known.has(sameError(e)));
}

module.exports = { killed, assertionFailed, isLost, sameError, newPageErrors };
