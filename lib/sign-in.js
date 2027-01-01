'use strict';
// Tests about signing in. mustfail never fails a sign-in call otherwise: every test that signs in first would stop there.
// That leaves a test of the sign-in itself green with every other call failing, which says nothing about it. So a test
// that names signing in gets one more run, in which the sign-in call it makes in its body answers 500.
const { shortEndpoint } = require('./shared');
const { killed, assertionFailed } = require('./runs');

// Words that name the act itself. "Password" or "session" alone does not count: such a test often signs in only to get
// started, and failing that says nothing about what it checks.
const ABOUT = /\b(?:log|sign)(?:s|ged|ging|ed|ing)?[\s-]?(?:in|out|on|off)\b|\bauth\b|authenticat|passkey|\bsso\b|\bsaml\b|\boauth|\b[2m]fa\b|\botp\b|\b(?:wrong|(?:in)?valid|(?:in)?correct|bad|erroneous|blank|empty|missing) (?:user ?name (?:and|or) )?(?:password|credential)/i;
// "Signed in" is a state and "the login page" a place; "signs in" is the act.
const IN = /\b(?:log|sign)(?:s|ging|ing)?[\s-]?(?:in|on)\b(?! (?:page|form|screen|view|link|button|dialog|url))/i, OUT = /\b(?:log|sign)(?:s|ged|ging|ed|ing)?[\s-]?(?:out|off)\b/i;
const titleOf = key => key.split(' › ').slice(2).join(' ').replace(/_/g, ' ');
/** Whether a test's title, its describe titles or its file name say it is about signing in or out. */
const aboutSignIn = (key, file) => ABOUT.test(titleOf(key)) || ABOUT.test((file || '').split(/[\\/]/).pop().replace(/_/g, ' '));

const LEAVES = /(log|sign)-?(out|off)/i, ENTERS = /(log|sign)-?(in|on)\b|callback|session|token/i;
const order = e => LEAVES.test(e.key) ? 2 : ENTERS.test(e.key) ? 0 : 1;
/**
 * The sign-in call the test makes in its body, or null; for a test about signing out, its sign-out call. `about` is set
 * when failing it would say something about the test. Not a call the test answers itself.
 */
function signInOf(key, file, endpoints) {
  const own = endpoints.filter(e => e.auth && e.write && !e.telemetry && e.inBody !== 0 && !(e.mocked && !e.real)).sort((a, b) => order(a) - order(b));
  if (!own.length) return null;
  const named = aboutSignIn(key, file), out = OUT.test(titleOf(key)) && !IN.test(titleOf(key));
  const call = out ? own.find(e => LEAVES.test(e.key)) : own[0];
  const { key: endpoint, status } = call || own[0];
  return { endpoint, ...(status >= 400 ? { refused: status } : {}), ...(named ? { named: true } : {}), ...(named && call ? { about: true } : {}) };
}
const signInFault = ({ endpoint }) => ({ op: 'fail-sign-in', endpoint });

// Grades that rest on the other calls alone. The rest already say more than this run can, or why nothing can be said.
const OPEN = new Set(['decorative', 'no data check', 'unproven']);
/** What the run with a failing sign-in says about a test. Changes `r` in place, like the other runs read at the end. */
function addSignInCheck(r, rows, meta, { helperOf, indexOf }) {
  const s = meta.signIn;
  if (!s) return;
  const where = shortEndpoint(s.endpoint), was = r.grade;
  if (!OPEN.has(was) && !r.noCalls) return;
  const row = rows.find(x => x.fault.op === 'fail-sign-in');
  const usable = row && row.fault.applied > 0 && row.fault.bodyStarted !== false && !row.fault.handlerErrors && row.status !== 'skipped' &&
    !rows.some(x => x.fault.op === 'alone' && killed(x));
  if (!usable) {
    if (was === 'decorative') r.notes.push(`Its sign-in call (${where}) was let through.${s.named ? '' : ' If this test is about signing in, say so in its title, and mustfail fails that call too.'}`);
    return;
  }
  if (row.wavered) r.notes.push(`The run where ${where} returned 500 was repeated and came out differently; the weaker result is counted.`);
  const fault = `${where} returned 500${s.refused ? ` instead of ${s.refused}` : ''}`;
  const keepOld = () => r.noCalls || r.notes.push(was === 'decorative' ? 'Stayed green with every other API call failing.' : `Graded ${was} on its other calls: ${r.reason}`);
  if (!killed(row)) {
    if (s.refused && was !== 'unproven') {
      keepOld();
      r.grade = 'weak';
      r.reason = `Stayed green when ${fault}: any error will do, so it cannot tell a refused sign-in from a server that is down. Check the message.`;
    } else if (was === 'decorative') r.reason = r.reason.replace(/\.$/, `, its own sign-in (${where}) included.`);
    else if (was === 'not measurable') { r.grade = 'decorative'; r.reason = `Stayed green when ${fault}, and it ended before any other API call.`; }
    else r.notes.push(`Stayed green when ${fault}.`);
    return;
  }
  keepOld();
  r.decidedBy = indexOf(row);
  r.evidence = row.error;
  if (!assertionFailed(row)) {
    r.grade = 'write-gated';
    r.reason = `Fails when ${fault}, but only because a wait timed out: no assertion checked the result.`;
    return;
  }
  const h = helperOf(row);
  r.grade = 'strong';
  r.reason = `Failed when ${fault}${h ? `, but the assertion that failed is in a helper (${h.name ? h.name + ', ' : ''}${h.at}), not in the test` : ''}.`;
  if (h) r.via = 'helper';
}

module.exports = { signInOf, signInFault, addSignInCheck, aboutSignIn };
