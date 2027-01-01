'use strict';
// Pages that threw an error nothing caught when a call failed or came back with no rows: bugs in the app, whatever the
// tests did about them. Grades say what a test missed; this says what a user would have hit, and never changes a grade.
const { shortEndpoint } = require('./shared');
const { sameError, newPageErrors } = require('./runs');
const { describeFault } = require('./grade');

// What a server does by itself. The other faults make values up, and a page may well break on a value no server sends.
const REAL = new Set(['blackout', 'fail-write', 'fail-sign-in', 'empty-list']);
const CALLS = 3;

const callList = calls => {
  const shown = calls.length > CALLS + 1 ? calls.slice(0, CALLS) : calls, rest = calls.length - shown.length;
  const all = rest ? [...shown, `${rest} more`] : shown;
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0];
};

/** What happened before the page threw: `calls` that returned 500 by then, or an emptied list. */
function causeOf(fault, at) {
  if (fault.op === 'empty-list') { const text = describeFault(fault); return { calls: [text], text }; }
  // With every call failing, only those that had failed by then can be why.
  const calls = [...new Set(at.after.map(shortEndpoint))].sort();
  return { calls, text: `${callList(calls)} returned 500` };
}

/**
 * One entry for each error on each page: `{ error, page, when, tests }`. `when` holds what set it off, one call alone
 * before several at once; `tests` those that reached it, whatever grade they got.
 */
function pageBreaks(plan, rows) {
  // An error any test sees with no fault comes from the page itself.
  const usual = Object.values(plan.info).flatMap(m => m.pageErrors || []);
  const found = new Map();
  for (const row of rows) {
    const meta = plan.info[row.key];
    if (!meta || !row.fault || !REAL.has(row.fault.op)) continue;
    for (const error of newPageErrors(row, usual)) {
      const at = (row.fault.pageErrorsAt || [])[row.fault.pageErrors.indexOf(error)];
      if (!at || !at.after.length) continue; // it threw before the fault touched anything
      const id = JSON.stringify([sameError(error), at.page]);
      if (!found.has(id)) found.set(id, { error, page: at.page, causes: new Map(), tests: new Map() });
      const entry = found.get(id), cause = causeOf(row.fault, at);
      entry.causes.set(cause.text, cause);
      entry.tests.set(row.key, { key: row.key, title: meta.title, file: meta.file, line: meta.line, project: meta.project });
    }
  }
  return [...found.values()].map(({ error, page, causes, tests }) => {
    const all = [...causes.values()];
    const alone = new Set(all.filter(c => c.calls.length === 1).map(c => c.calls[0]));
    // Several calls down at once say nothing new when one of them does it alone.
    const when = all.filter(c => c.calls.length < 2 || !c.calls.some(x => alone.has(x))).sort((a, b) => a.calls.length - b.calls.length);
    return { error, page, when: when.map(c => c.text), tests: [...tests.values()] };
  }).sort((a, b) => b.tests.length - a.tests.length);
}

module.exports = { pageBreaks };
