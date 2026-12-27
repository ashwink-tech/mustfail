'use strict';
// Every grade a test can get, in the order reports list them. The one place that knows their names, what they mean,
// and which is better than which.
const ALL = [
  { name: 'decorative', rank: 0, fixable: true, meaning: 'Stays green when the app is broken' },
  { name: 'weak', rank: 1, fixable: true, meaning: 'Checks server data, but missed it being wrong' },
  { name: 'no data check', rank: 2, fixable: true, meaning: 'Assertions never check server data' },
  { name: 'unproven', rank: 3, fixable: true, meaning: 'Notices an outage; nothing more could be tested' },
  // No rank: neither better nor worse than anything, since the test could not be judged that time.
  { name: 'not measurable', meaning: 'mustfail could not test it' },
  { name: 'request check', rank: 4, meaning: 'Asserts what the page sent, in a way mustfail could not test' },
  { name: 'write-gated', rank: 5, fixable: true, meaning: 'Waits for its write; no assertion checks the result' },
  { name: 'strong', rank: 6, meaning: 'An assertion failed when the data was wrong' },
];
const GRADES = ALL.map(g => g.name);
const MEANING = Object.fromEntries(ALL.map(g => [g.name, g.meaning]));
const RANK = Object.fromEntries(ALL.filter(g => g.rank !== undefined).map(g => [g.name, g.rank]));
/** Grades that come with fix suggestions. */
const FIXABLE = new Set(ALL.filter(g => g.fixable).map(g => g.name));

/** How `to` compares with `from`: 'same', 'stronger', 'weaker', or 'other' when one of them has no rank. */
function direction(from, to) {
  if (from === to) return 'same';
  const a = RANK[from], b = RANK[to];
  return a === undefined || b === undefined ? 'other' : b > a ? 'stronger' : 'weaker';
}

module.exports = { GRADES, MEANING, RANK, FIXABLE, direction };
