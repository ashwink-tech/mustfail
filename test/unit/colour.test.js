'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { wantsColour, painter } = require('../../lib/colour');
const { compareLines } = require('../../lib/compare');
const { checkLines } = require('../../lib/saved');
const { printConsole } = require('../../lib/report');

const RED = '\u001b[31m', GREEN = '\u001b[32m';
const item = { file: 'a.spec.ts', line: 1, title: 't', from: 'strong', to: 'weak' };
const strip = s => s.replace(/\u001b\[\d+m/g, '');

test('colour only on a terminal, and never where NO_COLOR is set', () => {
  assert.equal(wantsColour({ isTTY: true }, {}), true);
  assert.equal(wantsColour({ isTTY: undefined }, {}), false, 'a file or a pipe');
  assert.equal(wantsColour({ isTTY: true }, { NO_COLOR: '1' }), false);
  assert.equal(wantsColour({ isTTY: true }, { NO_COLOR: '' }), true, 'empty counts as not set (no-color.org)');
  assert.equal(wantsColour({ isTTY: true }, { TERM: 'dumb' }), false);
});

test('weaker tests are red, stronger ones green, and the text is the same as without colour', () => {
  const since = { when: '', both: 2, unchanged: 0, better: [{ ...item, from: 'weak', to: 'strong' }], worse: [item], other: [] };
  const lines = compareLines(since, painter(true));
  assert.ok(lines.find(l => l.includes('stronger  a')).startsWith(GREEN));
  assert.ok(lines.find(l => l.includes('weaker    a')).startsWith(RED));
  assert.deepEqual(lines.map(strip), compareLines(since));
});

test('a failed --fail-on check is red; a passing one is plain', () => {
  const c = { weaker: [item], failing: [{ ...item, from: undefined }], stronger: [], unranked: [], tagLost: [], added: 0, gone: [] };
  const lines = checkLines(c, 'g.json', painter(true));
  assert.equal(lines.filter(l => l.startsWith(RED)).length, 4);
  assert.deepEqual(lines.map(strip), checkLines(c, 'g.json'));
  assert.ok(checkLines({ ...c, weaker: [], failing: [] }, 'g.json', painter(true)).every(l => !l.includes('\u001b')));
});

test('the report: strong green, decorative and weak red, the rest plain', () => {
  const r = grade => ({ grade, title: 't', file: 'a.spec.ts', line: 1, reason: 'r', notes: [] });
  const graded = { counts: { strong: 1, weak: 1, unproven: 1 }, results: [r('strong'), r('weak'), r('unproven')] };
  const seen = []; const log = console.log; console.log = s => seen.push(s);
  try { printConsole(graded, painter(true)); printConsole(graded); } finally { console.log = log; }
  assert.ok(seen[0].includes(`${GREEN}STRONG`) && seen[0].includes(`${RED}WEAK`) && seen[0].includes(`${GREEN}1 strong`));
  assert.ok(seen[0].includes('\nUNPROVEN'));
  assert.equal(strip(seen[0]), seen[1]);
});
