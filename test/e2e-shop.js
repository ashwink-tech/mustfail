#!/usr/bin/env node
'use strict';
// Checks that are hard to trace to a response, end to end on examples/shop: a setting shown as a checkbox, a row far
// down a long list, and an order saved by a POST that answers 200. Uses examples/cart's node_modules.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'examples', 'shop');
const nm = path.join(DIR, 'node_modules');
if (!fs.existsSync(nm)) fs.symlinkSync(path.join(ROOT, 'examples', 'cart', 'node_modules'), nm, 'junction');

const WANT = {
  'email notifications are on': ['strong', /true\/false field `emailNotifications` flipped/],
  'export is available': ['strong', /true\/false field `features\.export\.enabled` flipped/],
  'compact view is on': ['no data check', /none of its assertions check a value from the server/], // the page's own checkbox
  'usage is shared': ['no data check', /./],
  'usage is still shared after a save': ['unproven', /./],
  'invoice 48 is listed': ['strong', /`invoices\[\*\]\.number` changed/],
  'invoice 52 has its total': ['strong', /`invoices\[\*\]\.total` changed/],
  'an order is sent': ['weak', /its own write failed \(POST \/api\/orders returned 500\)/],
  'a search runs': ['no data check', /./], // a POST too, but one that saves nothing
  'the order sent is a chair': ['strong', /the values the page sent in POST \/api\/orders were wrong/], // though it misses the failed save
  'the order sent has an item': ['weak', /Checks the request it sent, but stayed green/],
  'a chair is what is ordered': ['request check', /other checks that may be about them/],
  'the wrapping sent is kept, then checked': ['request check', /a real check of what the app sends/],
  'the address is checked, then that there is a body': ['request check', /other checks that may be about them/],
  'invoices open': ['decorative', /./],
};
const t0 = Date.now();
const report = path.join(DIR, '.mustfail', 'report.json');
fs.rmSync(report, { force: true });
const SAVES = path.join(DIR, '.mustfail', 'saves.log');
fs.rmSync(SAVES, { force: true });
const run = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mustfail.js'), 'run', '--yes'], { cwd: DIR, encoding: 'utf8', timeout: 5 * 60 * 1000, env: { ...process.env, SHOP_SAVES: SAVES } });
assert.equal(run.status, 0, run.stdout + run.stderr);
const { results } = JSON.parse(fs.readFileSync(report, 'utf8'));
assert.deepEqual(Object.fromEntries(results.map(r => [r.title, r.grade])), Object.fromEntries(Object.entries(WANT).map(([k, [g]]) => [k, g])), JSON.stringify(results, null, 1));
for (const r of results) assert.match(r.reason, WANT[r.title][1], r.title);
// A page shown a wrong setting saved nothing by it: every save is one the test makes with no fault, through the form.
const saves = fs.readFileSync(SAVES, 'utf8').trim().split('\n');
assert.deepEqual([...new Set(saves)], ['/privacy']);
assert.ok(!results.find(r => r.title === 'usage is still shared after a save').notes.some(n => /flipped/.test(n)), 'nor was one shown to a page that saves with a form');
// It ended before the invoices arrived, and is still told what to check.
assert.match(JSON.stringify(results.find(r => r.title === 'invoices open').suggestions || []), /INV-0001|20\.25/);
console.log(`ok   settings, long lists and saves (${Math.round((Date.now() - t0) / 1000)} s)`);
