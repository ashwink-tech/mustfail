'use strict';
// Re-exports the project's own copy of @playwright/test with `test` extended by our
// fixtures. Resolving from the project root keeps a single Playwright instance.
const realPath = require.resolve('@playwright/test', { paths: [process.env.MUSTFAIL_ROOT || process.cwd()] });
const real = require(realPath);
const { extendTest, recordAsserted, recordShown, recordLate, settlePages, markBodyDone, markBodyStarted, setBodyTracking, MODE, sentMatch } = require('./fixture');
const { wrapExpect } = require('./expect-wrap');
const { patchRequest } = require('./api-calls');
const { sentExpect, readAsText, keptFrom } = require('./sent');

// Marks the end of each test body, so faults stop before afterEach hooks and fixture teardown.
// Playwright reads fixture names from the function's source, so the wrapper reports the original's.
function wrapBody(fn) {
  const wrapped = async function (fixtures, testInfo) {
    markBodyStarted(testInfo);
    try {
      const out = await fn.call(this, fixtures, testInfo);
      // Baseline only: what the page shows once the body passed, for fix suggestions. Never throws.
      if (MODE === 'baseline') {
        await recordShown(testInfo).catch(() => {});
      }
      await settlePages(testInfo).catch(() => {});
      if (MODE === 'baseline') {
        markBodyDone(testInfo);
        await recordLate(testInfo).catch(() => {});
      }
      return out;
    } finally { markBodyDone(testInfo); }
  };
  wrapped.toString = () => fn.toString();
  return wrapped;
}
// Wrap every test body as Playwright creates the test. Patching its internal _createTest (guarded:
// if the internals move, faults simply keep running through teardown, as before) keeps the test's
// own file and line, which a wrapper around test() would replace with ours.
function patchCreateTest(t) {
  if (MODE === 'off') return false;
  const sym = Object.getOwnPropertySymbols(t).find(x => x.description === 'testType');
  const proto = sym && t[sym] && Object.getPrototypeOf(t[sym]);
  if (!proto || typeof proto._createTest !== 'function' || proto._createTest.__mustfail) return !!proto?._createTest?.__mustfail;
  const orig = proto._createTest;
  const patched = function (type, location, title, fnOrDetails, fn) {
    if (typeof fnOrDetails === 'function') fnOrDetails = wrapBody(fnOrDetails);
    else if (typeof fn === 'function') fn = wrapBody(fn);
    return orig.call(this, type, location, title, fnOrDetails, fn);
  };
  patched.__mustfail = true;
  proto._createTest = patched;
  return true;
}
if (MODE !== 'off') setBodyTracking(patchCreateTest(real.test));
if (MODE !== 'off') patchRequest(real.request);
const test = extendTest(real.test);
const onPass = (texts, matcher, kind, where) => { try { recordAsserted(real.test.info(), texts, matcher, kind, where); } catch {} };
// A text that is only a part of a body (a title) is more often one read off the page, unless the test read that body as text
// or that field of it.
const sent = actual => {
  try {
    const m = sentMatch(real.test.info(), actual), kept = keptFrom(actual);
    return m && (m.whole || readAsText()) ? m : kept ? { key: kept, whole: false } : null;
  } catch { return null; }
};
// What a test checks of the requests its page sent is watched in both phases; the rest only in the baseline. `prove`
// changes nothing, so there the tests keep Playwright's own expect.
const watched = e => (MODE === 'baseline' ? sentExpect(wrapExpect(e, onPass, sent)) : MODE === 'fault' ? sentExpect(e) : e);
const expect = watched(real.expect);
// mergeExpects() builds a new expect from the real one: wrap its result too, or a suite that merges its
// custom matchers would have none of its assertions recorded.
const mergeExpects = MODE !== 'off' && typeof real.mergeExpects === 'function'
  ? (...list) => watched(real.mergeExpects(...list)) : real.mergeExpects;
module.exports = { ...real, test, expect, mergeExpects, default: test };
