'use strict';
// Baseline only: wraps `expect` so that when an assertion on a locator passes, we record
// the text it checked. That text tells the planner which response field the test depends on.
const isLocator = v => v && typeof v === 'object' && typeof v.evaluateAll === 'function' && typeof v.page === 'function';

// innerText of an element the browser is not rendering at that instant falls back to textContent, which
// runs cell texts together ("ctx_123TextGlobal"), so a value no longer stands as a word. The leaf elements'
// texts joined by newlines are recorded beside it.
async function captureText(locator) {
  try {
    return await locator.evaluateAll(els => els.slice(0, 20).flatMap(e => {
      // A checkbox, radio or switch says nothing by its value ("on"); what it is about is the row it sits in.
      const type = (e.getAttribute && (e.getAttribute('type') || '')).toLowerCase();
      const role = (e.getAttribute && e.getAttribute('role')) || '';
      if (type === 'checkbox' || type === 'radio' || /^(checkbox|radio|switch)$/.test(role)) {
        const row = e.closest('tr,[role="row"],li,[role="listitem"],[role="option"]');
        if (row) e = row; else return [];
      } else if (('value' in e) && typeof e.value === 'string' && e.value) return [e.value];
      const text = e.innerText || e.textContent || '';
      if (!e.children || !e.children.length) return [text];
      const leaves = [];
      for (const x of e.querySelectorAll('*')) {
        if (x.children.length) continue;
        const t = (x.textContent || '').trim();
        if (t) leaves.push(t);
        if (leaves.length >= 50) break;
      }
      const joined = leaves.join('\n');
      return joined && joined !== text.trim() ? [text, joined] : [text];
    }));
  } catch { return []; }
}

// What a checkbox, switch or button is called: its label, and the names in its markup. A page shows a setting's true/false
// without any text a response could hold, so the planner matches these to the field's name.
const STATE_CHECK = /^(toBeChecked|toBeEnabled|toBeDisabled|toBeEditable)$/;
async function captureLabel(locator) {
  try {
    return await locator.evaluateAll(els => els.slice(0, 1).map(e => [
      e.getAttribute('aria-label'), ...[...(e.labels || [])].map(l => l.innerText || l.textContent),
      /^(BUTTON|A)$/.test(e.tagName) || e.getAttribute('role') ? e.innerText : '',
      ...String(e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => id && document.getElementById(id)?.textContent),
      e.getAttribute('name'), e.id, e.getAttribute('data-testid'),
    ].map(t => String(t || '').trim()).filter(t => t && t.length <= 80).join('\n')));
  } catch { return []; }
}

// Strings the test itself wrote as the expected value: toContainText('Static'), toHaveText(['a', 'b']).
const expectedStrings = args => {
  const out = [];
  for (const a of args.slice(0, 2)) {
    if (typeof a === 'string') out.push(a);
    else if (Array.isArray(a)) for (const x of a.slice(0, 20)) if (typeof x === 'string') out.push(x);
  }
  return out.filter(t => t.trim().length >= 3 && t.length <= 200);
};
// Plain values: expect(status).toBe('Failed'), expect(labels).toEqual([...]).
const plainStrings = v => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.slice(0, 20).filter(x => typeof x === 'string') : [])
  .filter(t => t.trim().length >= 3 && t.length <= 200);

const COMPARING = /^(toBe|toEqual|toStrictEqual|toContain|toContainEqual|toMatch|toMatchObject|toHaveProperty)$/;

// The locator as Playwright writes it (getByRole('listitem').first()), for fix suggestions. Older
// Playwright versions print an object; then there is no locator to suggest.
const locatorString = l => { try { const s = String(l); return /^(page\.)?[a-zA-Z]+\(/.test(s) ? s : undefined; } catch { return undefined; } };
// Where the test called expect(): the first stack frame outside mustfail and node_modules.
const HERE = __dirname;
function callSite() {
  const stack = String(new Error().stack || '').split('\n').slice(1);
  for (const f of stack) {
    const m = /\(?((?:file:\/\/)?[^()]+?):(\d+):\d+\)?\s*$/.exec(f.trim());
    if (!m) continue;
    let file = m[1].replace(/^at\s+/, '');
    if (file.startsWith('file://')) { try { file = require('url').fileURLToPath(file); } catch { continue; } }
    if (!require('path').isAbsolute(file) || file.startsWith(HERE) || /[\\/]node_modules[\\/]/.test(file)) continue;
    return `${file}:${m[2]}`;
  }
  return undefined;
}

function wrapMatchers(matchers, actual, onPass, locator, sent) {
  return new Proxy(matchers, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (prop === 'not') return wrapMatchers(value, actual, (texts, m, kind, where) => onPass(texts, 'not.' + m, kind, where), locator, sent);
      if (typeof value !== 'function') return value;
      return function (...args) {
        const result = value.apply(target, args);
        if (!locator) {
          // The subject is a request the page sent (or a value inside one): the test checks what the app
          // sends, which no server fault can change. Recorded with the endpoint, not linked to responses.
          const hit = sent && sent(actual);
          if (hit) { onPass([hit.key], String(prop), 'request'); if (hit.whole) return result; }
          if (result && typeof result.then === 'function') return result;
          if (prop === 'toHaveLength' && args[0] > 0) onPass([String(args[0])], String(prop), 'count');
          // Only comparisons say what value the test expects; toBeTruthy(id) says nothing.
          if (!COMPARING.test(String(prop))) return result;
          const texts = plainStrings(actual);
          if (texts.length) onPass(texts, String(prop), 'value');
          return result;
        }
        if (result && typeof result.then === 'function') {
          const where = { loc: locatorString(actual), at: callSite() };
          return result.then(async out => {
            onPass(await captureText(actual), String(prop), undefined, where);
            if (STATE_CHECK.test(String(prop))) {
              const label = (await captureLabel(actual)).filter(Boolean);
              // The locator may name it where the markup does not, so an unnamed one is recorded by its locator.
              if (label.length || where.loc) onPass(label.length ? label : ['?'], String(prop), 'state', where);
            }
            const exp = expectedStrings(args);
            if (exp.length) onPass(exp, String(prop), 'expected');
            // toHaveCount(3) counts rows; toHaveCount(0) checks something is gone, and so counts none.
            if (prop === 'toHaveCount' && args[0] > 0) onPass([String(args[0])], String(prop), 'count');
            return out;
          });
        }
        return result;
      };
    },
  });
}

function wrapExpect(realExpect, onPass, sent) {
  return new Proxy(realExpect, {
    apply(target, thisArg, args) {
      const matchers = Reflect.apply(target, thisArg, args);
      return wrapMatchers(matchers, args[0], onPass, isLocator(args[0]), sent);
    },
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (prop === 'soft') return wrapExpect(value, onPass, sent);
      if ((prop === 'configure' || prop === 'extend') && typeof value === 'function') {
        return (...args) => wrapExpect(value.apply(target, args), onPass, sent);
      }
      return value;
    },
  });
}

module.exports = { wrapExpect, _internal: { locatorString, callSite } };
