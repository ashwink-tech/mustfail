'use strict';
// `mustfail prove`: what a test's runs with and without the branch's change say about it. Works on the reporter's rows.
const { assertionFailed } = require('./runs');
const { isLocalUrl } = require('./target');

// Nothing answered at the address: that says the app is down, not that the test noticed a bug.
const NO_ANSWER = /net::ERR_(CONNECTION|ADDRESS|NAME|EMPTY_RESPONSE|TIMED_OUT|INTERNET)|NS_ERROR_(CONNECTION|NET|UNKNOWN_HOST)|Could not connect to|\bECONN(REFUSED|RESET)\b|\bENOTFOUND\b/;

/** An origin, with the names this machine goes by made one: localhost:3000 and 127.0.0.1:3000 are the same app. */
function originOf(url) {
  const u = new URL(url);
  const host = ['127.0.0.1', '[::1]', '0.0.0.0'].includes(u.hostname) ? 'localhost' : u.hostname;
  return `${u.protocol}//${host}${u.port ? `:${u.port}` : ''}`;
}
const visited = (rows, url) => rows.some(r => (r.visited?.origins || []).some(o => originOf(o) === originOf(url)));

const failed = r => r.status !== 'passed';

/**
 * One test's verdict: 'fails' (without the change, and passes with it), 'passes' (without it too), or 'unclear' with
 * the reason. `before` and `after` are its rows from the copy without the change and the one with it.
 */
function judge(before, after, urls) {
  const unclear = reason => ({ verdict: 'unclear', reason });
  const all = [...before, ...after];
  const firstError = rows => { const e = rows.find(r => r.error)?.error; return e ? `: ${e}` : ''; };
  if (all.some(r => r.expectedFail)) return unclear('Marked test.fail(), so failing is its normal result.');
  if (!after.length || after.some(r => r.status === 'skipped')) return unclear('Skipped on the app with the change.');
  if (after.every(failed)) return unclear(`Fails on the app with the change too${firstError(after)}`);
  if (after.some(failed)) return unclear(`Passes only some of the time on the app with the change${firstError(after)}`);
  if (!before.length || before.some(r => r.status === 'skipped')) {
    return unclear(before.some(r => r.serial) ? 'Skipped on the app without the change: a test before it in its serial group failed.' : 'Skipped on the app without the change.');
  }
  const down = before.find(r => failed(r) && NO_ANSWER.test(r.error || ''));
  if (down) return unclear(`An address did not answer while it ran on the app without the change: ${down.error}`);
  if (before.some(r => failed(r) && (!r.visited || r.visited.bodyStarted === false))) {
    return unclear(`Stopped in its setup on the app without the change, before the test itself began${firstError(before)}`);
  }
  if (all.some(r => !r.visited)) return unclear('mustfail could not see which copy of the app it used: its `test` does not come from @playwright/test.');
  if (visited(before, urls.after)) return unclear(`Used ${originOf(urls.after)}, the app with the change, in both runs. Give it paths ("/cart") rather than full addresses.`);
  if (visited(after, urls.before)) return unclear(`Used ${originOf(urls.before)}, the app without the change, in both runs. Give it paths ("/cart") rather than full addresses.`);
  if (before.every(r => !failed(r))) return { verdict: 'passes', reason: 'Passes on the app without the change too.' };
  if (!before.every(failed)) return unclear(`Passes only some of the time on the app without the change${firstError(before)}`);
  const checks = before.every(assertionFailed), at = before[0].errorAt;
  return { verdict: 'fails', by: checks ? 'assertion' : 'step',
    reason: `${checks ? 'A check failed' : 'Stopped at a step (a click or a wait), not at a check,'} on the app without the change${at ? ` at ${at}` : ''}${firstError(before)}` };
}

/** Every test of both runs, judged. `edited(row)`: whether the branch wrote or edited the test itself. */
function proof(before, after, { urls, edited }) {
  const tests = new Map();
  const support = new Set([...(before.setupProjects || []), ...(after.setupProjects || [])]);
  for (const [side, run] of [['before', before], ['after', after]]) {
    for (const row of run.rows) {
      if (support.has(row.project)) continue;
      if (!tests.has(row.key)) tests.set(row.key, { before: [], after: [] });
      tests.get(row.key)[side].push(row);
    }
  }
  const results = [...tests.entries()].map(([key, runs]) => {
    const { project, title, file, line } = runs.after[0] || runs.before[0];
    return { key, project, title, file, line, edited: edited({ file, line }), ...judge(runs.before, runs.after, urls) };
  }).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  return { results, notes: notes(before, after, results, urls) };
}

/** What a reader must know before trusting the verdicts. */
function notes(before, after, results, urls) {
  const out = [];
  if (results.some(r => r.verdict === 'fails') && !before.rows.some(r => r.status === 'passed' && !(before.setupProjects || []).includes(r.project))) {
    out.push(`No test passed on the app without the change. Open ${urls.before} and check that it works: a broken copy fails every test.`);
  }
  // The page is the old one, but a server both copies call holds one version only.
  const own = [originOf(urls.before), originOf(urls.after)];
  const origins = rows => new Set(rows.flatMap(r => r.visited?.origins || []).filter(isLocalUrl).map(originOf));
  const later = origins(after.rows);
  const shared = [...origins(before.rows)].filter(o => later.has(o) && !own.includes(o));
  if (shared.length) out.push(`Both copies used ${shared.join(', ')}. If your change is in there, it was in place both times and these results say nothing about it.`);
  return out;
}

/** The exit code of --require-proof: 0 with a test that fails without the change, 2 when no test could be judged. */
function requiredCode(results) {
  if (results.some(r => r.verdict === 'fails')) return 0;
  const own = results.filter(r => r.edited);
  return own.length && own.every(r => r.verdict === 'unclear') ? 2 : 1;
}

module.exports = { proof, requiredCode, originOf, _internal: { judge } };
