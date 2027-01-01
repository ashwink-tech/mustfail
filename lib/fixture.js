'use strict';
// Fixtures added to the user's `test`. Off unless MUSTFAIL_MODE is set.
//   baseline: record each test's API traffic and a sample of each JSON response's shape
//   fault:    apply the fault the plan assigns to this test and repeat index
//   prove:    change nothing; note which addresses the test used (visited.js)
const fs = require('fs');
const { pageErrorLine, pagePath, endpointKey, isWrite, isSignIn, setCorrections, isTelemetryUrl, shapeOf, mergeShapes, addFields, fieldsToJson, hasFixedFields, testKey, isIdName, namesRecord, nobodys, wrongShift } = require('./shared');
const { longLists, addFarRows, saveFinder } = require('./responses');

const api = require('./api-calls');
const sent = require('./sent');
const { visitor } = require('./visited');

const MODE = process.env.MUSTFAIL_MODE || 'off';
if (process.env.MUSTFAIL_CORRECTIONS) setCorrections(JSON.parse(process.env.MUSTFAIL_CORRECTIONS));
let planCache;
function plan() {
  if (planCache === undefined) {
    planCache = MODE === 'fault' ? JSON.parse(fs.readFileSync(process.env.MUSTFAIL_PLAN, 'utf8')) : null;
  }
  return planCache;
}
function faultFor(testInfo) {
  const entry = plan()?.tests[testKey(testInfo.project.name, testInfo.titlePath)];
  return entry ? (entry.faults[testInfo.repeatEachIndex] || undefined) : undefined;
}
function isSetupProject(testInfo) {
  return (plan()?.setupProjects || []).includes(testInfo.project.name);
}
// Text checked by each passing locator assertion, keyed by test (baseline only).
const asserted = new WeakMap();
function recordAsserted(testInfo, texts, matcher, kind, where) {
  if (!testInfo) return;
  const list = asserted.get(testInfo) || [];
  const w = where && (where.loc || where.at) ? { ...(where.loc ? { loc: where.loc } : {}), ...(where.at ? { at: where.at } : {}) } : {};
  for (const t of texts) if (t && list.length < 300) list.push({ t: String(t).slice(0, 2000), m: matcher || '', ...(kind ? { k: kind } : {}), ...w });
  asserted.set(testInfo, list);
}

// Short texts the page shows when a test body ends (baseline only), each with a stable locator for its
// element when there is one. Fix suggestions point at these: "the page showed 42.00 in #total".
const shown = new WeakMap();
const MAX_SHOWN = 300;
/* istanbul ignore next: runs in the browser */
function scanPage(testIdAttr) {
  const out = [];
  const count = sel => { try { return document.querySelectorAll(sel).length; } catch { return 0; } };
  const attrSel = (a, v) => `[${a}="${CSS.escape(v)}"]`;
  // Ids built by frameworks (":r1:", "ember123", "mui-4821") change between builds: not a handle.
  const goodId = id => !!id && /^[A-Za-z][\w-]*$/.test(id) && !/\d{3,}/.test(id) && count('#' + CSS.escape(id)) === 1;
  const handle = el => {
    const tid = el.getAttribute(testIdAttr);
    if (tid && count(attrSel(testIdAttr, tid)) === 1) return { by: 'testid', v: tid };
    if (goodId(el.id)) return { by: 'id', v: el.id };
    return null;
  };
  // A container Playwright can find by role: named (aria-label), or the only one of its role on the page.
  const ROLE_OF = { TABLE: 'table', UL: 'list', OL: 'list', DIALOG: 'dialog' };
  const ROLE_SEL = { table: 'table,[role="table"]', grid: '[role="grid"]', list: 'ul,ol,[role="list"]', dialog: 'dialog,[role="dialog"]',
    listbox: '[role="listbox"]', region: '[role="region"]', tabpanel: '[role="tabpanel"]', form: '[role="form"]',
    alert: '[role="alert"]', status: '[role="status"]' };
  const nameOf = el => {
    const l = el.getAttribute('aria-label'); if (l && l.trim()) return l.trim();
    const by = el.getAttribute('aria-labelledby');
    if (by) { const t = by.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ').trim(); if (t) return t; }
    return '';
  };
  const roleHandle = el => {
    const role = el.getAttribute('role') || ROLE_OF[el.tagName];
    if (!role || !ROLE_SEL[role]) return null;
    const name = nameOf(el);
    if (name && name.length <= 60) {
      const same = [...document.querySelectorAll(ROLE_SEL[role])].filter(x => nameOf(x) === name).length;
      if (same === 1) return { by: 'role', v: role, name };
    }
    if (count(ROLE_SEL[role]) === 1 && role !== 'region' && role !== 'form') return { by: 'role', v: role };
    return null;
  };
  const visible = el => !!(el.getClientRects && el.getClientRects().length);
  // A table cell with no handle of its own: its row, found by a cell text that no other row on the page
  // contains (the row's name). Playwright: getByRole('row').filter({ hasText: name }).
  const ROW_SEL = 'tr,[role="row"]';
  const rowHandle = (el, text) => {
    let row = el, d = 0;
    while (row && row !== document.body && d <= 6 && !row.matches(ROW_SEL)) { row = row.parentElement; d++; }
    if (!row || row === document.body || !row.matches(ROW_SEL)) return null;
    // The row's name: its first cell with text. A value in that cell is the name itself; finding the row
    // by it and checking it again would prove nothing, so it gets no row handle.
    const rows = [...document.querySelectorAll(ROW_SEL)];
    const cells = [...row.querySelectorAll('td,th,[role="cell"],[role="gridcell"],[role="rowheader"]')];
    const first = cells.find(c => (c.innerText || '').trim());
    // A cell can hold more than one line (a name with its category under it): the name is the first line.
    const name = first ? first.innerText.trim().split('\n')[0].trim() : '';
    if (!name || name.length < 2 || name.length > 60 || name === text || first.contains(el)) return null;
    return rows.filter(r => (r.innerText || '').includes(name)).length === 1 ? { by: 'row', v: name } : null;
  };
  // For text that has no handle at all: tags and roles of the element and three ancestors, to measure
  // what kinds of markup still go unnamed (a.k.a. the next locator to support).
  const trail = el => {
    const parts = [];
    for (let e = el, i = 0; e && e !== document.body && i < 4; e = e.parentElement, i++) {
      const r = e.getAttribute('role');
      parts.push(e.tagName.toLowerCase() + (r ? `[${r}]` : ''));
    }
    return parts.join('<');
  };
  // Form fields: the value an edit form was filled with, found by label, placeholder or handle.
  for (const el of document.body ? document.body.querySelectorAll('input,textarea') : []) {
    if (out.length >= 300) break;
    if (!visible(el) || /^(password|hidden|checkbox|radio|file|submit|button)$/i.test(el.type || '')) continue;
    const t = String(el.value || '').trim();
    if (!t || t.length > 80) continue;
    let h = handle(el);
    if (!h) {
      const labelOf = f => nameOf(f) || (f.labels && f.labels[0] ? f.labels[0].innerText.trim() : '');
      const label = labelOf(el);
      // getByLabel is strict and counts hidden fields too: the label must name this field alone.
      const sameLabel = label ? [...document.querySelectorAll('input,textarea,select')].filter(f => labelOf(f) === label).length : 0;
      if (label && label.length <= 60 && sameLabel === 1) h = { by: 'label', v: label };
      else if (el.placeholder && count(attrSel('placeholder', el.placeholder)) === 1) h = { by: 'placeholder', v: el.placeholder };
    }
    if (h) out.push({ t, field: true, by: h.by, v: h.v, self: true });
  }
  for (const el of document.body ? document.body.querySelectorAll('*') : []) {
    if (out.length >= 300) break;
    if (el.children.length || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION|INPUT|TEXTAREA)$/.test(el.tagName) || !visible(el)) continue;
    const t = (el.innerText || el.textContent || '').trim();
    if (!t || t.length > 80) continue;
    let e = el, depth = 0, h = null;
    while (e && e !== document.body && depth <= 3) { h = handle(e); if (h) break; e = e.parentElement; depth++; }
    if (!h) { const r = rowHandle(el, t); if (r) { h = r; depth = 1; } }
    if (!h) { e = el; depth = 0; while (e && e !== document.body && depth <= 10) { h = roleHandle(e); if (h) break; e = e.parentElement; depth++; } }
    out.push({ t, ...(h ? { by: h.by, v: h.v, ...(h.name ? { name: h.name } : {}), self: depth === 0 } : { a: trail(el) }) });
  }
  // Data lists: an element test id that repeats (one per row), with a few rows' text, so a test that
  // passes on an empty list can be told to check the count.
  const seenIds = new Map();
  for (const el of document.body ? document.body.querySelectorAll(`[${testIdAttr}]`) : []) {
    const v = el.getAttribute(testIdAttr); if (!v || !visible(el)) continue;
    const g = seenIds.get(v) || []; g.push(el); seenIds.set(v, g);
  }
  let lists = 0;
  for (const [v, els] of seenIds) {
    if (els.length < 2 || els.length > 500 || lists >= 10) continue;
    lists++;
    out.push({ list: true, by: 'testid', v, n: els.length, rows: els.slice(0, 5).map(x => (x.innerText || '').trim().slice(0, 160)) });
  }
  return out;
}
const quote = v => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
// The browser contexts each test's pages live in, so the scan finds the page even when the test reaches it
// through a page object fixture and never names `page`.
const contexts = new WeakMap();
function openPages(testInfo) {
  const pages = [];
  for (const c of contexts.get(testInfo) || []) { try { pages.push(...c.pages().filter(p => !p.isClosed())); } catch {} }
  return pages;
}
// The browser reports an error a moment after the page throws it, so a test that ends right then would hide it: missed in
// a fault run, or missed in the baseline and later put down to a fault. One turn of the page's own queue lets it arrive.
// A message and not a timer, which the test may have faked. A page that cannot answer (an open dialog) is not waited for.
const SETTLE_MS = 500;
async function settlePages(testInfo) {
  const turn = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
  let timer;
  const limit = new Promise(r => { timer = setTimeout(r, SETTLE_MS); });
  await Promise.race([Promise.all(openPages(testInfo).map(p => p.evaluate(turn).catch(() => {}))), limit]);
  clearTimeout(timer);
}
// A test can end before the page shows its data: it checks a fixed heading, and the API answers a moment later. Nothing
// it showed then could be suggested as a check. So once the test's own record is closed (markBodyDone), give the calls
// still open a moment, then read the page again. What arrives now is kept apart, for fix suggestions only: the test never
// saw it, so plan and grade must not either.
const LATE_MS = 2000;
// After an answer the page still has to draw it, or to ask for more.
const QUIET_MS = 100;
// The timers as they were before any test could fake them: a wait that never ends would hang the test.
const { setTimeout: later, performance: clock } = globalThis;
const now = clock.now.bind(clock);
// Calls that outlasted a wait in this worker (long polling, a stream): not waited for again, or every test would pay.
const neverDone = new Set();
const catchUps = new WeakMap();
async function recordLate(testInfo) {
  const catchUp = testInfo && catchUps.get(testInfo);
  if (!catchUp || !openPages(testInfo).length || !await catchUp()) return;
  // The page as it ends up replaces what it showed on the way there ("Loading", an empty list).
  const before = shown.get(testInfo);
  shown.delete(testInfo);
  await recordShown(testInfo);
  if (!(shown.get(testInfo) || []).length && before) shown.set(testInfo, before);
}
async function recordShown(testInfo) {
  if (!testInfo || MODE !== 'baseline') return;
  const attr = (testInfo.project && testInfo.project.use && testInfo.project.use.testIdAttribute) || 'data-testid';
  const list = shown.get(testInfo) || [];
  for (const page of openPages(testInfo)) {
    if (page.isClosed()) continue; // closed while an earlier one was read
    let items = [];
    try { items = await Promise.race([page.evaluate(scanPage, attr), new Promise(r => setTimeout(() => r([]), 2000))]); } catch { items = []; }
    for (const i of items || []) {
      if (list.length >= MAX_SHOWN) break;
      if (i.list) {
        if (!list.some(x => x.list && x.v === i.v)) list.push({ list: true, loc: `getByTestId(${quote(i.v)})`, v: i.v, n: i.n, rows: i.rows });
        continue;
      }
      const loc = i.by === 'testid' ? `getByTestId(${quote(i.v)})` : i.by === 'id' ? `locator(${quote('#' + i.v)})`
        : i.by === 'label' ? `getByLabel(${quote(i.v)}, { exact: true })` : i.by === 'placeholder' ? `getByPlaceholder(${quote(i.v)}, { exact: true })`
        : i.by === 'role' ? `getByRole(${quote(i.v)}${i.name ? `, { name: ${quote(i.name)} }` : ''})`
        : i.by === 'row' ? `getByRole('row').filter({ hasText: ${quote(i.v)} })` : undefined;
      if (list.some(x => x.t === i.t && x.loc === loc)) continue;
      list.push({ t: String(i.t).slice(0, 80), ...(loc ? { loc, self: !!i.self } : {}), ...(i.field ? { field: true } : {}), ...(!loc && i.a ? { a: i.a } : {}) });
    }
  }
  shown.set(testInfo, list);
}

// Bodies of the write requests each test's page sent (baseline only), so an assertion on what was sent
// can be told apart from one on what came back.
const sentBodies = new WeakMap();
function sentMatch(testInfo, actual) {
  const list = (testInfo && sentBodies.get(testInfo)) || [];
  if (!list.length || actual == null) return null;
  if (typeof actual === 'string') {
    if (actual.length < 4) return null;
    const whole = list.find(b => b.body === actual);
    if (whole) return { key: whole.key, whole: true };
    const part = actual.length >= 8 && list.find(b => b.body.includes(actual));
    return part ? { key: part.key, whole: false } : null;
  }
  if (typeof actual === 'object') {
    let text; try { text = JSON.stringify(actual); } catch { return null; }
    if (!text || text.length < 8) return null;
    const hit = list.find(b => b.body === text || b.body.includes(text) || (b.json && (JSON.stringify(b.json) === text || JSON.stringify(b.json.variables) === text)));
    return hit ? { key: hit.key, whole: true } : null;
  }
  return null;
}

// Tests whose body has finished. From then on (afterEach hooks, fixture teardown: where cleanup
// runs) no fault applies and nothing is recorded, so a cleanup that deletes through the UI still works.
const bodyDone = new WeakSet();
const bodyStarted = new WeakSet();
function markBodyDone(testInfo) { if (testInfo) bodyDone.add(testInfo); }
function markBodyStarted(testInfo) { if (testInfo) bodyStarted.add(testInfo); }
// False when the shim could not hook test bodies (a Playwright internal moved). Then nothing here knows
// where a body starts, so every request counts as in the body and "body started" is reported as unknown,
// rather than as "never started" (which would read as every fault run breaking in setup).
let bodyTracking = true;
function setBodyTracking(on) { bodyTracking = !!on; }
const inBodyNow = testInfo => !bodyTracking || bodyStarted.has(testInfo);
const bodyStartedFlag = testInfo => bodyTracking ? bodyStarted.has(testInfo) : undefined;

const isApi = req => req.resourceType() === 'fetch' || req.resourceType() === 'xhr';
/** A form the browser submits itself, as a page load and not as an API call. */
const isFormPost = req => req.resourceType() === 'document' && isWrite(req.method(), req.url(), null) && !isSignIn(req.method(), req.url(), null);
const MAX_SHAPE_BYTES = 1_000_000;
const MAX_SHAPE_READS = 40;

// Every browser context a test uses gets the same treatment: the one Playwright gives it, and any it
// opens itself (browser.newContext() to sign in a second user, in the body or in a fixture). The worker's
// `browser` hands each new context to the running test's hook; a worker runs one test at a time.
let currentHook = null;
let currentVisitor = null;
async function wrapBrowser(browser, use) {
  const own = Object.prototype.hasOwnProperty.call(browser, 'newContext');
  const orig = browser.newContext;
  if (typeof orig === 'function') {
    browser.newContext = async function (...args) {
      const c = await orig.apply(this, args);
      const hook = currentHook;
      if (hook) { try { await hook(c); } catch {} }
      return c;
    };
  }
  try { await use(browser); }
  finally { if (typeof orig === 'function') { if (own) browser.newContext = orig; else delete browser.newContext; } }
}

// What the page throws and nothing catches while the test's body runs: what a passing test missed. Kept short, since a
// page that breaks in a loop throws the same error hundreds of times.
const MAX_PAGE_ERRORS = 5;
function pageErrorList(testInfo) {
  const seen = new Map(); // the error -> the page, and the calls the fault had touched by then
  const touched = new Set();
  const listen = webError => {
    try {
      if (bodyDone.has(testInfo) || seen.size >= MAX_PAGE_ERRORS) return;
      const line = pageErrorLine(webError.error());
      if (!line || seen.has(line)) return;
      const page = webError.page();
      seen.set(line, { page: page ? pagePath(page.url()) : null, after: [...touched] });
    } catch {}
  };
  // Left out when empty, so a run where nothing broke is recorded as before.
  return { listen, touch: key => touched.add(key),
    field: () => (seen.size ? { pageErrors: [...seen.keys()], ...(touched.size ? { pageErrorsAt: [...seen.values()] } : {}) } : {}) };
}

// Baseline: records every context the test uses. finish() attaches what it saw, only if it saw a context
// (an API-only test gets no traffic attachment, as before).
function recorder(testInfo) {
  const watched = [];
  contexts.set(testInfo, watched);
  const seen = new Map();
  const pending = [];
  const shapeParts = new Map(); // endpoint key -> what each response of it held, by arrival order
  const saves = saveFinder();
  let arrived = 0;
  const fields = new Map(); // endpoint key -> the fields its mocked and its real responses had (mocks.js)
  const waiting = new Map(); // a read sent and not answered yet -> its endpoint key
  const started = now();
  const open = new Map(); // any call the page has not finished reading -> its endpoint key
  let lastDone = -Infinity;
  const late = { on: false, seen: new Map(), shapeParts: new Map() }; // reads answered after the test (recordLate)
  const isRead = req => !isWrite(req.method(), req.url(), req.postData()) && !isSignIn(req.method(), req.url(), req.postData()) && !isTelemetryUrl(req.url());
  const onResponse = response => {
    const req = response.request();
    if (!isApi(req)) return;
    if (!bodyDone.has(testInfo)) { waiting.delete(req); note(response, seen, shapeParts); }
    else if (late.on && isRead(req)) note(response, late.seen, late.shapeParts);
  };
  const note = (response, seen, shapeParts) => {
    const req = response.request();
    // Read here and not once the answer's body is in: a read outside sent.quietly() counts as the test's own (sent.js).
    const url = req.url(), sentBody = req.postData(), at = ++arrived;
    const key = endpointKey(req.method(), url, sentBody);
    const row = seen.get(key) || { key, method: req.method(), url, status: response.status(), count: 0, mocked: false, real: 0,
      write: isWrite(req.method(), url, sentBody),
      auth: isSignIn(req.method(), url, sentBody), telemetry: isTelemetryUrl(url), shape: null };
    row.count++;
    delete row.sentOnly;
    if (!row.status) row.status = response.status();
    row.inBody = (row.inBody || 0) + (inBodyNow(testInfo) ? 1 : 0);
    seen.set(key, row);
    // A response the test fulfilled itself (page.route) has no server address.
    const address = response.serverAddr();
    pending.push(address.then(addr => {
      if (addr || response.fromServiceWorker()) row.real++; else row.mocked = true;
    }).catch(() => {}));
    const noteFields = async json => {
      // A service worker may pass on the server's answer or make up its own (Mock Service Worker): it counts as neither.
      // What arrived after the test (recordLate) is left out: it has no row here to be listed with.
      if (seen === late.seen || row.telemetry || response.fromServiceWorker() || !hasFixedFields(url, sentBody, json)) return;
      const by = await address ? 'real' : 'mocked', of = fields.get(key) || {};
      of[by] = addFields(of[by], json);
      fields.set(key, of);
    };
    const type = (response.headers()['content-type'] || '');
    // Every response is read (up to a cap), not only the first: a list fetched again after the test
    // created a row is the only response that holds that row's values.
    // A save's own response (the row it created, as the server returned it) is kept apart from read
    // shapes: the planner never faults or links it; only fix suggestions use it.
    const answered = row.write && response.status() < 400 ? saves.write(at, key, sentBody) : null;
    if (row.write && type.includes('json') && response.status() < 400 && (row.writeReads = (row.writeReads || 0) + 1) <= MAX_SHAPE_READS) {
      pending.push(response.body().then(buf => {
        if (buf.length > MAX_SHAPE_BYTES) return;
        const json = JSON.parse(buf.toString('utf8')), s = shapeOf(json);
        answered(json);
        row.writeShape = row.writeShape ? mergeShapes(row.writeShape, s) : s;
        return noteFields(json);
      }).catch(() => {}));
    }
    if (!row.write && type.includes('json') && response.status() < 400 && (row.shapeReads = (row.shapeReads || 0) + 1) <= MAX_SHAPE_READS) {
      const n = row.shapeReads;
      pending.push(response.body().then(buf => {
        if (buf.length > MAX_SHAPE_BYTES) return;
        const parts = shapeParts.get(key) || [];
        const json = JSON.parse(buf.toString('utf8'));
        // Which of the rows further down matter shows only once the test's assertions are known (finish).
        parts.push({ n, shape: shapeOf(json), long: longLists(json) });
        // Not what arrived after the test: the grade must not rest on it (recordLate).
        if (seen !== late.seen) saves.read(at, `${url} ${sentBody || ''}`, json);
        shapeParts.set(key, parts);
        return noteFields(json);
      }).catch(() => {}));
    }
  };
  // The page wrote something no fault can fail: in a cleanup after the body, or with a plain HTML form.
  let cleanupSaves = false;
  const onRequest = req => {
    if (isFormPost(req)) cleanupSaves = true;
    if (!isApi(req)) return;
    if ((late.on || !bodyDone.has(testInfo)) && !isTelemetryUrl(req.url())) open.set(req, endpointKey(req.method(), req.url(), req.postData()));
    const body = req.postData();
    if (bodyDone.has(testInfo)) {
      if (isWrite(req.method(), req.url(), body) && !isSignIn(req.method(), req.url(), req.postData()) && !isTelemetryUrl(req.url())) cleanupSaves = true;
      return;
    }
    // A write is the test's own as soon as it is sent, even if its response arrives after the body
    // ends (a delete whose row the UI removes at once, so the last assertion passes first).
    const url = req.url();
    if (isWrite(req.method(), url, body) && !isSignIn(req.method(), url, body) && !isTelemetryUrl(url)) {
      const key = endpointKey(req.method(), url, body);
      const row = seen.get(key) || { key, method: req.method(), url, status: 0, count: 0, mocked: false, real: 0,
        write: true, auth: false, telemetry: false, shape: null, sentOnly: true };
      if (inBodyNow(testInfo)) row.inBodySent = (row.inBodySent || 0) + 1;
      seen.set(key, row);
    }
    if (!isWrite(req.method(), url, body) && !isSignIn(req.method(), url, body) && !isTelemetryUrl(url)) waiting.set(req, endpointKey(req.method(), url, body));
    if (!body || !isWrite(req.method(), url, body)) return;
    const list = sentBodies.get(testInfo) || [];
    if (list.length >= 50) return;
    let json = null; try { json = JSON.parse(body); } catch {}
    list.push({ key: endpointKey(req.method(), req.url(), body), body, json });
    sentBodies.set(testInfo, list);
  };
  // Cancelled by the page or by the test (page.route + abort) while the test ran. After the body, closing the page cancels
  // whatever is still open, and that says nothing.
  const onFailed = req => { onEnd(req); if (!bodyDone.has(testInfo)) waiting.delete(req); };
  const onEnd = req => { if (open.delete(req)) lastDone = now(); };
  // False when the page had nothing left to wait for, so there is no need to read it again.
  catchUps.set(testInfo, async () => {
    const busy = () => [...open.values()].some(k => !neverDone.has(k)), fresh = () => now() - lastDone < QUIET_MS;
    if (!busy() && !fresh()) return false;
    // Never what pushes a slow test over its own time limit (0: it has none).
    const left = testInfo.timeout ? started + testInfo.timeout - now() : Infinity;
    late.on = true;
    for (const end = now() + Math.min(LATE_MS, left / 4); now() < end && (busy() || fresh());) await new Promise(r => later(r, 20));
    late.on = false;
    for (const k of open.values()) neverDone.add(k);
    return true;
  });
  // A listener that throws would surface as an error in the user's test: recording must never do that.
  const safe = fn => arg => { try { fn(arg); } catch {} };
  const onReq = safe(r => sent.quietly(() => onRequest(r))), onRes = safe(r => sent.quietly(() => onResponse(r))), onFail = safe(onFailed), onFin = safe(onEnd);
  const thrown = pageErrorList(testInfo);
  const requests = sent.start({ active: inBody(testInfo) });
  const onFirst = safe(sent.watchRequests);
  const watch = c => {
    if (!c || watched.includes(c)) return;
    watched.push(c);
    c.on('request', onFirst); c.on('request', onReq); c.on('response', onRes); c.on('requestfailed', onFail); c.on('requestfinished', onFin); c.on('weberror', thrown.listen);
  };
  const finish = async () => {
    requests.stop();
    if (!watched.length) return;
    for (const c of watched) { try { c.off('request', onFirst); c.off('request', onReq); c.off('response', onRes); c.off('requestfailed', onFail); c.off('requestfinished', onFin); c.off('weberror', thrown.listen); } catch {} }
    await Promise.race([Promise.all(pending), new Promise(r => setTimeout(r, 2000))]);
    for (const row of seen.values()) if (row.inBodySent) row.inBody = Math.max(row.inBody || 0, row.inBodySent);
    for (const it of [{ seen, shapeParts }, late]) for (const [key, parts] of it.shapeParts) {
      parts.sort((a, b) => a.n - b.n);
      it.seen.get(key).shape = parts.map(p => (p.long.length ? addFarRows(p.shape, p.long, asserted.get(testInfo) || []) : p.shape)).reduce((acc, s) => mergeShapes(acc, s));
    }
    for (const [key, by] of saves.found()) if (seen.has(key)) seen.get(key)[by ? 'saved' : 'unsaved'] = by || true;
    for (const [key, of] of fields) seen.get(key).fields = Object.fromEntries(Object.entries(of).map(([by, f]) => [by, fieldsToJson(f)]));
    // Runs in teardown: a throw here would replace the test's own error.
    await testInfo.attach('mustfail-traffic', { body: JSON.stringify({ endpoints: [...seen.values()], asserted: asserted.get(testInfo) || [], shown: shown.get(testInfo) || [], ...thrown.field(), ...requests.seen(),
      ...(cleanupSaves ? { cleanupSaves } : {}),
      ...(waiting.size ? { unanswered: [...new Set(waiting.values())] } : {}),
      ...(late.seen.size ? { late: [...late.seen.values()] } : {}),
      ...(bodyTracking ? {} : { noBodyTracking: true }) }), contentType: 'application/json' }).catch(() => {});
  };
  return { watch, finish, used: () => watched.length > 0 };
}

// Changes every occurrence of one value, wherever it sits in the response.
// Every copy gets the same new value, so the page sees one consistent wrong value. An id that happens to be the same
// number is no copy: with it changed, the page would open or delete another record. Nor may an order number become one.
function replaceValue(node, value, next = changeValue(value), depth = 0, name = '') {
  if (depth > 30 || node == null || typeof node !== 'object') return 0;
  let n = 0;
  for (const k of Object.keys(node)) {
    const field = Array.isArray(node) ? name : k;
    if (node[k] === value) { if (typeof value === 'number' && isIdName(field)) continue; node[k] = Number.isInteger(value) && namesRecord(field) ? nobodys(value) : next; n++; }
    else if (node[k] && typeof node[k] === 'object') n += replaceValue(node[k], value, next, depth + 1, field);
  }
  return n;
}
// Changes the field at `path` ('*' = every row) and, in each row, every other field holding the
// same value (APIs send value and displayValue; the page may show either).
function changeInRows(json, path) {
  const last = path.lastIndexOf('*');
  if (last < 0) {
    let v; const got = setPath(json, path, x => (v = x, x));
    return got ? replaceValue(json, v, wrongAt(json, path)(v)) : 0;
  }
  const rest = path.slice(last + 1), wrong = wrongAt(json, path);
  let n = 0;
  setPath(json, path.slice(0, last + 1), row => {
    let v; const got = rest.length ? setPath(row, rest, x => (v = x, x)) : 0;
    if (got && v !== undefined && v !== null && typeof v !== 'object') n += replaceValue(row, v, wrong(v));
    return row;
  });
  return n;
}
// '*' in a path means every element of that list (change a field in every row).
function setPath(obj, path, fn) {
  if (obj == null || typeof obj !== 'object') return 0;
  const [head, ...rest] = path;
  if (head === '*') {
    if (!Array.isArray(obj)) return 0;
    return obj.reduce((n, item, i) => n + (rest.length ? setPath(item, rest, fn) : (obj[i] = fn(item), 1)), 0);
  }
  if (!rest.length) {
    if (!(head in obj)) return 0;
    obj[head] = fn(obj[head]);
    return 1;
  }
  return setPath(obj[head], rest, fn);
}
// Unique per change, so two changed rows never end up equal (a sort test compares rows).
let changeSeq = 0;
function changeValue(v) {
  if (typeof v === 'number') return v + 7;
  if (typeof v === 'boolean') return !v;
  if (typeof v === 'string') return 'mustfail-' + (++changeSeq);
  return v;
}
// Fields the app uses to wire things up, not to show: changing them breaks rendering, which
// would make any test fail for the wrong reason.
const WIRING_KEY = /(^|_)(id|uuid|guid|key|slug|url|uri|href|link|token|cursor|hash|path|icon|image|avatar|color|colour|__typename)$|Id$|Ids$|Url$|At$|Date$|Time$/i;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}|^\d{1,2}\/\d{1,2}\/\d{2,4}/;
function changeRowTexts(node, depth = 0) {
  if (depth > 3 || node == null || typeof node !== 'object') return 0;
  let n = 0;
  for (const [k, v] of Object.entries(node)) {
    if (WIRING_KEY.test(k)) continue;
    // Codes are rewritten too: pages often show a label derived from a status code (DRAFT -> Draft).
    if (typeof v === 'string' && v.trim().length >= 2 && !DATE_LIKE.test(v)) { node[k] = changeValue(v); n++; }
    else if (v && typeof v === 'object') n += changeRowTexts(v, depth + 1);
  }
  return n;
}

// Keeps the first half of a list's rows (at least one) and drops the rest. Returns how many lists it shortened:
// a list of one row (or none) is left alone, so the run does not count as applied.
function halveList(rows) {
  return Array.isArray(rows) && rows.length >= 2 ? rows.slice(0, Math.max(1, Math.floor(rows.length / 2))) : rows;
}
function halveAt(json, path) {
  let n = 0;
  setPath(json, path, rows => { const out = halveList(rows); if (out !== rows) n++; return out; });
  return n;
}

// Flips the true/false fields of each row (done, enabled, active). Fields that decide whether a row is
// shown at all are left alone, so the row stays on the page and only its state is wrong.
const ROW_FILTER_KEY = /^(is)?(deleted|archived|hidden|visible|removed)$/i;
function flipRowBooleans(node, depth = 0) {
  if (depth > 3 || node == null || typeof node !== 'object') return 0;
  let n = 0;
  for (const [k, v] of Object.entries(node)) {
    if (typeof v === 'boolean') { if (!ROW_FILTER_KEY.test(k)) { node[k] = !v; n++; } }
    else if (v && typeof v === 'object') n += flipRowBooleans(v, depth + 1);
  }
  return n;
}

// What a data fault does to one JSON response. Returns the response to send and how many places changed.
// The whole response can be the thing to change: a list (GET /items answering [...]) or a single value
// (GET /count answering 42). Its path is empty, where setPath has no key to set, so faults work through a
// box holding the whole response.
function transform(json, fault, extra) {
  const box = { json };
  const path = (extra ? extra.path : fault.path) || [];
  const at = ['json', ...path];
  const changed = fault.op === 'empty-list' ? setPath(box, at, () => [])
    : fault.op === 'halve-list' ? halveAt(box, at)
    : fault.op === 'change-rows' ? setPath(box, at, rows => { if (Array.isArray(rows)) rows.forEach(r => changeRowTexts(r)); return rows; })
    : fault.op === 'flip-booleans' && fault.field ? setPath(box, at, v => (typeof v === 'boolean' ? !v : v))
    : fault.op === 'flip-booleans' ? setPath(box, at, rows => { if (Array.isArray(rows)) rows.forEach(r => flipRowBooleans(r)); return rows; })
    // A single value as the whole response: nothing else in it can hold a copy, so change just that.
    : !path.length ? changeTop(box)
    : fault.sameInRow ? changeInRows(json, path)
    : changeEverywhere(json, path);
  return { json: box.json, changed };
}
const changeEverywhere = (json, path) => setPath(json, path, wrongAt(json, path));
/** What makes a value of this field wrong. A number is never the right one of another row, and one that may name a record
 * (an order number: the page may delete by it) is one no record has. */
function wrongAt(json, path) {
  const record = namesRecord([...path].reverse().find(p => typeof p === 'string' && p !== '*') || '');
  const numbers = [];
  setPath(json, path, v => { if (typeof v === 'number') numbers.push(v); return v; });
  const shift = wrongShift(numbers);
  return v => (typeof v !== 'number' ? changeValue(v) : record && Number.isInteger(v) ? nobodys(v) : v + shift);
}
function changeTop(box) {
  const v = box.json;
  if (v === null || typeof v === 'object') return 0;
  box.json = changeValue(v);
  return 1;
}

// A fault run: routes every context the test uses through the fault. finish() attaches what it did.
function faulter(testInfo, fault) {
  const stats = { applied: 0, handlerErrors: 0, afterBody: 0 };
  const handler = async route => {
    const req = route.request();
    try {
      // Not only in the body: a page that still shows a wrong true/false can save by it in afterEach (plan.js, readOnly).
      if (fault.readOnly && (isFormPost(req) || (isApi(req) && isWrite(req.method(), req.url(), req.postData()) && !isSignIn(req.method(), req.url(), req.postData()) && !isTelemetryUrl(req.url())))) {
        return await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"mustfail: not saved, because this page was shown a wrong value"}' });
      }
      if (!isApi(req)) return await route.fallback();
      if (bodyDone.has(testInfo)) { stats.afterBody++; return await route.fallback(); }
      const url = req.url();
      if (fault.op === 'blackout') {
        if (isSignIn(req.method(), url, req.postData())) return await route.fallback();
        stats.applied++;
        thrown.touch(endpointKey(req.method(), url, req.postData()));
        return await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"mustfail: simulated outage"}' });
      }
      if (fault.op === 'fail-sign-in') {
        // Only in the body: a beforeEach that signs in is setup, and failing it says nothing about the test.
        const key = endpointKey(req.method(), url, req.postData());
        if (key !== fault.endpoint || !inBodyNow(testInfo)) return await route.fallback();
        stats.applied++;
        thrown.touch(key);
        return await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"mustfail: simulated failure"}' });
      }
      const key = endpointKey(req.method(), url, req.postData());
      const extra = (fault.also || []).find(a => a.endpoint === key);
      if (key !== fault.endpoint && !extra) return await route.fallback();
      if (fault.op === 'fail-write') {
        stats.applied++;
        thrown.touch(key);
        return await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"mustfail: simulated failure"}' });
      }
      const response = await route.fetch();
      let json;
      try { json = await response.json(); } catch { return await route.fulfill({ response }); }
      const out = transform(json, fault, extra);
      if (out.changed) { stats.applied++; thrown.touch(key); }
      return await route.fulfill({ response, json: out.json });
    } catch {
      // Our handler must never fail a test by itself (route aborted, test already ended).
      stats.handlerErrors++;
      try { await route.fallback(); } catch {}
    }
  };
  const routed = [];
  contexts.set(testInfo, routed);
  const thrown = pageErrorList(testInfo);
  // This one changes no traffic, so it routes none: only the test's assertions see a wrong value (sent.js).
  const requests = fault.op === 'change-sent' ? sent.start({ change: true, active: inBody(testInfo) }) : null;
  const onRequest = req => { try { sent.watchRequests(req); } catch {} };
  const apply = async c => {
    if (!c || routed.includes(c)) return;
    routed.push(c);
    c.on('weberror', thrown.listen);
    if (requests) c.on('request', onRequest);
    else await c.route('**/*', handler);
  };
  // Attached even when the test opened no browser context: a setup that broke first is a run to retry (lost.js).
  const finish = async () => {
    if (requests) { requests.stop(); stats.applied = requests.applied(); }
    for (const c of routed) { c.off('weberror', thrown.listen); if (requests) c.off('request', onRequest); else await c.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {}); }
    await testInfo.attach('mustfail-fault', { body: JSON.stringify({ ...fault, ...stats, ...thrown.field(), bodyStarted: bodyStartedFlag(testInfo) }), contentType: 'application/json' }).catch(() => {});
  };
  return { apply, finish };
}

// API tests (--experimental api-tests): the calls made with `request` by a test that opens no browser. In a test that
// does, those calls are left alone: they set up and check what the page is about.
const inBody = testInfo => () => inBodyNow(testInfo) && !bodyDone.has(testInfo);
async function runApiBaseline(testInfo, use, rec) {
  const calls = api.apiRecorder({ active: inBody(testInfo) });
  api.setHandler(calls.handle);
  try { await use(); }
  finally {
    api.setHandler(null);
    const endpoints = calls.endpoints();
    if (!rec.used() && endpoints.length) await testInfo.attach('mustfail-traffic', { body: JSON.stringify({ api: true, endpoints }), contentType: 'application/json' }).catch(() => {});
  }
}
async function runApiFault(testInfo, use, fault) {
  // 'alone' and 'clean' runs have no fault: they only show that the test ran.
  const none = fault.op === 'alone' || fault.op === 'clean';
  const it = api.apiFaulter(fault, { active: inBody(testInfo) });
  api.setHandler(none ? (call, send) => { it.stats.applied = 1; return send(); } : it.handle);
  try { await use(); }
  finally {
    api.setHandler(null);
    await testInfo.attach('mustfail-fault', { body: JSON.stringify({ ...fault, ...it.stats, bodyStarted: bodyStartedFlag(testInfo) }), contentType: 'application/json' }).catch(() => {});
  }
}

// `mustfail prove`: the test runs as it is, and its row says which copy of the app it used and whether its body began.
async function runWatched(testInfo, use) {
  const seen = visitor();
  currentHook = seen.watch; currentVisitor = seen;
  try { await use(); }
  finally {
    currentHook = currentVisitor = null;
    await testInfo.attach('mustfail-visited', { body: JSON.stringify({ origins: seen.origins(), bodyStarted: bodyStartedFlag(testInfo) }), contentType: 'application/json' }).catch(() => {});
  }
}

function extendTest(base) {
  if (MODE === 'off') return base;
  return base.extend({
    browser: [async ({ browser }, use) => wrapBrowser(browser, use), { scope: 'worker' }],
    // Skips repeats that have no fault assigned, so a test with one fault runs once.
    _mustfailGate: [async ({}, use, testInfo) => {
      // The config mustfail generates turns retries off, but `test.describe.configure({ retries })` in a spec still
      // wins. A retry would repeat a run that failed on purpose, with its real writes.
      if (testInfo.retry > 0 && !isSetupProject(testInfo)) testInfo.skip(true, 'mustfail: no retries');
      if (MODE === 'fault' && !isSetupProject(testInfo) && !faultFor(testInfo)) {
        testInfo.skip(true, 'mustfail: no fault for this repeat');
      }
      await use();
    }, { auto: true }],
    // Set up before every other fixture (it is automatic), so a context a fixture opens is covered too.
    // Depends on nothing, so an API-only test still never gets a browser.
    _mustfailContexts: [async ({}, use, testInfo) => {
      if (MODE === 'prove') return runWatched(testInfo, use);
      const fault = MODE === 'fault' && !isSetupProject(testInfo) ? faultFor(testInfo) : undefined;
      if (fault && fault.api) return runApiFault(testInfo, use, fault);
      if (fault && (fault.op === 'alone' || fault.op === 'clean')) {
        // 'clean': a suspect run with no fault before retrying lost runs (see lost.js).
        // A serial-group test run on its own with no fault: shows whether it needs the tests before it.
        try { await use(); }
        finally {
          await testInfo.attach('mustfail-fault', { body: JSON.stringify({ ...fault, applied: 1, bodyStarted: bodyStartedFlag(testInfo) }), contentType: 'application/json' }).catch(() => {});
        }
        return;
      }
      const rec = MODE === 'baseline' ? recorder(testInfo) : null;
      const it = rec ? { add: rec.watch, finish: rec.finish }
        : fault ? (f => ({ add: f.apply, finish: f.finish }))(faulter(testInfo, fault)) : null;
      if (!it) return use();
      currentHook = it.add;
      try { await (rec && api.ON ? runApiBaseline(testInfo, use, rec) : use()); }
      finally { currentHook = null; await it.finish(); }
    }, { auto: true }],
    // The context Playwright gives the test usually reaches the hook through browser.newContext already;
    // adding it here as well covers a context that came another way. Adding twice is a no-op.
    ...(api.ON ? { request: async ({ request, baseURL }, use) => { api.watchContext(request); api.setBase(request, baseURL); await use(request); } } : {}),
    ...(MODE === 'prove' ? { request: async ({ request }, use) => { currentVisitor?.watchRequest(request); await use(request); } } : {}),
    context: async ({ context }, use) => {
      if (currentHook) { try { await currentHook(context); } catch {} }
      await use(context);
    },
  });
}

module.exports = { extendTest, recordAsserted, recordShown, recordLate, settlePages, markBodyDone, markBodyStarted, setBodyTracking, MODE, sentMatch };
// For mustfail's own tests only.
module.exports._internal = { scanPage, setPath, changeInRows, changeRowTexts, changeValue, replaceValue, flipRowBooleans, halveList, halveAt, transform, sentBodies, contexts, recorder, faulter };
