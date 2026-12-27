'use strict';
// Whether a test notices that the page sent something wrong: expect(request.postDataJSON()).toEqual({ title }).
//
// The request itself is never changed, held or repeated: a wrong value that reached a server could save or delete the
// wrong record. Only the assertion sees one. In that run, expect() is handed a changed copy of what the test read from
// the request, and nothing else in the test gets that copy: not a click, a mock, a later call, nor the cleanup.
//
// So mustfail must know which values came from a request. postDataJSON() answers with an equal object that notes which
// fields are read; an assertion counts when it is given that object, a part of it, the body as text, or a field read in
// the same breath: expect(body.title). A title read earlier (to pick out the request, say) could be equal to a text that
// came off the page, so that is never made wrong. The test still checked something (keptFrom), so its grade says so.
// Anything else is left alone.
const { endpointKey, graphqlInfo } = require('./shared');

// Playwright's own matchers for plain values. A custom one could pass what it is given on to a server.
const COMPARE = new Set(['toEqual', 'toStrictEqual', 'toMatchObject', 'toContainEqual']);
const PLAIN = new Set([...COMPARE, 'toBe', 'toContain', 'toMatch', 'toHaveProperty', 'toHaveLength', 'toBeTruthy', 'toBeFalsy', 'toBeDefined',
  'toBeGreaterThan', 'toBeGreaterThanOrEqual', 'toBeLessThan', 'toBeLessThanOrEqual', 'toBeCloseTo']);
const MAX_READS = 1000;

const isPlain = v => Array.isArray(v) || (!!v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v)));

// The running test. A worker runs one test at a time.
let run = null;
/** Starts watching one test. `change`: hand its assertions wrong values. `active()`: its body is running. */
function start({ change = false, active = () => true } = {}) {
  const it = run = { change, active, issued: new WeakMap(), texts: new Map(), parsed: new Map(), reads: [], retrying: 0, quiet: false, read: false, loose: new Map(), checked: new Set(), unclear: false, applied: 0,
    kept: new Map(), looking: false, about: new Set() };
  return {
    /** Baseline: the requests whose values an assertion was given, and whether another check may also be about them. */
    seen: () => (it.checked.size ? { sent: { checked: [...it.checked], ...(it.unclear || [...it.loose.values()].some(n => n > 0) ? { unclear: true } : {}) } } : {}),
    applied: () => it.applied,
    stop: () => { if (run === it) run = null; },
  };
}
const on = () => !!run && !run.quiet && run.active();
/** Runs something whose reads are not the test's: mustfail's own recorder reads every body. */
function quietly(fn) {
  const r = run;
  if (!r) return fn();
  const was = r.quiet;
  r.quiet = true;
  try { return fn(); } finally { r.quiet = was; }
}

// An equal copy whose fields note being read. Accessors and not a Proxy, which structuredClone refuses.
function track(value, source) {
  if (!value || typeof value !== 'object') return value;
  const copy = Array.isArray(value) ? [] : {};
  for (const k of Object.keys(value)) {
    let v = track(value[k], { ...source, root: Array.isArray(value) && source.root });
    const noted = v !== null && typeof v !== 'object' && !(source.root && source.graphql && GRAPHQL_OWN.has(k));
    Object.defineProperty(copy, k, noted
      ? { enumerable: true, configurable: true, get() { note(v, source); return v; }, set(x) { v = x; } }
      : { enumerable: true, configurable: true, writable: true, value: v });
  }
  run.issued.set(copy, source);
  return copy;
}
function note(value, source) {
  if (!on() || run.reads.length >= MAX_READS) return;
  // Whatever is awaited in between ends it. A field read that no assertion was given may itself be the check:
  // page.waitForRequest(r => r.postDataJSON().title === title). A body as text can be given to one later (loose).
  if (!run.reads.length) { const r = run; queueMicrotask(() => { if (r.reads.some(x => !x.source.text)) r.unclear = true; r.reads = []; }); }
  run.reads.push({ value, source });
  if (typeof value === 'string' && !source.text && !run.change && !run.kept.has(value) && !picksOut()) run.kept.set(value, source.key);
  if (source.text) run.loose.set(source.text, (run.loose.get(source.text) || 0) + 1);
}
/** An assertion was given what one read of a body as text returned. */
function used(source) {
  if (source.text) run.loose.set(source.text, (run.loose.get(source.text) || 0) - 1);
  return source;
}

// Whether this read only picks a request out: page.waitForRequest(r => r.postDataJSON().title === title). A text off the
// page is often equal to that one, so it does not count as kept. Playwright calls such a function from its own listener, and
// a page.on() handler directly. Read off the stack: wrapping waitForRequest would put mustfail in the errors it throws.
function picksOut() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  try { return /^\s*at \S+\.listener \(.*playwright-core/m.test(new Error().stack); } finally { Error.stackTraceLimit = limit; }
}
/** The endpoint of the request the test read this text from earlier, or null. */
const keptFrom = value => (run && typeof value === 'string' && value.length >= 3 && run.kept.get(value)) || null;

// What a request says besides its body. A check of it is a check of the request too, whether it comes before or after the
// body is read: worked out in the same breath, or equal to a part of the address or a header read earlier.
function look(value) {
  if (!on() || run.about.size >= MAX_READS) return;
  if (!run.looking) { const r = run; r.looking = true; queueMicrotask(() => { r.looking = false; }); }
  remember(value);
}
function remember(value) {
  if (!on() || run.about.size >= MAX_READS) return;
  if (typeof value === 'string') {
    if (value.length > 10_000) return;
    run.about.add(value);
    if (/[%+]/.test(value)) { try { run.about.add(decodeURIComponent(value.replace(/\+/g, ' '))); } catch {} }
  } else if (value && typeof value === 'object') { run.about.add(value); for (const v of Object.values(value)) remember(v && typeof v === 'object' ? v.value : v); }
}
function aboutRequest(actual) {
  const { looking, about } = run;
  run.looking = false;
  if (!about.size || (!isPlain(actual) && typeof actual === 'object')) return false;
  const part = v => typeof v === 'string' && v.length >= 3 && [...about].some(x => typeof x === 'string' && x.includes(v));
  if (looking || about.has(actual) || part(actual)) return true;
  const values = isPlain(actual) ? Object.values(actual) : [];
  return values.length > 0 && values.every(part);
}

/** Watches what the test reads from requests. They share a class, so the first one seen is enough. */
function watchRequests(request) {
  const proto = request && Object.getPrototypeOf(request);
  if (!proto || typeof proto.postDataJSON !== 'function' || proto.postDataJSON.__mustfail) return;
  const { postData, postDataJSON } = proto;
  for (const name of ['url', 'method', 'headers']) {
    const original = proto[name];
    if (typeof original !== 'function') continue;
    proto[name] = function () { const out = original.apply(this, arguments); if (!inside) look(out); return out; };
  }
  for (const name of ['allHeaders', 'headersArray', 'headerValue']) {
    const original = proto[name];
    if (typeof original !== 'function') continue;
    proto[name] = async function () { const out = await original.apply(this, arguments); remember(out); return out; };
  }
  const sourceOf = (req, text) => quietly(() => {
    const type = String(req.headers()['content-type'] || '');
    return { key: endpointKey(req.method(), req.url(), text), type, graphql: !!graphqlInfo(req.url(), text), root: true };
  });
  let inside = false; // postDataJSON() reads postData() itself
  const read = function () {
    const text = postData.apply(this, arguments);
    try {
      if (!inside && text && on()) {
        const source = { ...sourceOf(this, text), text };
        run.texts.set(text, source);
        note(text, source);
        try {
          const json = JSON.parse(text); // the test may parse the text itself
          run.parsed.set(JSON.stringify(json), source);
          if (source.graphql && json.variables) run.parsed.set(JSON.stringify(json.variables), { ...source, root: false });
        } catch {}
      }
    } catch {}
    return text;
  };
  const readJson = function () {
    inside = true;
    let json, text;
    try { json = postDataJSON.apply(this, arguments); text = postData.call(this); } finally { inside = false; }
    try { if (json && typeof json === 'object' && on()) { run.read = true; return track(json, sourceOf(this, text)); } } catch {}
    return json;
  };
  readJson.__mustfail = true;
  proto.postData = read;
  proto.postDataJSON = readJson;
}

// Which operation a GraphQL request names, and its text: how the app is built, not what the user entered.
const GRAPHQL_OWN = new Set(['operationName', 'query', 'extensions']);
let seq = 0;
/** The value with everything in it wrong, of the same type and shape, and how many places changed. A list also gets a row
 * more, for a test that counts them. */
function wrong(value, source = {}) {
  let changed = 0;
  const walk = (v, root) => {
    if (typeof v === 'string') { changed++; return `mustfail-${++seq}`; }
    if (typeof v === 'number') { changed++; return v + 7; }
    if (typeof v === 'boolean') { changed++; return !v; }
    if (Array.isArray(v)) {
      const out = v.map(x => walk(x, root));
      if (v.length) { changed++; out.push(walk(v[v.length - 1], root)); }
      return out;
    }
    if (!isPlain(v)) return v;
    const out = {};
    for (const k of Object.keys(v)) Object.defineProperty(out, k, { enumerable: true, configurable: true, writable: true, value: root && source.graphql && GRAPHQL_OWN.has(k) ? v[k] : walk(v[k], false) });
    return out;
  };
  return { value: walk(value, !!source.root), changed };
}
/** The same for a body as text. */
function wrongText(text, source) {
  let json;
  try { json = JSON.parse(text); } catch {}
  if (json && typeof json === 'object') { const w = wrong(json, source); return { value: JSON.stringify(w.value), changed: w.changed }; }
  if (/x-www-form-urlencoded/.test(source.type)) {
    const pairs = [...new URLSearchParams(text)];
    return { value: String(new URLSearchParams(pairs.map(([k]) => [k, `mustfail-${++seq}`]))), changed: pairs.length };
  }
  if (/multipart/.test(source.type)) return { value: text, changed: 0 };
  return wrong(text);
}

/** What an assertion was given, when it came from a request: { sources, wrong(), outer }. Null when it did not. `outer`: a
 * list or object of the test's own that holds what was sent. */
function match(actual) {
  if (!on() || run.retrying) return null;
  return quietly(() => {
    if (actual && typeof actual === 'object') {
      const source = run.issued.get(actual) || (isPlain(actual) && run.parsed.size && run.parsed.get(textOf(actual)));
      if (source) return { sources: [used(source)], wrong: () => wrong(actual, source) };
      return isPlain(actual) ? matchInside(actual) : null;
    }
    if (typeof actual === 'string' && run.texts.has(actual)) {
      const source = run.texts.get(actual);
      if (actual.length >= 8 || run.reads.some(r => r.value === actual)) return { sources: [used(source)], wrong: () => wrongText(actual, source) };
    }
    const read = actual !== undefined && actual !== null && run.reads.find(r => r.value === actual);
    return read ? { sources: [read.source], wrong: () => wrong(actual) } : null;
  });
}
const textOf = v => { try { return JSON.stringify(v); } catch { return undefined; } };
// const sent = []; page.on('request', r => sent.push(r.postDataJSON())); expect(sent).toEqual([...])
function matchInside(actual) {
  const sources = new Set();
  let left = 500;
  const walk = (v, depth, swap) => {
    if (!isPlain(v) || depth > 4 || --left < 0) return v;
    const source = run.issued.get(v);
    if (source) { sources.add(source); return swap(v, source); }
    if (Array.isArray(v)) return v.map(x => walk(x, depth + 1, swap));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, depth + 1, swap)]));
  };
  walk(actual, 0, v => v);
  if (!sources.size) return null;
  return { sources: [...sources], outer: true, wrong: () => {
    let changed = 0;
    left = 500;
    const value = walk(actual, 0, (v, source) => { const w = wrong(v, source); changed += w.changed; return w.value; });
    return { value, changed };
  } };
}

const usable = (hit, matcher) => (hit.outer ? COMPARE : PLAIN).has(matcher);
const wrongOf = hit => quietly(hit.wrong);
function passed(hit) {
  if (!run) return;
  run.reads = [];
  if (wrongOf(hit).changed) for (const s of hit.sources) run.checked.add(s.key);
}

/** Playwright's expect, watching for assertions on what a page sent. In a fault run the matcher handed back is
 * Playwright's own, so an error still points at the user's line. */
function sentExpect(realExpect) {
  return new Proxy(realExpect, {
    apply(target, thisArg, args) {
      const [actual, ...rest] = args;
      if (!on()) return Reflect.apply(target, thisArg, args);
      if (typeof actual === 'function') {
        if (hasRead()) run.unclear = true;
        return calling(Reflect.apply(target, thisArg, args), () => Reflect.apply(target, thisArg, [retried(actual), ...rest]));
      }
      const about = aboutRequest(actual), hit = match(actual), known = hasRead(), picked = run.reads.some(r => !r.source.text);
      run.reads = [];
      const matchers = Reflect.apply(target, thisArg, args);
      if (!hit) { if (about || picked || (known && (isPlain(actual) || typeof actual !== 'object'))) run.unclear = true; return matchers; }
      return new Proxy(matchers, {
        get(m, prop) {
          const value = Reflect.get(m, prop);
          if (!run || typeof prop !== 'string') return value;
          if (!usable(hit, prop)) { run.unclear = true; return value; }
          if (typeof value !== 'function') return value;
          if (!run.change) return (...a) => { const out = value.apply(m, a); passed(hit); return out; };
          const w = wrongOf(hit);
          if (!w.changed) return value;
          run.applied++;
          return Reflect.apply(target, thisArg, [w.value, ...rest])[prop];
        },
      });
    },
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value !== 'function') return value;
      if (prop === 'soft') return sentExpect(value);
      if (prop === 'configure' || prop === 'extend') return (...args) => sentExpect(value.apply(target, args));
      if (prop === 'poll') return (...args) => sentPoll(value, target, args);
      return value;
    },
  });
}
// expect(async () => {...}).toPass() runs its function until it passes: a wrong value in it would repeat the clicks. Only the
// matchers that call the function get one that hides them. Any other is about the function itself (toBe, or a custom
// matcher that asks a spy for its calls), so it gets the test's own.
function calling(matchers, hidden) {
  return new Proxy(matchers, {
    get(m, prop) {
      if (prop === 'toPass' || prop === 'toThrow' || prop === 'toThrowError') return hidden()[prop];
      const value = Reflect.get(m, prop);
      return prop === 'not' ? calling(value, () => hidden().not) : value;
    },
  });
}
const hasRead = () => !!run && (!!run.read || run.texts.size > 0);
function retried(fn) {
  return function (...args) {
    const r = run;
    if (!r) return fn.apply(this, args);
    r.retrying++;
    let out;
    try { out = fn.apply(this, args); } catch (e) { r.retrying--; throw e; }
    if (!out || typeof out.then !== 'function') { r.retrying--; return out; }
    return Promise.resolve(out).finally(() => { r.retrying--; });
  };
}
// expect.poll(() => sent).toEqual({...}): the value is known only once the function has run.
function sentPoll(poll, target, [fn, ...rest]) {
  if (!on() || typeof fn !== 'function') return poll.call(target, fn, ...rest);
  let last = null, matcher = null, counted = false, about = false;
  const matchers = poll.call(target, async (...args) => {
    let value = fn(...args);
    if (value && typeof value.then === 'function') value = await value;
    about = !!run && aboutRequest(value);
    last = match(value);
    if (run) run.reads = [];
    if (!last || !run || !run.change || !matcher || !usable(last, matcher)) return value;
    const w = wrongOf(last);
    if (w.changed && !counted) { counted = true; run.applied++; }
    return w.value;
  }, ...rest);
  return new Proxy(matchers, {
    get(m, prop) {
      const value = Reflect.get(m, prop);
      if (typeof value !== 'function' || typeof prop !== 'string') { if (prop === 'not' && run) run.unclear = true; return value; }
      matcher = prop;
      if (!run || run.change) return value;
      return async (...a) => {
        const out = await value.apply(m, a);
        if (last && usable(last, prop)) passed(last); else if (run && (about || hasRead())) run.unclear = true;
        return out;
      };
    },
  });
}

/** Whether the running test read a request's body as text, which it may take apart in ways not followed here. */
const readAsText = () => !!run && run.texts.size > 0;

module.exports = { start, watchRequests, sentExpect, readAsText, keptFrom, quietly };
// For mustfail's own tests only.
module.exports._internal = { wrong, wrongText, match };
