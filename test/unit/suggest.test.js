'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { fixInputs, suggest, _internal: { shownForm, rewriteLine, urlStem } } = require('../../lib/suggest');
const { endpoint } = require('./helpers');

const cart = () => endpoint('GET', '/api/cart', { body: { items: [{ name: 'Beans', qty: 2 }, { name: 'Filter', qty: 1 }], total: 42 } });
const user = () => endpoint('GET', '/api/user', { body: { name: 'Asha' } });
const usage = eps => new Map(eps.map(e => [e.key, 1]));

test('shownForm: the value as the page shows it', () => {
  assert.equal(shownForm(42, '42.00'), '42.00');
  assert.equal(shownForm(42, 'Total 42'), '42');
  assert.equal(shownForm(19.5, '$19.50'), '19.50');
  assert.equal(shownForm('Beans', 'Beans x2'), 'Beans');
  assert.equal(shownForm(2, 'Beans x2'), null, 'small whole numbers match by accident');
  assert.equal(shownForm('Bea', 'Beans'), null, 'short strings are too common');
  assert.equal(shownForm(1234, 'id 61234'), null, 'a digit run inside another number');
});

test('fixInputs: upgrades a visibility check whose element shows a response value', () => {
  const eps = [cart()];
  const asserted = [{ t: 'Beans x2', m: 'toBeVisible', loc: "getByRole('listitem').first()", at: 'cart.spec.ts:8' }];
  const f = fixInputs(eps, asserted, [], usage(eps));
  assert.deepEqual(f.upgrades, [{ at: 'cart.spec.ts:8', loc: "getByRole('listitem').first()", from: 'toBeVisible', to: 'toContainText',
    value: 'Beans', endpoint: eps[0].key, path: ['items', '*', 'name'] }]);
});

test('fixInputs: an exact match keeps toHaveText', () => {
  const eps = [cart()];
  const f = fixInputs(eps, [{ t: '42.00', m: 'toBeVisible', loc: "locator('#total')", at: 'a.spec.ts:3' }], [], usage(eps));
  assert.equal(f.upgrades[0].to, 'toHaveText');
  assert.equal(f.upgrades[0].value, '42.00');
});

test('fixInputs: no upgrade without a locator or call site (older Playwright)', () => {
  const eps = [cart()];
  assert.equal(fixInputs(eps, [{ t: 'Beans x2', m: 'toBeVisible' }], [], usage(eps)), null);
});

test('fixInputs: page values are the test data, never the signed-in user', () => {
  const eps = [user(), cart()];
  const shown = [{ t: 'Hi Asha', loc: "locator('#user')", self: true }, { t: 'Beans x2', loc: "locator('#items')", self: false },
    { t: '42.00', loc: "locator('#total')", self: true }];
  const f = fixInputs(eps, [], shown, usage(eps));
  assert.deepEqual(f.shown.map(s => [s.loc, s.to, s.value]), [
    ["locator('#items')", 'toContainText', 'Beans'],
    ["locator('#total')", 'toHaveText', '42.00']]);
});

test('fixInputs: values already checked by a value matcher are left out', () => {
  const eps = [cart()];
  const shown = [{ t: '42.00', loc: "locator('#total')", self: true }];
  assert.equal(fixInputs(eps, [{ t: '42.00', m: 'toHaveText' }], shown, usage(eps)), null);
});

test('fixInputs: usage ranks endpoints but never hides test data', () => {
  const eps = [cart()];
  const f = fixInputs(eps, [], [{ t: '42.00', loc: "locator('#total')", self: true }], new Map([[eps[0].key, 40]]));
  assert.equal(f.shown[0].value, '42.00');
});

test('fixInputs: the row the test just added comes first', () => {
  const eps = [endpoint('GET', '/api/tasks', { body: [{ tasks: [{ title: 'Write report' }] }, { tasks: [{ title: 'Write report' }, { title: 'Gated task' }] }], late: ['Gated task'] })];
  eps[0].shape = require('../../lib/shared').shapeOf({ tasks: [{ title: 'Write report' }, { title: 'Gated task' }] });
  eps[0].shape.leaves.find(l => l.value === 'Gated task').late = true;
  const shown = [{ t: 'Write report', loc: "locator('#rows')", self: false }, { t: 'Gated task', loc: "locator('#rows')", self: false }];
  assert.equal(fixInputs(eps, [], shown, usage(eps)).shown[0].value, 'Gated task');
});

test('suggest: no page values for a test that only checks checkbox state', () => {
  const g = { results: [result('unproven')] };
  const p = plan({ shown: [shownFix] }); p.info[KEY].expects = ['toBeChecked', 'not.toBeChecked'];
  suggest(g, p, '');
  assert.equal(g.results[0].suggestions, undefined);
});

test('fixInputs: elements without a stable handle are never suggested', () => {
  const eps = [cart()];
  assert.equal(fixInputs(eps, [], [{ t: '42.00' }], usage(eps)), null);
});

test('rewriteLine: same locator, value matcher, options kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-suggest-'));
  fs.writeFileSync(path.join(dir, 'a.spec.ts'), "x\n  await expect(row).toBeVisible({ timeout: 5000 });\n  await expect(a).toBeVisible(); await expect(b).toBeVisible();\n");
  const rw = rewriteLine('a.spec.ts:2', 'toBeVisible', 'toContainText', "O'Brien", dir);
  assert.deepEqual({ before: rw.before, after: rw.after },
    { before: 'await expect(row).toBeVisible({ timeout: 5000 });', after: "await expect(row).toContainText('O\\'Brien', { timeout: 5000 });" });
  assert.deepEqual(rw.edits, [{ op: 'replace', at: 'a.spec.ts:2', before: '  await expect(row).toBeVisible({ timeout: 5000 });', after: "  await expect(row).toContainText('O\\'Brien', { timeout: 5000 });" }]);
  assert.equal(rewriteLine('a.spec.ts:3', 'toBeVisible', 'toHaveText', 'x', dir), null, 'two matchers on one line: ambiguous');
  assert.equal(rewriteLine('missing.ts:1', 'toBeVisible', 'toHaveText', 'x', dir), null);
});

test('urlStem: the path up to the first id', () => {
  assert.equal(urlStem('POST http://app.test/api/checkout'), '/api/checkout');
  assert.equal(urlStem('DELETE http://app.test/api/roles/:id'), '/api/roles');
  assert.equal(urlStem('POST http://app.test/graphql#createTask'), '/graphql');
});

const KEY = 'chromium › a.spec.ts › t';
const plan = (fixes, faults = [{ op: 'blackout' }]) => ({ info: { [KEY]: { fixes } }, tests: { [KEY]: { faults } } });
const result = (grade, extra = {}) => ({ key: KEY, title: 't', file: 'a.spec.ts', line: 1, grade, reason: '', notes: [], ...extra });
const shownFix = { loc: "locator('#total')", to: 'toHaveText', value: '42.00', endpoint: 'GET http://app.test/api/cart', path: ['total'] };

test('suggest: strong and not measurable tests get nothing', () => {
  const g = { results: [result('strong'), result('not measurable')] };
  suggest(g, plan({ shown: [shownFix] }), '');
  assert.ok(g.results.every(r => !r.suggestions));
});

test('suggest: a decorative test gets the page value to check', () => {
  const g = { results: [result('decorative')] };
  suggest(g, plan({ shown: [shownFix] }), '');
  assert.equal(g.results[0].suggestions[0].code, "await expect(page.locator('#total')).toHaveText('42.00');");
  assert.match(g.results[0].suggestions[0].why, /`total` in GET \/api\/cart/);
});

test('suggest: the own write that stayed green comes before page values', () => {
  const g = { results: [result('decorative')] };
  suggest(g, plan({ shown: [shownFix] }, [{ op: 'blackout' }, { op: 'fail-write', endpoint: 'POST http://app.test/api/checkout' }]), '');
  const [first, second] = g.results[0].suggestions;
  assert.equal(first.kind, 'check-write');
  assert.match(first.code, /includes\('\/api\/checkout'\) && r\.request\(\)\.method\(\) === 'POST'/);
  assert.match(first.code, /expect\(\(await saved\)\.ok\(\)\)\.toBe\(true\);$/);
  assert.equal(second.kind, 'add-check');
});

test('suggest: weak with its own write surviving names that write', () => {
  const g = { results: [result('weak', { ownWriteSurvived: 'DELETE http://app.test/api/roles/:id' })] };
  suggest(g, plan({}), '');
  assert.match(g.results[0].suggestions[0].code, /includes\('\/api\/roles'\) && r\.request\(\)\.method\(\) === 'DELETE'/);
});

test('suggest: no data check is phrased as optional', () => {
  const g = { results: [result('no data check')] };
  suggest(g, plan({ shown: [shownFix] }), '');
  assert.match(g.results[0].suggestions[0].why, /^If this test should check data: /);
});

test('suggest: a write-gated test gets only values it created', () => {
  const g = { results: [result('write-gated'), { ...result('write-gated'), key: KEY }] };
  suggest({ results: [g.results[0]] }, plan({ shown: [shownFix] }), '');
  assert.equal(g.results[0].suggestions, undefined);
  suggest({ results: [g.results[1]] }, plan({ shown: [{ ...shownFix, created: true }] }), '');
  assert.equal(g.results[1].suggestions.length, 1);
});

test('suggest: at most two per test', () => {
  const g = { results: [result('decorative')] };
  suggest(g, plan({ shown: [shownFix, { ...shownFix, loc: "locator('#a')" }, { ...shownFix, loc: "locator('#b')" }] }), '');
  assert.equal(g.results[0].suggestions.length, 2);
});

// ---- page objects, save responses, form fields, write-gated stops (Commotion-shaped sources) ----
const { _internal: { pageExpr, stopFix, matchRequest, candidateLeaves } } = require('../../lib/suggest');
const tmpSuite = files => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-suite-'));
  for (const [f, src] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), src); }
  return dir;
};
const ATTR_SPEC = `import { test, expect } from '../src/fixtures';
test('TC_JR_116: Edit attribute', async ({ pageManager }) => {
  const { journeyBuilderPage } = pageManager;
  const attrs = journeyBuilderPage.attributesPanel;
  await attrs.saveButton.click();
  await attrs.successToast.waitFor({ state: 'visible', timeout: TIMEOUTS.MEDIUM });
  await pageManager.page.reload();
  await expect(pageManager.page.getByRole('heading')).toBeVisible();
});
test('with page', async ({ page }) => {
  const savePayloadPromise = page.waitForResponse(
    (resp) => (resp.request().postData() ?? '').includes('JourneyBuilderUpdate') && resp.ok(),
    { timeout: TIMEOUTS.EXTENDED }
  );
  await journeyBuilderPage.saveJourney();
  const saveResponse = await savePayloadPromise;
});
test('page object only', async ({ tasksPage }) => {
  await tasksPage.add('x');
});
`;
const HELPER = `export async function retry() {
  if (!ok) {
    throw new Error(\`"\${name}" toggle did not reach on\`);
  }
}
`;

test('pageExpr: the page fixture, the expression the test uses, or the page object', () => {
  const dir = tmpSuite({ 'a.spec.ts': ATTR_SPEC });
  assert.equal(pageExpr({ file: 'a.spec.ts', line: 2 }, dir), 'pageManager.page');
  assert.equal(pageExpr({ file: 'a.spec.ts', line: 10 }, dir), 'page');
  assert.equal(pageExpr({ file: 'a.spec.ts', line: 18 }, dir), 'tasksPage.page');
  assert.equal(pageExpr({ file: 'missing.ts', line: 1 }, dir), 'page');
});

test('stopFix: a timed-out waitFor becomes an expect, options kept', () => {
  const dir = tmpSuite({ 'a.spec.ts': ATTR_SPEC });
  const f = stopFix({ at: 'a.spec.ts:6', kind: 'action', error: 'TimeoutError: proxy.waitFor: Timeout 10000ms exceeded.' }, dir);
  assert.equal(f.before, "await attrs.successToast.waitFor({ state: 'visible', timeout: TIMEOUTS.MEDIUM });");
  assert.equal(f.code, 'await expect(attrs.successToast).toBeVisible({ timeout: TIMEOUTS.MEDIUM });');
});

test('stopFix: waitFor states and bare waitFor', () => {
  const dir = tmpSuite({ 'b.ts': "  await row.waitFor({ state: 'hidden' });\n  await this.toast.waitFor();\n  await x.waitFor({ state: 'detached', timeout: 5000 });\n" });
  assert.equal(stopFix({ at: 'b.ts:1' }, dir).code, 'await expect(row).toBeHidden();');
  assert.equal(stopFix({ at: 'b.ts:2' }, dir).code, 'await expect(this.toast).toBeVisible();');
  assert.equal(stopFix({ at: 'b.ts:3' }, dir).code, 'await expect(x).not.toBeAttached({ timeout: 5000 });');
});

test('stopFix: a waitForResponse that only matches success loses ok() and gains an assertion', () => {
  const dir = tmpSuite({ 'a.spec.ts': ATTR_SPEC });
  const f = stopFix({ at: 'a.spec.ts:11', kind: 'action', error: 'TimeoutError: page.waitForResponse: Timeout 30000ms exceeded' }, dir);
  assert.equal(f.at, 'a.spec.ts:12');
  assert.equal(f.before, "(resp) => (resp.request().postData() ?? '').includes('JourneyBuilderUpdate') && resp.ok(),");
  assert.equal(f.code.split('\n')[0], "(resp) => (resp.request().postData() ?? '').includes('JourneyBuilderUpdate'),");
  assert.equal(f.code.split('\n').pop(), 'expect(saveResponse.ok()).toBe(true);');
});

test('stopFix: a page-object frame is used when the first frame has nothing to rewrite', () => {
  const dir = tmpSuite({ 'a.spec.ts': ATTR_SPEC, 'src/pages/p.ts': 'class P {\n  async save() {\n    await this.successToast.waitFor({ timeout: 15000 });\n  }\n}\n' });
  const f = stopFix({ at: 'a.spec.ts:5', frames: ['src/pages/p.ts:3', 'a.spec.ts:5'] }, dir);
  assert.equal(f.at, 'src/pages/p.ts:3');
  assert.equal(f.code, 'await expect(this.successToast).toBeVisible({ timeout: 15000 });');
});

test('stopFix: a plain Error from a helper is pointed at, with no code', () => {
  const dir = tmpSuite({ 'src/utils/retry.ts': HELPER });
  const f = stopFix({ at: 'src/utils/retry.ts:3', kind: 'action', error: 'Error: "simulation toggle" toggle did not reach on' }, dir);
  assert.equal(f.code, undefined);
  assert.match(f.why, /plain Error \("simulation toggle" toggle did not reach on\)/);
});

test('matchRequest: GraphQL by operation name, REST by path and method', () => {
  assert.equal(matchRequest('POST https://api.test/#JourneyAttributeCreate'), "(r.request().postData() ?? '').includes('JourneyAttributeCreate')");
  assert.equal(matchRequest('POST http://app.test/api/checkout'), "r.url().includes('/api/checkout') && r.request().method() === 'POST'");
});

test('candidateLeaves: a save response is the test data, first, without ids or timestamps', () => {
  const save = { key: 'POST https://api.test/#JourneyAttributeCreate', write: true,
    writeShape: require('../../lib/shared').shapeOf({ data: { journeyAttributeCreate: { id: '9f1c2b7e4a3d4e5f8a9b', name: 'Attr-1765', createdAt: '2026-12-05T09:00:00Z', type: 'Text' } } }) };
  const leaves = candidateLeaves([cart(), save], new Map());
  assert.equal(leaves[0].value, 'Attr-1765');
  assert.ok(leaves[0].created && leaves[0].saved);
  assert.ok(!leaves.some(l => l.value === '9f1c2b7e4a3d4e5f8a9b' || /^2026-/.test(l.value)));
});

test('fixInputs: a form field filled from the API is checked with toHaveValue', () => {
  const eps = [endpoint('GET', '/api/attr', { body: { name: 'Customer tier' } })];
  const shown = [{ t: 'Customer tier', loc: "getByLabel('Name', { exact: true })", self: true, field: true }];
  const f = fixInputs(eps, [], shown, usage(eps));
  assert.deepEqual([f.shown[0].loc, f.shown[0].to, f.shown[0].value], ["getByLabel('Name', { exact: true })", 'toHaveValue', 'Customer tier']);
});

test('suggest: write-gated gets the stop rewritten, with the test\'s page expression in snippets', () => {
  const dir = tmpSuite({ 'a.spec.ts': ATTR_SPEC });
  const r = { ...result('write-gated'), file: 'a.spec.ts', line: 2, stoppedAt: { at: 'a.spec.ts:6', kind: 'action', error: 'TimeoutError' } };
  suggest({ results: [r] }, plan({ shown: [{ ...shownFix, created: true }] }), dir);
  assert.equal(r.suggestions[0].kind, 'assert-not-wait');
  assert.equal(r.suggestions[1].code, "await expect(pageManager.page.locator('#total')).toHaveText('42.00');");
});

// ---- from the first Commotion run (run 54) ----
const { _internal: { stampVar } } = require('../../lib/suggest');
const shapeOf = require('../../lib/shared').shapeOf;
const gql = (op, body, { write = false, late = [] } = {}) => {
  const sh = shapeOf(body); for (const l of sh.leaves) if (late.includes(l.value)) l.late = true;
  return { key: `POST https://api.test/#${op}`, method: 'POST', url: 'https://api.test/', status: 200, count: 1, real: 1, write, ...(write ? { writeShape: sh, shape: null } : { shape: sh }) };
};

test('stampVar: the variable a Date.now() value was built from', () => {
  const dir = tmpSuite({ 'j.spec.ts': "test('t', async ({ pageManager }) => {\n  const originalName = `Attr-${Date.now()}`;\n  const updatedName = 'Updated-' + Date.now();\n});\n" });
  const r = { file: 'j.spec.ts', line: 1 };
  assert.equal(stampVar('Updated-1796486857024', r, dir), 'updatedName');
  assert.equal(stampVar('Attr-1796486857024', r, dir), 'originalName');
  assert.equal(stampVar('Other-1796486857024', r, dir), undefined);
  assert.equal(stampVar('Sentiment', r, dir), null);
});

test('fixInputs: the creator of a row counts only on an exact match', () => {
  const eps = [gql('JourneyAttributeGetV2', { data: { content: [{ name: 'Audience Id', createdByUser: { fullName: 'Ashwin k' } }] } })];
  const partial = fixInputs(eps, [{ t: 'Name Type Created By Audience Id Ashwin k', m: 'toBeVisible', loc: "getByRole('grid')", at: 'j.spec.ts:21' }], [], usage(eps));
  assert.equal(partial.upgrades[0].value, 'Audience Id');
  const exact = fixInputs(eps, [{ t: 'Ashwin k', m: 'toBeVisible', loc: "getByRole('cell')", at: 'j.spec.ts:144' }], [], usage(eps));
  assert.equal(exact.upgrades[0].value, 'Ashwin k');
});

test('fixInputs: labels from config and dropdown operations are not test data', () => {
  const eps = [gql('ChatbotDropdownConfigGet', { data: { scopes: [{ description: 'Global' }] } }), gql('ChatbotAttributeGetV2', { data: { content: [{ name: 'User name' }] } })];
  const shown = [{ t: 'Global', loc: "getByRole('grid')", self: false }, { t: 'User name', loc: "getByRole('grid')", self: false }];
  assert.deepEqual(fixInputs(eps, [], shown, usage(eps)).shown.map(s => s.value), ['User name']);
});

test('candidateLeaves: a save that returns an existing row did not create it', () => {
  const eps = [gql('EvalMetricGet', { data: { content: [{ name: 'Sentiment' }] } }),
    gql('EvalMetricUpdate', { data: { evalMetricUpdate: { name: 'Sentiment', enumValues: ['POSITIVE'] } } }, { write: true })];
  const leaves = candidateLeaves(eps, usage(eps));
  assert.ok(!leaves.some(l => l.created));
  assert.ok(!leaves.some(l => l.value === 'POSITIVE'), 'enum values in a save response are not the record');
});

test('suggest: a stamped value uses the variable; a locator built from it gets no value check', () => {
  const dir = tmpSuite({ 'j.spec.ts': [
    "test('TC_JR_122', async ({ pageManager }) => {",
    '  const attr1 = `Popup1-${Date.now()}`;',
    '  const updatedName = `Updated-${Date.now()}`;',
    '  await expect(attrs.getAttributeRow(attr1)).toBeVisible();',
    '  await expect(attrs.table).toBeVisible();',
    '});', ''].join('\n') });
  const r = { ...result('write-gated'), file: 'j.spec.ts', line: 1 };
  const up = (at, value) => ({ at, loc: 'x', from: 'toBeVisible', to: 'toContainText', value, endpoint: 'POST https://api.test/#JourneyAttributeCreate', path: ['data', 'name'] });
  suggest({ results: [r] }, plan({ upgrades: [up('j.spec.ts:4', 'Popup1-1796486871330'), up('j.spec.ts:5', 'Updated-1796486857024')] }), dir);
  assert.equal(r.suggestions.length, 1);
  assert.equal(r.suggestions[0].code, 'await expect(attrs.table).toContainText(updatedName);');
});

test('stopFix: a plain Error names the caller outside the helper file', () => {
  const dir = tmpSuite({ 'src/utils/retry.ts': HELPER });
  const f = stopFix({ at: 'src/utils/retry.ts:3', frames: ['src/utils/retry.ts:3', 'src/utils/retry.ts:1', 'src/pages/base-page.ts:2136'], kind: 'action', error: 'Error: x' }, dir);
  assert.match(f.why, /called from src\/pages\/base-page\.ts:2136/);
});

test('suggest: no check for a value an assertion already looks its element up by', () => {
  const r = result('write-gated');
  const p = plan({ shown: [{ ...shownFix, value: 'Popup1-1796486871330', created: true }], lookups: ["getByRole('row').filter({ hasText: 'Popup1-1796486871330' })"] });
  suggest({ results: [r] }, p, '');
  assert.equal(r.suggestions, undefined);
});

test('fixInputs: the signed-in user read through a GraphQL profile operation is not test data', () => {
  const eps = [gql('UserProfileGet', { data: { userProfileGet: { fullName: 'Ashwin k' } } }), gql('JourneyAttributeGetV2', { data: { content: [{ name: 'Audience Id' }] } })];
  const shown = [{ t: 'Ashwin k', loc: "getByRole('grid')", self: false }, { t: 'Audience Id', loc: "getByRole('grid')", self: false }];
  assert.deepEqual(fixInputs(eps, [], shown, usage(eps)).shown.map(s => s.value), ['Audience Id']);
});

test('stopFix: a multi-line predicate with ok() on its own line (Commotion armPersistWait)', () => {
  const dir = tmpSuite({ 'src/pages/base-page.ts': [
    '  async armPersistWait(names: string[]) {',
    '    const responsePromise = this.page.waitForResponse(',
    '      (resp) =>',
    "        resp.request().method() === 'POST' &&",
    "        names.some((name) => (resp.request().postData() ?? '').includes(name)) &&",
    '        resp.ok(),',
    '      { timeout: TIMEOUTS.EXTENDED }',
    '    );',
    '    try {',
    '      const resp = await responsePromise;',
    '      return resp;',
    '    } catch {}',
    '  }', ''].join('\n') });
  const f = stopFix({ at: 'src/pages/base-page.ts:2', kind: 'action', error: 'TimeoutError: page.waitForResponse: Timeout 60000ms exceeded' }, dir);
  assert.equal(f.at, 'src/pages/base-page.ts:5');
  assert.equal(f.before.split('\n')[1], 'resp.ok(),');
  assert.equal(f.code.split('\n')[0], "names.some((name) => (resp.request().postData() ?? '').includes(name)),");
  assert.equal(f.code.split('\n').pop(), 'expect(resp.ok()).toBe(true);');
});

// ---- checkbox persistence, count checks, row handles ----
const tasksList = () => endpoint('GET', '/api/tasks', { body: { tasks: [{ title: 'Write report', done: false }, { title: 'Review PR', done: true }, { title: 'Plan sprint', done: false }] } });

test('fixInputs: a repeated test id whose rows show a response list is a data list', () => {
  const eps = [tasksList()];
  const shown = [{ list: true, loc: "getByTestId('task-row')", v: 'task-row', n: 3, rows: ['Write report\thigh\tOpen', 'Review PR\tlow\tDone', 'Plan sprint\tmedium\tOpen'] },
    { list: true, loc: "getByTestId('nav-item')", v: 'nav-item', n: 4, rows: ['Home', 'Tasks', 'Settings', 'Help'] }];
  const f = fixInputs(eps, [], shown, usage(eps));
  assert.deepEqual(f.lists, [{ loc: "getByTestId('task-row')", n: 3, endpoint: eps[0].key, path: ['tasks'] }]);
});

test('suggest: a test that can pass on an empty list gets a count check, unless it counts already', () => {
  const fixes = { lists: [{ loc: "getByTestId('task-row')", n: 3, endpoint: 'GET http://app.test/api/tasks', path: ['tasks'] }] };
  const p = plan(fixes, [{ op: 'blackout' }, { op: 'empty-list', endpoint: 'GET http://app.test/api/tasks', path: ['tasks'] }]);
  p.info[KEY].mainList = { endpoint: 'GET http://app.test/api/tasks', path: ['tasks'] };
  const r0 = result('unproven'); suggest({ results: [r0] }, p, '');
  assert.equal(r0.suggestions, undefined, 'an empty-list run was planned, but it failed the test');
  const r = result('unproven', { emptyListSurvived: true }); suggest({ results: [r] }, p, '');
  assert.equal(r.suggestions[0].code, "await expect(page.getByTestId('task-row')).not.toHaveCount(0);");
  assert.match(r.suggestions[0].why, /showed 3 rows of `tasks` in GET \/api\/tasks/);
  p.info[KEY].expects = ['toHaveCount'];
  const r2 = result('unproven', { emptyListSurvived: true }); suggest({ results: [r2] }, p, '');
  assert.equal(r2.suggestions, undefined);
});

test('suggest: a checkbox test whose save failed unnoticed reloads and checks again', () => {
  const dir = tmpSuite({ 't.spec.ts': [
    "test('toggle done', async ({ tasksPage }) => {",
    "  const box = tasksPage.rows.filter({ hasText: 'Plan sprint' }).getByRole('checkbox');",
    '  await box.check();',
    '  await expect(box).toBeChecked();',
    '});', ''].join('\n') });
  const r = { ...result('weak', { ownWriteSurvived: 'PATCH http://app.test/api/tasks/:id' }), file: 't.spec.ts', line: 1 };
  const p = plan({ states: [{ at: 't.spec.ts:4', m: 'toBeChecked' }] }); p.info[KEY].expects = ['toBeChecked'];
  suggest({ results: [r] }, p, dir);
  assert.equal(r.suggestions[0].kind, 'check-persists');
  assert.equal(r.suggestions[0].code, 'await tasksPage.page.reload();\nawait expect(box).toBeChecked();');
  assert.equal(r.suggestions[1].kind, 'check-write');
});

test('suggest: a browser-only checkbox test (no save) gets no persistence check', () => {
  const r = result('unproven');
  const p = plan({ states: [{ at: 'a.spec.ts:4', m: 'toBeChecked' }] }); p.info[KEY].expects = ['toBeChecked'];
  suggest({ results: [r] }, p, '');
  assert.equal(r.suggestions, undefined);
});

test('fixInputs: a value shown in a row is found through the row, never by itself', () => {
  const eps = [tasksList()];
  const shown = [{ t: 'Write report', loc: "getByRole('row').filter({ hasText: 'high' })", self: false },
    { t: 'Plan sprint', loc: "getByRole('row').filter({ hasText: 'Plan sprint' })", self: false }];
  const f = fixInputs(eps, [], shown, usage(eps));
  assert.deepEqual(f.shown.map(s => [s.loc, s.value]), [["getByRole('row').filter({ hasText: 'high' })", 'Write report']]);
});

test('locArg: a row named by a stamped value uses the test variable, or the suggestion is dropped', () => {
  const { _internal: { locArg } } = require('../../lib/suggest');
  const dir = tmpSuite({ 'c.spec.ts': "test('t', async ({ pageManager }) => {\n  const contextName = `context_${Date.now()}_${rand()}`;\n});\n" });
  const r = { file: 'c.spec.ts', line: 1 };
  assert.equal(locArg("getByRole('row').filter({ hasText: 'context_1796521629158_02i09o' })", r, dir), "getByRole('row').filter({ hasText: contextName })");
  assert.equal(locArg("getByRole('row').filter({ hasText: 'bot_1796521629739_99swli' })", r, dir), null);
  assert.equal(locArg("getByRole('row').filter({ hasText: 'User name' })", r, dir), "getByRole('row').filter({ hasText: 'User name' })");
});

test('locArg: a locator with a line break in its text is dropped', () => {
  const { _internal: { locArg } } = require('../../lib/suggest');
  assert.equal(locArg("getByRole('row').filter({ hasText: 'Tool Call Success (In %)\nAccuracy' })", { file: 'x', line: 1 }, '/nonexistent'), null);
});

test('stopFix: a click that hung on a success-only toast gets an assertion before it (bulletproof-react)', () => {
  const dir = tmpSuite({ 'profile.spec.ts': [
    "test('profile', async ({ page }) => {",
    "  await page.getByRole('button', { name: 'Submit' }).click();",
    '  await page',
    "    .getByLabel('Profile Updated')",
    "    .getByRole('button', { name: 'Close' })",
    '    .click();',
    "  await expect(page.getByText('My bio')).toBeVisible();",
    '});', ''].join('\n') });
  const f = stopFix({ at: 'profile.spec.ts:6', kind: 'action', error: 'Error: locator.click: Test ended.' }, dir);
  assert.equal(f.at, 'profile.spec.ts:3');
  assert.equal(f.edits[0].text, "await expect(page.getByLabel('Profile Updated').getByRole('button', { name: 'Close' })).toBeVisible();");
  const { fixAll } = require('../../lib/fix');
  fixAll([{ title: 'profile', file: 'profile.spec.ts', suggestions: [{ kind: 'assert-not-wait', why: f.why, edits: f.edits }] }], dir);
  const out = fs.readFileSync(path.join(dir, 'profile.spec.ts'), 'utf8').split('\n');
  assert.equal(out[2], "  await expect(page.getByLabel('Profile Updated').getByRole('button', { name: 'Close' })).toBeVisible();");
  assert.equal(out[3], '  await page');
});

// ---- from the n8n run (credentials folder) ----
test('valueVar: the variable a value is built in, by its literal prefix (nanoid, not only Date.now())', () => {
  const { _internal: { valueVar } } = require('../../lib/suggest');
  const dir = tmpSuite({ 'n.spec.ts': [
    "const shared = `Shared folder ${nanoid()}`;",
    "test('t', async ({ n8n }) => {",
    "  const credentialName = `My awesome Notion account ${nanoid()}`;",
    "  const short = `My ${nanoid()}`;",
    "  const old = 'Updated-' + Date.now();",
    '});', ''].join('\n') });
  const r = { file: 'n.spec.ts', line: 2 };
  assert.equal(valueVar('My awesome Notion account V1StGXR8_Z5jdHi6B', r, dir), 'credentialName', 'longest prefix wins');
  assert.equal(valueVar('Updated-1796486857024', r, dir), 'old');
  assert.equal(valueVar('Shared folder abc123', r, dir), 'shared', 'a file-level variable when the body has none');
  assert.equal(valueVar('Test Project 27q1B2e9', r, dir), null);
});

test('fixInputs: a value only one baseline run showed is marked as varying; a stable one is not', () => {
  const eps = [endpoint('GET', '/rest/projects/abc', { body: { data: { name: 'Test Project 27q1B2e9', owner: 'Personal space' } } })];
  const shown = [{ t: 'Test Project 27q1B2e9', loc: "getByTestId('project-name')", self: true },
    { t: 'Personal space', loc: "getByTestId('project-owner')", self: true }];
  const corpora = ['Test Project 27q1B2e9\nPersonal space', 'Test Project 9xQ0aa1M\nPersonal space'];
  const f = fixInputs(eps, [], shown, usage(eps), corpora);
  const by = Object.fromEntries(f.shown.map(s => [s.value, !!s.varies]));
  assert.deepEqual(by, { 'Test Project 27q1B2e9': true, 'Personal space': false });
});

test('fixInputs: a test id that no run showed as text does not count as varying', () => {
  const eps = [endpoint('GET', '/rest/projects/abc', { body: { data: { name: 'Personal space' } } })];
  const f = fixInputs(eps, [], [{ t: 'Personal space', loc: "getByTestId('project-owner')", self: true }], usage(eps), ['Personal space', 'Personal space']);
  assert.equal(f.shown.length, 1);
  assert.ok(!f.shown[0].varies);
});

test('fixInputs: an element found by a varying text is never the place to check another value', () => {
  const eps = [endpoint('GET', '/api/rows', { body: { rows: [{ name: 'Row ab12cd34', status: 'Ready to ship' }] } })];
  const shown = [{ t: 'Row ab12cd34 Ready to ship', loc: "getByRole('row').filter({ hasText: 'Row ab12cd34' })" }];
  const f = fixInputs(eps, [], shown, usage(eps), ['Row ab12cd34 Ready to ship', 'Row zz98yy76 Ready to ship']);
  assert.equal(f, null);
});

test('suggest: a varying value is checked through the test variable, or not suggested at all', () => {
  const dir = tmpSuite({ 'a.spec.ts': "test('t', async ({ page }) => {\n  const name = `My awesome Notion account ${nanoid()}`;\n});\n" });
  const mk = value => ({ loc: "getByTestId('credential-name')", to: 'toHaveText', value, varies: true, endpoint: 'GET http://app.test/rest/credentials', path: ['data', '*', 'name'] });
  const r1 = result('no data check');
  suggest({ results: [r1] }, plan({ shown: [mk('My awesome Notion account V1StGXR8')] }), dir);
  assert.equal(r1.suggestions[0].code, "await expect(page.getByTestId('credential-name')).toHaveText(name);");
  const r2 = result('no data check');
  suggest({ results: [r2] }, plan({ shown: [mk('Test Project 27q1B2e9')] }), dir);
  assert.equal(r2.suggestions, undefined, 'made by a helper: no literal, no variable, no suggestion');
});

test('candidateLeaves: licence, roles, types, versions and static .json are config; a value the test made there still counts', () => {
  const { _internal: { candidateLeaves } } = require('../../lib/suggest');
  const eps = [
    endpoint('GET', '/rest/license', { body: { data: { license: { planName: 'Enterprise' } } } }),
    endpoint('GET', '/rest/roles', { body: { data: { credential: [{ roleType: 'credential', displayName: 'Credential Owner' }, { displayName: 'Auditor role 42' }] } }, late: ['Auditor role 42'] }),
    endpoint('GET', '/types/credentials.json', { body: [{ displayName: 'Allowed HTTP Request Domains' }] }),
    endpoint('GET', '/api/versions/2.50.7', { body: { name: 'Release notes' } }),
    endpoint('GET', '/rest/workflows', { body: { data: [{ name: 'My workflow' }] } }),
  ];
  const shell = Object.fromEntries(candidateLeaves(eps, usage(eps)).map(l => [l.value, !!l.shell]));
  assert.deepEqual(shell, { 'Enterprise': true, 'credential': true, 'Credential Owner': true, 'Auditor role 42': false,
    'Allowed HTTP Request Domains': true, 'Release notes': true, 'My workflow': false });
});

test('fixInputs: a lone lowercase word matches only the whole text, never inside a sentence', () => {
  const eps = [endpoint('GET', '/api/items', { body: { items: [{ kind: 'credential', title: 'Weekly report' }] } })];
  const asserted = [{ t: 'Problem creating credential', m: 'toBeVisible', loc: "getByTestId('toast')", at: 'a.spec.ts:5' },
    { t: 'credential', m: 'toBeVisible', loc: "getByTestId('kind')", at: 'a.spec.ts:6' }];
  const f = fixInputs(eps, asserted, [], usage(eps));
  assert.deepEqual(f.upgrades.map(u => [u.at, u.to, u.value]), [['a.spec.ts:6', 'toHaveText', 'credential']]);
});

test('stopFix: a Playwright call that threw because the page closed is not a helper\'s plain Error', () => {
  const dir = tmpSuite({ 'o.spec.ts': [
    "test('oauth', async ({ n8n }) => {",
    "  const popup = await popupPromise;",
    '  const authRequest = await popup.waitForRequest(/accounts\\.google\\.com/);',
    '});', ''].join('\n') });
  assert.equal(stopFix({ at: 'o.spec.ts:3', kind: 'action', error: 'Error: page.waitForRequest: Target page, context or browser has been closed' }, dir), null);
  const helper = tmpSuite({ 'h.ts': "export async function retry() {\n  throw new Error('Toggle never settled');\n}\n" });
  assert.ok(stopFix({ at: 'h.ts:2', kind: 'action', error: 'Error: Toggle never settled' }, helper).why.includes('plain Error'));
});

test('randomToken: generated ids, not words, codes or camelCase names', () => {
  const { _internal: { randomToken } } = require('../../lib/suggest');
  for (const v of ['My awesome Notion account 1CNIcaZgPDGl2XVfos9Zg', 'node-credentials-select-item-FlzRv7roHerTNDDV', 'qBV0y5XmO4wIu9P4'])
    assert.equal(randomToken(v), true, v);
  for (const v of ['userProfileSection2', 'INV2024001', 'Weekly report', 'Updated-1796486857024', 'getUserData2'])
    assert.equal(randomToken(v), false, v);
});

test('fixInputs: leftover data from another test (a generated id in both runs) is not suggested by literal; nor is an element whose test id holds one', () => {
  const eps = [endpoint('GET', '/rest/credentials/for-workflow', { body: { data: [{ name: 'My awesome Notion account 1CNIcaZgPDGl2XVfos9Zg' }, { name: 'Team Slack account' }] } })];
  const shown = [{ t: 'My awesome Notion account 1CNIcaZgPDGl2XVfos9Zg', loc: "getByTestId('credential-name')", self: true },
    { t: 'Team Slack account', loc: "getByTestId('node-credentials-select-item-FlzRv7roHerTNDDV')", self: true }];
  const both = 'My awesome Notion account 1CNIcaZgPDGl2XVfos9Zg\nTeam Slack account';
  const f = fixInputs(eps, [], shown, usage(eps), [both, both]);
  assert.deepEqual(f.shown.map(s => [s.value, !!s.varies]), [['My awesome Notion account 1CNIcaZgPDGl2XVfos9Zg', true]]);
});

test('fixInputs: role names and config text are never put into a value check', () => {
  const eps = [endpoint('GET', '/rest/projects/abc', { body: { data: { implicitMembers: [{ globalRole: { displayName: 'Owner' } }] } } }),
    endpoint('GET', '/rest/license', { body: { data: { planName: 'Enterprise' } } })];
  const asserted = [{ t: 'Share with Owner', m: 'toBeVisible', loc: "getByTestId('modal')", at: 'a.spec.ts:4' },
    { t: 'Enterprise plan', m: 'toBeVisible', loc: "getByTestId('badge')", at: 'a.spec.ts:5' }];
  assert.equal(fixInputs(eps, asserted, [], usage(eps)), null);
});

test('pageExpr: a test that never names its page reaches it the way its fixture does elsewhere (n8n.page)', () => {
  const dir = tmpSuite({
    'e2e/a.spec.ts': "test('a', async ({\n  n8n,\n  api,\n}) => {\n  await n8n.navigate.toWorkflow('x');\n});\n",
    'e2e/b.spec.ts': "test('b', async ({ n8n }) => {\n  await n8n.page.goto('/');\n  await expect(n8n.page.getByTestId('x')).toBeVisible();\n});\n",
    'e2e/c.spec.ts': "test('c', async ({ api }) => {\n  await api.createUser();\n});\n" });
  assert.equal(pageExpr({ file: 'e2e/a.spec.ts', line: 1 }, dir), 'n8n.page');
  assert.equal(pageExpr({ file: 'e2e/c.spec.ts', line: 1 }, dir), 'page', 'nothing to go on');
});
