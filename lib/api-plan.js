'use strict';
// The faults of an API test: one that calls the API with Playwright's `request` and opens no browser.
//
// A browser test sees data through a page, so its planner looks for the field each assertion reads. An API test holds
// the whole response in its hands, so no field has to be found: make every value of a response wrong and see whether
// anything objects.
const { isPersistingWrite } = require('./shared');

const both = (a = [], b = []) => [...new Set([...a, ...b])];
/** The calls of a test's passing baseline runs, each once, in the order they were last made. */
function callsOf(rows) {
  const seen = new Map();
  for (const row of rows) for (const e of row.traffic.endpoints || []) {
    const had = seen.get(e.key);
    seen.set(e.key, had ? { ...had, values: Math.max(had.values, e.values), ids: Math.max(had.ids, e.ids), idsUsed: had.idsUsed || e.idsUsed, failed: had.failed || e.failed, keep: both(had.keep, e.keep), far: both(had.far, e.far), gone: had.gone || e.gone, list: had.list || e.list } : { ...e });
  }
  return [...seen.values()].filter(e => !e.telemetry).sort((a, b) => a.last - b.last);
}

/** { faults, info } for a test, or { excluded } with why no fault can say anything about it. */
function planApiTest(rows, { maxTargeted = 3 } = {}) {
  const calls = callsOf(rows);
  if (!calls.length) return { excluded: 'It made no API call in its body.' };
  const failing = calls.filter(e => e.failed);
  if (failing.length) return { excluded: `The API already fails for it with no fault (${failing[0].method} ${new URL(failing[0].url).pathname} answered ${failing[0].status}), so an outage says nothing about it.` };

  const faults = [{ op: 'blackout', api: true }];
  // The last calls first: a test usually checks what it ends with, and starts with what it needs.
  // Ids are changed too, unless a later call uses one or they belong to a record the test made: cleanup may need those.
  const withData = calls.filter(e => e.values || (e.ids && !e.idsUsed && !e.write)).reverse();
  for (const e of withData.slice(0, maxTargeted)) faults.push({ op: 'change-data', api: true, endpoint: e.key, ...(e.ids && !e.idsUsed && !e.write ? { ids: true } : {}), ...(e.keep && e.keep.length ? { keep: e.keep } : {}), ...(e.far && e.far.length ? { far: e.far } : {}) });
  const list = calls.filter(e => e.list && !e.write).sort((a, b) => b.list.length - a.list.length)[0];
  if (list) faults.push({ op: 'empty-list', api: true, endpoint: list.key, path: list.list.path });
  const write = calls.filter(e => e.write && !e.auth && e.status < 400).sort((a, b) => isPersistingWrite(b.key, b.status) - isPersistingWrite(a.key, a.status) || b.last - a.last)[0];
  if (write) faults.push({ op: 'fail-write', api: true, endpoint: write.key, ownWrite: true, persisting: true });
  // The test deletes something and reads it again to see it gone. Say it was deleted, and delete nothing.
  const del = calls.filter(e => e.gone).pop();
  if (del) faults.push({ op: 'skip-delete', api: true, endpoint: del.key, answer: del.gone });
  // Every call is refused (a 401, a 404, a 422): the status is what such a test is about.
  return { faults, info: { api: true, ...(calls.every(e => e.status >= 400) ? { refused: calls[calls.length - 1].status } : {}) }, endpoints: calls.length };
}

module.exports = { planApiTest };
