'use strict';
// Fix suggestions: after grading, turns what the planner kept for each test (evidence.js) into code for tests graded
// below strong. Suggestions never change a grade: they only read what the baseline recorded.
const fs = require('fs');
const path = require('path');
const { pathLabel, shortEndpoint } = require('./shared');
const { FIXABLE } = require('./grades');
const { stampEdits } = require('./fix');

const quote = v => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const field = (endpoint, p) => pathLabel(p || []) ? `\`${pathLabel(p)}\` in ${shortEndpoint(endpoint)}` : `the response of ${shortEndpoint(endpoint)}`;

// The source line of an assertion, rewritten to check the value. Null when the call spans lines or the
// matcher cannot be found once on the line: then the suggestion falls back to a fresh assertion.
function rewriteLine(at, from, to, value, rootDir, arg) {
  const m = /^(.*):(\d+)$/.exec(at || ''); if (!m) return null;
  let lines; try { lines = fs.readFileSync(path.resolve(rootDir || '.', m[1]), 'utf8').split(/\r?\n/); } catch { return null; }
  const line = lines[+m[2] - 1]; if (line == null) return null;
  const re = new RegExp(`\\.${from}\\(([^()]*)\\)`, 'g');
  const hits = line.match(re); if (!hits || hits.length !== 1) return null;
  const after = line.replace(re, (_, args) => `.${to}(${arg || quote(value)}${args.trim() ? ', ' + args.trim() : ''})`);
  return { before: line.trim(), after: after.trim(), edits: [{ op: 'replace', at, before: line, after }] };
}

// How a waitForResponse picks out a request: GraphQL by operation name in the body, REST by path.
function matchRequest(endpoint, v = 'r') {
  const [method, rest = ''] = endpoint.split(' ');
  if (rest.includes('#')) return `(${v}.request().postData() ?? '').includes(${quote(rest.split('#')[1])})`;
  return `${v}.url().includes(${quote(urlStem(endpoint))}) && ${v}.request().method() === ${quote(method)}`;
}

// The URL part a waitForResponse can match on: the path, with ids turned back into a wildcard-free stem.
function urlStem(endpoint) {
  const [, rest = ''] = endpoint.split(' ');
  let p = rest.split('#')[0]; try { p = new URL(p).pathname; } catch {}
  return p.split('/:id')[0].split('/:n')[0] || '/';
}

// A test whose every assertion is a checkbox or enabled state is about that state; a text check is beside the point.
const STATE_ONLY = /^(not\.)?(toBeChecked|toBeEnabled|toBeDisabled|toBeEditable)$/;

// The whole statement around a line: back to the line that starts it (await / const / expect), forward
// to the line that ends with ';'. Null when it runs longer than 8 lines either way.
function statementAt(lines, idx) {
  let start = idx;
  while (start > 0 && idx - start < 8 && !/^\s*(await|const|let|expect|return)\b/.test(lines[start]) && /^\s*[.)]/.test(lines[start])) start--;
  let end = idx;
  while (end < lines.length - 1 && end - idx < 8 && !/;\s*$/.test(lines[end])) end++;
  if (!/;\s*$/.test(lines[end] || '')) return null;
  return { start, end, text: lines.slice(start, end + 1).join('\n') };
}

const readLines = (file, rootDir) => { try { return fs.readFileSync(path.resolve(rootDir || '.', file), 'utf8').split(/\r?\n/); } catch { return null; } };
const splitAt = at => { const m = /^(.*):(\d+)$/.exec(at || ''); return m ? { file: m[1], line: +m[2] } : null; };

// How the test reaches its page, read from its source: `page` when it takes the page fixture, else the
// expression it uses most (`pageManager.page`, `tasksPage.page`), else a page object fixture's `.page`.
function pageExpr(r, rootDir) {
  const lines = readLines(r.file, rootDir);
  if (!lines) return 'page';
  const body = [];
  for (let i = r.line - 1; i < lines.length && body.length < 200; i++) {
    if (i > r.line - 1 && /^\s*test(\.\w+)?\(\s*['"`]/.test(lines[i])) break;
    body.push(lines[i]);
  }
  const text = body.join('\n');
  const sig = /async\s*\(\s*\{([^}]*)\}/.exec(text);
  const fixtures = sig ? sig[1].split(',').map(x => x.split(':')[0].trim()).filter(Boolean) : [];
  if (fixtures.includes('page') || /\bconst\s*\{[^}]*\bpage\b[^}]*\}\s*=/.test(text)) return 'page';
  const counts = new Map();
  for (const m of text.matchAll(/\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.page\b(?![\w$(])/g)) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  const best = [...counts].sort((x, y) => y[1] - x[1])[0];
  if (best) return `${best[0]}.page`;
  const po = fixtures.find(f => /Page$|^pageManager$/.test(f));
  if (po) return `${po}.page`;
  // A test that never names its page (it calls n8n.canvas.addNode): how one of its own fixtures reaches the
  // page elsewhere in its file, then in the spec files beside it.
  const viaFixture = text => {
    const c = new Map();
    for (const f of fixtures) for (const m of text.matchAll(new RegExp(`\\b${f.replace(/\$/g, '\\$')}\\.page\\b(?![\\w$(])`, 'g'))) c.set(f, (c.get(f) || 0) + 1);
    return [...c].sort((x, y) => y[1] - x[1])[0]?.[0];
  };
  let f = viaFixture(lines.join('\n'));
  if (!f && fixtures.length) {
    const dir = path.dirname(path.resolve(rootDir || '.', r.file));
    let names = []; try { names = fs.readdirSync(dir).filter(n => /\.(spec|test)\.[cm]?[jt]sx?$/.test(n)).slice(0, 50); } catch {}
    const all = names.map(n => { try { return fs.readFileSync(path.join(dir, n), 'utf8'); } catch { return ''; } }).join('\n');
    f = viaFixture(all);
  }
  return f ? `${f}.page` : 'page';
}

// The line a write-gated test stopped on when its save failed, rewritten so the stop is an assertion.
// Returns { at, before, code, why } or a text-only suggestion; null when nothing in the source fits.
const WAIT_STATE = { visible: 'toBeVisible', attached: 'toBeAttached', hidden: 'toBeHidden', detached: 'not.toBeAttached' };
function stopFix(stop, rootDir) {
  if (!stop || !stop.at) return null;
  for (const at of [stop.at, ...(stop.frames || [])]) {
    const loc = splitAt(at); if (!loc) continue;
    const lines = readLines(loc.file, rootDir); if (!lines) continue;
    const line = lines[loc.line - 1]; if (line == null) continue;
    // locator.waitFor(...)  ->  expect(locator).toBeVisible(...)
    const w = /^(\s*)(?:await\s+)?(.+?)\.waitFor\(\s*(\{[^{}]*\})?\s*\)\s*;?\s*$/.exec(line);
    if (w) {
      const opts = w[3] || '';
      const state = (/state:\s*['"](\w+)['"]/.exec(opts) || [])[1] || 'visible';
      const matcher = WAIT_STATE[state]; if (!matcher) continue;
      const rest = opts.replace(/state:\s*['"]\w+['"]\s*,?\s*/, '').replace(/,\s*\}/, ' }').replace(/^\{\s*\}$/, '');
      const code = `await expect(${w[2]}).${matcher}(${rest.trim() === '{ }' ? '' : rest.trim()});`;
      return { at, before: line.trim(), code, edits: [{ op: 'replace', at, before: line, after: w[1] + code }],
        why: `When its save failed it stopped at ${at} on a wait that timed out, and mustfail counts only a failed expect as a check. Make that wait an assertion.` };
    }
    // waitForURL(...)  ->  expect(page).toHaveURL(...)
    const u = /^(\s*)(?:await\s+)?([\w$.]+)\.waitForURL\((.*)\)\s*;?\s*$/.exec(line);
    if (u) return { at, before: line.trim(), code: `await expect(${u[2]}).toHaveURL(${u[3]});`,
      edits: [{ op: 'replace', at, before: line, after: `${u[1]}await expect(${u[2]}).toHaveURL(${u[3]});` }],
      why: `When its save failed it stopped at ${at} waiting for a URL. Make that wait an assertion.` };
    // waitForResponse(... && r.ok()): the wait only resolves on success, so a failed save is a timeout.
    if (/waitForResponse\(/.test(line)) {
      const okRe = /\s*&&\s*([\w$]+)\.(ok\(\)|status\(\)\s*={2,3}\s*20\d)|([\w$]+)\.(ok\(\)|status\(\)\s*={2,3}\s*20\d)\s*&&\s*/;
      // The condition may sit on its own line after a line ending in `&&` (multi-line predicates).
      const okAlone = /^(\s*)([\w$]+)\.(ok\(\)|status\(\)\s*={2,3}\s*20\d)\s*(,?)\s*$/;
      for (let i = loc.line - 1; i < Math.min(lines.length, loc.line + 8); i++) {
        let pred = null;
        if (okAlone.test(lines[i]) && i > 0 && /&&\s*$/.test(lines[i - 1])) {
          const tail = okAlone.exec(lines[i])[4];
          const merged = lines[i - 1].replace(/\s*&&\s*$/, tail);
          pred = { at: `${loc.file}:${i}`, before: `${lines[i - 1].trim()}\n${lines[i].trim()}`, after: merged.trim(),
            edits: [{ op: 'replace', at: `${loc.file}:${i}`, before: lines[i - 1], after: merged }, { op: 'delete', at: `${loc.file}:${i + 1}`, before: lines[i] }] };
        } else if (okRe.test(lines[i])) {
          const after = lines[i].replace(okRe, '');
          pred = { at: `${loc.file}:${i + 1}`, before: lines[i].trim(), after: after.trim(), edits: [{ op: 'replace', at: `${loc.file}:${i + 1}`, before: lines[i], after }] };
        }
        if (!pred) continue;
        // The variable the response ends up in: `const x = await page.waitForResponse(` or `const x = await promiseVar;`.
        const direct = /(?:const|let)\s+([\w$]+)\s*=\s*await\s+[\w$.]+\.waitForResponse\(/.exec(lines[loc.line - 1]);
        let promiseVar = (/(?:const|let)\s+([\w$]+)\s*=\s*[\w$.]+\.waitForResponse\(/.exec(lines[loc.line - 1]) || [])[1];
        let resVar = direct ? direct[1] : null;
        let resAt = direct ? loc.line : null;
        if (!resVar) for (let k = Math.max(0, i - 8); k <= i && !promiseVar; k++) {
          const pm = /(?:const|let)\s+([\w$]+)\s*=\s*[\w$.]+\.waitForResponse\(/.exec(lines[k]); if (pm) promiseVar = pm[1];
        }
        if (!resVar && promiseVar) for (let j = i; j < Math.min(lines.length, i + 25); j++) {
          const m = new RegExp(`(?:const|let)\\s+([\\w$]+)\\s*=\\s*await\\s+${promiseVar.replace(/\$/g, '\\$')}\\s*;`).exec(lines[j]);
          if (m) { resVar = m[1]; resAt = j + 1; break; }
        }
        const check = resVar ? `expect(${resVar}.ok()).toBe(true);` : null;
        // A direct `const r = await page.waitForResponse(` spans lines: the check goes after its closing line.
        let insAt = resAt;
        if (resVar && direct) { insAt = null; for (let j = i; j < Math.min(lines.length, i + 10); j++) if (/^\s*\)\s*;\s*$|\}\s*\)\s*;\s*$/.test(lines[j])) { insAt = j + 1; break; } }
        const edits = check && insAt ? [...pred.edits, { op: 'insert-after', at: `${loc.file}:${insAt}`, before: lines[insAt - 1], text: check }] : null;
        return { at: pred.at, before: pred.before, code: pred.after + (check ? `\n// then, once ${resVar} is awaited:\n${check}` : ''), ...(edits ? { edits } : {}),
          why: `When its save failed it stopped at ${pred.at}: the wait only matches a successful response, so a failed save is a timeout and mustfail cannot count it as a check. Match any response, then assert that it succeeded${check ? '' : ' (expect(response.ok()).toBe(true))'}.` };
      }
    }
    // An action that timed out on something that only appears after a successful save (the Close button
    // of a "Saved" toast): the click is the test's only check, and a timeout is not an assertion.
    // The statement may span lines (await page\n.getByLabel(...)\n.click();).
    const stmt = statementAt(lines, loc.line - 1);
    const act = stmt && /^(\s*)await\s+([\s\S]+?)\.(click|dblclick|check|uncheck|fill|press|hover|tap|selectOption|setChecked)\(([\s\S]*)\)\s*;?\s*$/.exec(stmt.text);
    if (act && /timeout|Test ended|waiting for/i.test(stop.error || '') && !/^page$/.test(act[2].trim())) {
      const target = act[2].replace(/\s*\n\s*/g, '');
      const at2 = `${loc.file}:${stmt.start + 1}`;
      const code = `await expect(${target}).toBeVisible();`;
      return { at: at2, before: stmt.text.trim().replace(/\s*\n\s*/g, ''), code: `${code}\n${stmt.text.trim().replace(/\s*\n\s*/g, '')}`,
        edits: [{ op: 'insert-before', at: at2, before: lines[stmt.start], text: code }],
        why: `When its save failed it hung at ${at2}: the ${act[3]} waited for an element that only appears after a successful save, until the test timed out. A timeout is not an assertion. Assert the element is visible first, so a failed save fails there, at once.` };
    }
    // A plain Error thrown by a helper (a retry that swallows its expect, then throws its own message).
    // Not a Playwright call's own error (page.waitForRequest: Target page closed): that is the page
    // reacting to the failed save, and there is no retry to unwrap.
    const pwError = /^\s*(?:Error:\s*)?[a-z]\w*\.[a-z]\w*:\s/.test(stop.error || '');
    if (/\bthrow\s+new\s+Error\b|\bthrow\b/.test(line) || (stop.kind === 'action' && !/Timeout/i.test(stop.error || '') && !pwError && at === stop.at)) {
      const caller = (stop.frames || []).find(f => f !== at && splitAt(f) && splitAt(f).file !== loc.file);
      return { at, before: line.trim(),
        why: `When its save failed it stopped at ${at}${caller ? ` (called from ${caller})` : ''} on a plain Error${stop.error ? ` (${String(stop.error).replace(/^Error:\s*/, '').slice(0, 90)})` : ''}, not a failed expect, so mustfail cannot count it as a check. Let the last attempt fail through expect there (for a retry helper, run its check once more without catching it).` };
    }
  }
  return null;
}

// The variable a test builds a value in: `const name = \`My account ${nanoid()}\`` or `'Updated-' + Date.now()`.
// Longest literal prefix wins; one in the test's own body before one elsewhere in the file. Null if none.
function valueVar(value, r, rootDir) {
  const lines = readLines(r.file, rootDir) || [];
  const v = String(value);
  const find = text => {
    let best = null;
    for (const m of text.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*(?:`([^`$]*)\$\{|(['"])([^'"]*)\3\s*\+)/g)) {
      const pre = m[2] !== undefined ? m[2] : m[4];
      if (!pre || pre.trim().length < 3 || !v.startsWith(pre)) continue;
      if (!best || pre.length > best.pre.length) best = { name: m[1], pre };
    }
    return best && best.name;
  };
  return find(lines.slice(Math.max(0, r.line - 1), r.line + 200).join('\n')) || find(lines.join('\n')) || null;
}
// A value stamped with Date.now() (Updated-1796486857024) differs every run, so the code must use the
// variable the test built it from. Returns that variable; null when the value is not stamped, undefined
// when stamped but no variable was found.
function stampVar(value, r, rootDir) {
  if (!/\d{10,13}/.test(String(value))) return null;
  return valueVar(value, r, rootDir) || undefined;
}
// A locator that names something by a stamped value (a row called 'item_1796521629158_02i09o') must
// use the test's variable too, or it breaks on the next run. Returns the locator, or null to drop it.
function locArg(loc, r, rootDir) {
  // A locator recorded with a line break in a string (from an older scan) is not valid code.
  if (/\n/.test(loc || '')) return null;
  const m = /'([^']*\d{10,13}[^']*)'/.exec(loc || '');
  if (!m) return loc;
  const v = stampVar(m[1].replace(/\\'/g, "'"), r, rootDir);
  return v ? loc.replace(m[0], v) : null;
}

// The argument for a value matcher: the literal, or the test's variable for a stamped value. Null for a
// value that changed between baseline runs and that no variable in the test holds: a literal would fail
// on the next run, and the value comes from a helper, so there is nothing honest to suggest.
function valueArg(value, r, rootDir, varies) {
  const v = stampVar(value, r, rootDir);
  if (v) return { arg: v, note: '' };
  if (v === undefined) return { arg: quote(value), note: ` This value carries a timestamp from this run: use the variable the test builds it from.` };
  if (varies) { const w = valueVar(value, r, rootDir); return w ? { arg: w, note: '' } : null; }
  return { arg: quote(value), note: '' };
}

function suggestFor(r, plan, rootDir) {
  const meta = plan.info?.[r.key] || {};
  const fixes = meta.fixes || {};
  const out = [];
  const lead = r.grade === 'no data check' ? 'If this test should check data: ' : '';
  const pg = pageExpr(r, rootDir);
  const onPage = loc => `${pg}.${loc}`;
  if (r.grade === 'write-gated') { const f = stopFix(r.stoppedAt, rootDir); if (f) out.push({ kind: 'assert-not-wait', ...f }); }
  for (const u of fixes.upgrades || []) {
    const va = valueArg(u.value, r, rootDir, u.varies);
    if (!va) continue;
    const rw = rewriteLine(u.at, u.from, u.to, u.value, rootDir, va.arg);
    // A locator that finds the element by this very value (getProjectRow(draft1), filter({ hasText }))
    // already fails when the value is wrong: checking it again adds nothing.
    const target = rw ? rw.before.slice(0, rw.before.lastIndexOf(`.${u.from}(`)) : u.loc;
    if (new RegExp(`(^|[^\\w$'"])${va.arg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w$])`).test(target) || target.includes(u.value) || (u.loc || '').includes(u.value)) continue;
    // Without the source line to rewrite, the check is a new line with the recorded locator: it must not
    // carry a value stamped by this run.
    const fallbackLoc = rw ? null : locArg(u.loc, r, rootDir);
    if (!rw && !fallbackLoc) continue;
    out.push({ kind: 'check-value', at: u.at,
      why: `${lead}${u.at} only checks that the element is there. It showed ${quote(u.value)}, which is ${field(u.endpoint, u.path)}. Check the value instead.${va.note}`,
      ...(rw ? { before: rw.before, code: rw.after, edits: rw.edits } : { code: `await expect(${onPage(fallbackLoc)}).${u.to}(${va.arg});`,
        edits: [{ op: 'insert-end-of-test', file: r.file, line: r.line, text: `await expect(${onPage(fallbackLoc)}).${u.to}(${va.arg});` }] }) });
  }
  // The test's own write failed (in the blackout run, or its own fail-write run) and it stayed green.
  // Every fail-write the planner gave a test is a write made in its body (setup-only writes are left out).
  const ownWrite = r.ownWriteSurvived || (r.grade === 'decorative'
    ? (plan.tests?.[r.key]?.faults || []).find(f => f && f.op === 'fail-write')?.endpoint : null);
  const expects0 = meta.expects || [];
  // Only checkbox state, and its save can fail unnoticed: the page shows the state it set itself
  // (optimistic UI). Reloading shows what the server kept.
  const statesHere = (fixes.states || []).filter(a => splitAt(a.at)?.file === r.file);
  if (ownWrite && statesHere.length && expects0.length && expects0.every(m => STATE_ONLY.test(m))) {
    const st = statesHere[statesHere.length - 1];
    const line = (readLines(r.file, rootDir) || [])[splitAt(st.at).line - 1];
    if (line && /expect\(/.test(line)) out.push({ kind: 'check-persists', at: st.at,
      why: `${lead}It stayed green when its own ${shortEndpoint(ownWrite)} failed: it only checks the state the page set itself. Reload after ${st.at} and check the state again, so a save that failed shows.`,
      code: `await ${pg}.reload();\n${line.trim()}`,
      edits: [{ op: 'insert-after', at: st.at, before: line, text: `await ${pg}.reload();\n${line.trim()}` }] });
  }
  // It may pass with no data: the page's data list was emptied and it stayed green (or it checks nothing).
  const main = meta.mainList;
  const listFix = (fixes.lists || []).find(L => main && L.endpoint === main.endpoint && JSON.stringify(L.path) === JSON.stringify(main.path)) || (fixes.lists || [])[0];
  // Only when emptying a list actually left it green (or it checks nothing at all).
  if (listFix && (r.emptyListSurvived || r.grade === 'decorative') && !expects0.some(m => /toHaveCount/.test(m))) {
    out.push({ kind: 'check-count',
      why: `${lead}It can pass with no data: the page showed ${listFix.n} rows of ${field(listFix.endpoint, listFix.path)} and nothing checks there is at least one. This catches an empty list only; to catch wrong data too, also check a value in a row.`,
      code: `await expect(${pg}.${listFix.loc}).not.toHaveCount(0);`,
      edits: [{ op: 'insert-end-of-test', file: r.file, line: r.line, text: `await expect(${pg}.${listFix.loc}).not.toHaveCount(0);` }] });
  } else if (r.halveSurvived) {
    // Experimental halve-list: it fails on an empty list, but half the rows were dropped and it stayed green.
    // Only after the not-empty check above: that one is the bigger gap, and `mustfail fix` can apply it.
    // For the list it cut, or none: no guessing at another. A `not.toHaveCount(0)` the test already has (the fix
    // above, applied) does not stand in for it; an exact count does, and then there is no halveSurvived.
    const hl = meta.halveList;
    const halfFix = hl && (fixes.lists || []).find(L => L.endpoint === hl.endpoint && JSON.stringify(L.path) === JSON.stringify(hl.path));
    if (halfFix) out.push({ kind: 'check-row-count',
      why: `${lead}It stayed green with half the rows of ${field(halfFix.endpoint, halfFix.path)} missing: nothing checks how many rows the page shows. The page showed ${halfFix.n} in baseline. If that number is fixed for this test's data, check it; if it changes from run to run, check a value in a later row instead.`,
      // No edits: whether the count is fixed for the test's data is a judgment, so `mustfail fix` leaves it.
      code: `await expect(${pg}.${halfFix.loc}).toHaveCount(${halfFix.n});` });
  }
  if (ownWrite) {
    out.push({ kind: 'check-write', endpoint: ownWrite,
      why: `${lead}It stayed green when its own ${shortEndpoint(ownWrite)} failed. Wait for that response and check it succeeded (start waiting before the action that sends it).`,
      code: `const saved = ${pg}.waitForResponse(r => ${matchRequest(ownWrite)});\n// ...the click or submit that saves...\nexpect((await saved).ok()).toBe(true);` });
  }
  const expects = meta.expects || [];
  const stateOnly = expects.length > 0 && expects.every(m => STATE_ONLY.test(m));
  // A write-gated test already stops on its save; what it lacks is a check of the row that save made.
  // A value that was on the page before it acted says nothing about that, so only created values count.
  // A value some assertion already finds its element by (getProjectRow(draft1) prints as
  // filter({ hasText: 'Draft1-...' })) is already checked: a wrong value fails that lookup.
  const lookedUp = v => (fixes.lookups || []).some(l => l.includes(v));
  const pageValues = (fixes.shown || []).filter(s => (r.grade !== 'write-gated' || s.created) && !lookedUp(s.value));
  for (let s of stateOnly ? [] : pageValues) {
    const from = s.saved ? `\`${pathLabel(s.path) || '(root)'}\` in the response of ${shortEndpoint(s.endpoint)}, the record the test saved` : field(s.endpoint, s.path);
    const when = !s.saved && s.created ? ', which appeared after the test acted,' : '';
    const va = valueArg(s.value, r, rootDir, s.varies);
    if (!va) continue;
    const loc = locArg(s.loc, r, rootDir);
    if (!loc) continue;
    s = { ...s, loc };
    out.push({ kind: 'add-check',
      why: `${lead}The page showed ${quote(s.value)} (${from})${when} and no assertion checks it.${va.note}`,
      code: `await expect(${onPage(s.loc)}).${s.to}(${va.arg});`,
      ...(va.note ? {} : { edits: [{ op: 'insert-end-of-test', file: r.file, line: r.line, text: `await expect(${onPage(s.loc)}).${s.to}(${va.arg});` }] }) });
  }
  // Most telling first: where it stopped, a value it half-checks, a save it misses. A count check is the
  // gap when emptying the list left the test green; for a test that checks nothing, a value check is
  // stronger (it fails on wrong data too), so the count comes after it.
  const ORDER = r.emptyListSurvived && r.grade !== 'decorative' && r.grade !== 'write-gated'
    ? ['assert-not-wait', 'check-count', 'check-row-count', 'check-value', 'check-persists', 'check-write', 'add-check']
    : ['assert-not-wait', 'check-value', 'check-persists', 'check-write', 'add-check', 'check-count', 'check-row-count'];
  return out.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)).slice(0, 2);
}

// Adds `suggestions` to every result graded below strong that has something to suggest. `since`: when the run started.
function suggest(graded, plan, rootDir, since) {
  for (const r of graded.results) {
    if (!FIXABLE.has(r.grade)) continue;
    const s = suggestFor(r, plan, rootDir);
    if (s.length) r.suggestions = s;
  }
  stampEdits(graded.results, rootDir, since);
  return graded;
}

module.exports = { suggest, _internal: { rewriteLine, urlStem, matchRequest, pageExpr, stopFix, stampVar, valueVar, valueArg, locArg, suggestFor } };
