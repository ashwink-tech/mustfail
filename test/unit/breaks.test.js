'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { pageBreaks } = require('../../lib/breaks');
const { pagePath } = require('../../lib/shared');
const { printConsole, writeHtml } = require('../../lib/report');
const { _internal: { trim } } = require('../../lib/upload');
const { faultRow } = require('./helpers');

const CART = 'GET http://app.test/api/cart', USER = 'GET http://app.test/api/user', SAVE = 'POST http://app.test/api/cart';
const CRASH = "TypeError: Cannot read properties of undefined (reading '0')";
const down = { op: 'blackout' }, save = { op: 'fail-write', endpoint: SAVE }, empty = { op: 'empty-list', endpoint: CART, path: ['items'] };
const plan = (...tests) => ({ info: Object.fromEntries(tests.map(([key, pageErrors]) => [key, { title: key, file: 'a.spec.ts', line: 3, project: 'chromium', ...(pageErrors ? { pageErrors } : {}) }])) });
const threw = (key, fault, after, { error = CRASH, page = '/cart', status = 'failed' } = {}) =>
  faultRow(key, { ...fault, pageErrors: [error], pageErrorsAt: [{ page, after }] }, { status });

test('a page that throws when a call fails is listed, whether the test noticed or not', () => {
  const [b, ...rest] = pageBreaks(plan(['one'], ['two']), [threw('one', down, [CART]), threw('two', down, [CART], { status: 'passed' })]);
  assert.deepEqual(rest, []);
  assert.equal(b.error, CRASH); assert.equal(b.page, '/cart');
  assert.deepEqual(b.when, ['GET /api/cart returned 500']);
  assert.deepEqual(b.tests.map(t => t.title), ['one', 'two']);
});

test('one call that breaks the page alone replaces the runs where it failed with others', () => {
  const at = rows => pageBreaks(plan(['one'], ['two']), rows)[0].when;
  assert.deepEqual(at([threw('one', down, [USER, CART]), threw('two', down, [CART])]), ['GET /api/cart returned 500']);
  assert.deepEqual(at([threw('one', down, [USER, CART])]), ['GET /api/cart and GET /api/user returned 500']);
  assert.deepEqual(at([threw('one', down, 'abcdef'.split('').map(x => `GET http://app.test/${x}`))]), ['GET /a, GET /b, GET /c and 3 more returned 500']);
  assert.deepEqual(at([threw('one', save, [SAVE]), threw('one', empty, [CART])]), ['POST /api/cart returned 500', '`items` emptied in GET /api/cart']);
});

test('another page or another error is another entry; another number in the error is not', () => {
  const found = rows => pageBreaks(plan(['one']), rows).length;
  assert.equal(found([threw('one', down, [CART]), threw('one', save, [SAVE], { page: '/pay' })]), 2);
  assert.equal(found([threw('one', down, [CART]), threw('one', save, [SAVE], { error: 'Error: no' })]), 2);
  assert.equal(found([threw('one', down, [CART], { error: 'row 1' }), threw('one', save, [SAVE], { error: 'row 2' })]), 1);
});

test('left out: made-up values, errors seen with no fault, and errors from before a call failed', () => {
  const found = (p, ...rows) => pageBreaks(p, rows).length;
  assert.equal(found(plan(['one']), threw('one', { op: 'change-value', endpoint: CART, path: ['total'] }, [CART])), 0);
  // Another test saw it with no fault: the page throws it now and then.
  assert.equal(found(plan(['one'], ['two', ['Widget 7 failed']]), threw('one', down, [CART], { error: 'Widget 12 failed' })), 0);
  assert.equal(found(plan(['one']), threw('one', down, [])), 0);
  assert.equal(found(plan(['one']), faultRow('one', down), faultRow('gone', down)), 0);
});

test('pagePath: ids folded, a route after the # kept, the query dropped', () => {
  assert.equal(pagePath('http://app.test/orders/42/edit?q=me%40x.test'), '/orders/:id/edit');
  assert.equal(pagePath('http://app.test/#/orders/42?tab=1'), '/#/orders/:id');
  assert.equal(pagePath('http://app.test/a#section'), '/a');
  assert.equal(pagePath('about:blank'), null); assert.equal(pagePath(''), null);
});

test('the log and the HTML report list them, escaped; the upload leaves them out', () => {
  const graded = { counts: {}, results: [], breaks: pageBreaks(plan(['<one>']), [threw('<one>', down, [CART], { error: 'Error: <b>' })]) };
  const lines = [], log = console.log; console.log = s => lines.push(s);
  try { printConsole(graded); printConsole({ counts: {}, results: [] }); } finally { console.log = log; }
  assert.match(lines[0], /PAGES THAT BREAK WHEN AN API CALL FAILS \(1\)\n.*\n {2}\/cart: Error: <b>\n {6}when GET \/api\/cart returned 500\n {6}reached by a\.spec\.ts:3 {2}<one> {2}\[chromium\]/);
  assert.ok(!lines[1].includes('PAGES THAT BREAK'));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mf-brk-')), 'r.html');
  writeHtml(file, graded, { seconds: 1 });
  const html = fs.readFileSync(file, 'utf8');
  assert.ok(html.includes('Error: &lt;b&gt;') && html.includes('&lt;one&gt;') && !html.includes('<one>'));
  assert.ok(!JSON.stringify(trim(graded)).includes('/cart'));
});
