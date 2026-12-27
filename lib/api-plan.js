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
    seen.set(e.key, had ? { ...had, values: Math.max(had.values, e.values), ids: Math.max(had.ids, e.ids), idsUsed: had.idsUsed || e.idsUsed, failed: had.failed || e.failed, keep: both(had.keep, e.keep), far: both(had.far, e.far), gone: had.gone || e.gone, readAfter: had.readAfter || e.readAfter, list: had.list || e.list, empty: String(had.empty) === String(e.empty) ? e.empty : null } : { ...e });
  }
  return [...seen.values()].filter(e => !e.telemetry).sort((a, b) => a.last - b.last);
}

/** The deletes a run made after its last assertion had ended: a test tidying up in its own body. Nothing can check them. */
function cleanupOf(row) {
  const checks = row.expects || [];
  if (!checks.length || checks.some(e => !(e.began > 0))) return [];
  const end = Math.max(...checks.map(e => e.began + Math.floor(e.ms || 0)));
  return (row.traffic.endpoints || []).filter(e => e.method === 'DELETE' && e.at >= end).map(e => e.key);
}

/** { faults, info } for a test, or { excluded } with why no fault can say anything about it. */
function planApiTest(rows, { maxTargeted = 3 } = {}) {
  const all = callsOf(rows);
  // In every run: one in which the delete came earlier is one in which something may have checked it.
  const tidying = all.filter(e => rows.every(row => cleanupOf(row).includes(e.key))).map(e => e.key);
  const calls = tidying.length < all.length ? all.filter(e => !tidying.includes(e.key)) : all;
  if (!calls.length) return { excluded: 'It made no API call in its body.' };
  const failing = calls.filter(e => e.failed);
  if (failing.length) return { excluded: `The API already fails for it with no fault (${failing[0].method} ${new URL(failing[0].url).pathname} answered ${failing[0].status}), so an outage says nothing about it.` };

  const faults = [{ op: 'blackout', api: true }];
  // The last calls first: a test usually checks what it ends with, and starts with what it needs.
  // Ids are changed too, unless a later call uses one or they belong to a record the test made: cleanup may need those.
  const withData = calls.filter(e => e.values || (e.ids && !e.idsUsed && !e.write)).reverse();
  for (const e of withData.slice(0, maxTargeted)) faults.push({ op: 'change-data', api: true, endpoint: e.key, ...(e.ids && !e.idsUsed && !e.write ? { ids: true } : e.ids ? { idsKept: true } : {}), ...(e.keep && e.keep.length ? { keep: e.keep } : {}), ...(e.far && e.far.length ? { far: e.far } : {}) });
  const list = calls.filter(e => e.list && !e.write).sort((a, b) => b.list.length - a.list.length)[0];
  if (list) faults.push({ op: 'empty-list', api: true, endpoint: list.key, path: list.list.path });
  const write = calls.filter(e => e.write && !e.auth && e.status < 400).sort((a, b) => isPersistingWrite(b.key, b.status) - isPersistingWrite(a.key, a.status) || b.last - a.last)[0];
  if (write) faults.push({ op: 'fail-write', api: true, endpoint: write.key, ownWrite: true, persisting: true });
  // The test deletes something and reads it again to see it gone, or reads the list it was in. Say it was deleted, and
  // delete nothing. `again`: it read the record itself, so staying green says it does not check.
  const del = calls.filter(e => e.gone).pop() || calls.filter(e => e.readAfter).pop();
  if (del) faults.push({ op: 'skip-delete', api: true, endpoint: del.key, answer: del.gone || del.readAfter, ...(del.gone ? { again: true } : {}) });
  // The API refuses one of its calls, and answers others: only the refused one breaks. A read that finds a deleted record
  // gone is not a refusal to test: skip-delete says more about it.
  const everyRefused = calls.every(e => e.status >= 400);
  const refused = calls.filter(e => e.refused && !(del && del.gone && !e.write)).pop();
  if (refused && !everyRefused) faults.push({ op: 'break-refusal', api: true, endpoint: refused.key, status: refused.refused });
  // An empty list has nothing to make wrong. `only`: the answer holds nothing else, so staying green says nobody looked.
  const none = calls.filter(e => e.empty), bare = none.filter(e => !e.values && !e.ids && !e.write).pop(), filled = bare || none.pop();
  if (filled) faults.push({ op: 'fill-list', api: true, endpoint: filled.key, path: filled.empty, ...(bare ? { only: true } : {}) });
  // Every call is refused (a 401, a 404, a 422): the status is what such a test is about.
  return { faults, info: { api: true, ...(everyRefused ? { refused: calls[calls.length - 1].status } : {}), ...(calls.length < all.length ? { tidying } : {}) }, endpoints: calls.length };
}

module.exports = { planApiTest };
