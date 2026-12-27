#!/usr/bin/env node
'use strict';
// API tests end to end (--experimental api-tests), on examples/api: the grade of each kind of test, and that no fault
// reached a test's cleanup. The server is started here, so that it can be asked afterwards what it was sent.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..'), BIN = path.join(ROOT, 'bin', 'mustfail.js');
const DIR = process.env.MUSTFAIL_E2E_DIR || path.join(ROOT, 'examples', 'api'), URL_ = 'http://localhost:4129';
const nm = path.join(DIR, 'node_modules'); // examples/cart's, unless it has its own
if (!fs.existsSync(nm)) fs.symlinkSync(path.join(ROOT, 'examples', 'cart', 'node_modules'), nm, 'junction');
const PAGE = 'a browser test that sets up through the API', INVOICE = 'an invoice on the page has its number', SEAT = 'a seat on the page has its position', SEARCH = 'a search shows what it found',
  BOOKS = 'books a training session, and never sees whether it worked', PAGES = [PAGE, INVOICE, SEAT, SEARCH, BOOKS];
const WANT = {
  'lists the tasks': 'strong',
  'the list answers 200': 'no data check',
  'the list can be read': 'decorative',
  'every task has a title': 'no data check',
  'there are tasks': 'weak',
  'creates a task': 'strong',
  'creates a task, and checks only that it answered': 'no data check',
  'marks a task done, and never looks': 'weak',
  'a task needs a title': 'strong',
  'deletes it': 'strong',
  'creates an order': 'strong',
  'lists the order it made': 'strong',
  'a deleted order is gone': 'strong',
  'creates an invoice': 'strong',
  'creates an invoice that afterAll deletes': 'strong',
  'a deleted note leaves the list': 'strong',
  'a note cannot be changed without signing in': 'strong',
  'a new note has no comments': 'strong',
  'a tag shows up in the list of tags': 'strong',
  'creates a note, and tidies up itself': 'no data check',
  [SEAT]: 'strong',
  [SEARCH]: 'strong',
  [BOOKS]: 'decorative',
  [PAGE]: 'strong',
  [INVOICE]: 'strong',
};

function run(name, args = []) {
  const out = path.join('.mustfail', name);
  const r = spawnSync(process.execPath, [BIN, 'run', '--yes', '--out', out, ...args], { cwd: DIR, encoding: 'utf8', timeout: 5 * 60 * 1000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const { results } = JSON.parse(fs.readFileSync(path.join(DIR, out, 'report.json'), 'utf8'));
  return { results, grades: Object.fromEntries(results.map(x => [x.title, x.grade])), reason: t => results.find(x => x.title === t).reason };
}

async function main() {
  const app = spawn(process.execPath, ['server.js'], { cwd: DIR, stdio: 'inherit' });
  process.on('exit', () => app.kill());
  for (let i = 0; !(await fetch(`${URL_}/api/stats`).then(r => r.ok, () => false)); i++) {
    if (i > 100) throw new Error('examples/api did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  const t0 = Date.now(), on = run('on', ['--experimental', 'api-tests']);
  assert.deepEqual(on.grades, WANT, JSON.stringify(on.results.map(x => [x.title, x.grade, x.reason]), null, 1));
  assert.match(on.reason('every task has a title'), /stayed green when the values in GET \/api\/tasks were wrong and when `tasks` emptied/);
  assert.match(on.reason('a task needs a title'), /refuses the call \(422\)/);
  assert.match(on.reason('lists the order it made'), /the values in GET \/api\/orders were wrong/);
  assert.match(on.reason('a deleted order is gone'), /DELETE \/api\/orders\/:id answered as usual but deleted nothing/);
  assert.match(on.reason('a deleted note leaves the list'), /DELETE \/api\/notes\/:id answered as usual but deleted nothing/);
  assert.match(on.reason('a note cannot be changed without signing in'), /refuses the call \(401\)/);
  assert.match(on.reason('a new note has no comments'), /a row appeared in the empty `comments`/);
  assert.match(on.reason('a tag shows up in the list of tags'), /the values in GET \/api\/tags were wrong/);
  assert.match(on.reason(INVOICE), /`\[\*\]\.number` changed/, 'the run in which the page holds a wrong number');
  assert.match(on.reason(PAGE), /`tasks\[\*\]\.title` changed/, 'a browser test is graded on its page');
  assert.ok(on.results.every(x => PAGES.includes(x.title) || !x.suggestions), 'no browser code suggested for an API test');
  const { titles, strays, firstOrders, lostInvoices, firstNote, lostSeats } = await (await fetch(`${URL_}/api/stats`)).json();
  assert.equal(strays, 0, 'a cleanup was given a wrong id');
  assert.equal(firstOrders, 20, 'an order that no test made was deleted');
  assert.deepEqual(lostInvoices, [], 'an invoice that no test made was deleted');
  assert.deepEqual(lostSeats, [], 'a seat that no test made was deleted: mustfail.config.json was not used');
  assert.match(on.reason(SEARCH), /`found\[\*\]\.title` changed in POST \/api\/search/, 'a POST that only reads has data to change');
  assert.ok(firstNote, 'a note that no test made was deleted');
  assert.deepEqual(titles.slice(0, 2), ['Buy milk', 'Pay rent'], 'the tasks that were there still are');
  assert.ok(!titles.some(t => /^mustfail-/.test(t)), 'no wrong value was saved');
  console.log(`ok   api-tests: ${on.results.length} tests match, cleanup untouched (${Math.round((Date.now() - t0) / 1000)}s)`);

  const off = run('off');
  assert.deepEqual(off.grades, Object.fromEntries(Object.keys(WANT).map(t => [t, PAGES.includes(t) ? WANT[t] : 'not measurable'])));
  assert.deepEqual((await (await fetch(`${URL_}/api/stats`)).json()).lostInvoices, [], 'an invoice that no test made was deleted from the page');
  console.log('ok   without the option they are not measurable, and the browser tests are graded the same');
}
main().then(() => process.exit(0), e => { console.log(`FAIL ${e.message}`); process.exit(1); });
