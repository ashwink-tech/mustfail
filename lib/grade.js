'use strict';
const { pathLabel, isPersistingWrite, shortEndpoint, printable, OUTAGE_TAG } = require('./shared');
const { GRADES } = require('./grades');
const { killed, assertionFailed, isLost, newPageErrors } = require('./runs');
const { helperFinder } = require('./call-site');
const { gradeApiTest } = require('./api-grade');
const { addSignInCheck } = require('./sign-in');

function describeFault(f) {
  const where = shortEndpoint(f.endpoint || '');
  if (f.op === 'fail-write' || f.op === 'fail-sign-in') return `${where} returned 500`;
  if (f.op === 'change-sent') return `the values the page sent in ${where} were wrong`;
  if (f.op === 'skip-delete') return `${where} answered as usual but deleted nothing`;
  if (f.op === 'break-refusal') return `${where} returned 500 instead`;
  if (f.op === 'fill-list') return pathLabel(f.path || []) ? `a row appeared in the empty \`${pathLabel(f.path)}\` of ${where}` : `a row appeared in the empty list of ${where}`;
  if (f.op === 'change-data') return `the values in ${where} were wrong`;
  // A list or value that is the whole response (GET /items answering [...]) has no field name to quote.
  const top = !pathLabel(f.path || []);
  if (f.op === 'empty-list') return top ? `${where} returned an empty list` : `\`${pathLabel(f.path)}\` emptied in ${where}`;
  if (f.op === 'change-rows') return top ? `the text fields in every row of ${where} changed` : `the text fields in every \`${pathLabel(f.path)}\` row changed in ${where}`;
  if (f.op === 'change-value') return top ? `the value ${where} returns changed` : `\`${pathLabel(f.path)}\` changed in ${where}`;
  if (f.op === 'halve-list') return top ? `the second half of the rows of ${where} dropped` : `the second half of the \`${pathLabel(f.path)}\` rows dropped in ${where}`;
  if (f.op === 'flip-booleans' && f.field) return `the true/false field \`${pathLabel(f.path)}\` flipped in ${where}`;
  if (f.op === 'flip-booleans') return top ? `the true/false fields in every row of ${where} flipped` : `the true/false fields in every \`${pathLabel(f.path)}\` row flipped in ${where}`;
  return 'every API call returned 500';
}
// Matchers that only check an element exists or is in some state. When one fails after a fault
// that renamed rows, the test was looking for the row by its name: a wait, not a value check.
const STATE_MATCHER = /^(toBeVisible|toBeHidden|toBeAttached|toBeEnabled|toBeDisabled|toBeChecked|toBeEditable|toBeFocused|toBeInViewport|toBeEmpty)$/;
const failedMatcher = row => ((row.error || '').match(/expect\([^)]*\)\.(?:not\.)?(\w+)/) || [])[1] || '';
// State matchers that read a true/false the page took from the server (a checkbox, an enabled button).
const BOOL_MATCHER = /^(toBeChecked|toBeEnabled|toBeDisabled|toBeEditable)$/;
/**
 * Adds what the page did in the runs a test stayed green through: an error it threw and nothing caught is something the
 * user would have seen break. It explains a grade and never changes one. The error itself goes in `pageError`, not in
 * the reason: it can quote a value from a response, and reasons are uploaded.
 */
function addPageErrors(r, rows, meta) {
  if (r.grade === 'not measurable') return;
  const thrown = row => newPageErrors(row, meta.pageErrors)[0];
  // Not the run with wrong sent values: nothing the page got was changed there, so what it threw has another cause.
  const green = rows.filter(x => x.status === 'passed' && x.fault && x.fault.op !== 'change-sent' && x.fault.applied > 0 && thrown(x));
  const down = green.find(x => x.fault.op === 'blackout');
  if (r.grade === 'decorative' && down) {
    r.reason = r.reason.replace(/\.$/, ', while the page threw an uncaught error.');
    r.pageError = thrown(down);
    return;
  }
  if (!green.length) return;
  r.notes.push(`Stayed green while the page threw an uncaught error, when ${green.map(x => describeFault(x.fault)).join(' and when ')}.`);
  r.pageError = thrown(green[0]);
}

/**
 * What the run with wrong sent values says. Its assertions were handed them and nothing else changed, so a failed one shows
 * the test would catch a page that sends the wrong thing: strong, whatever the server's faults showed. Staying green lowers
 * nothing but a grade that rests on that check alone ('request check'), and only when no other check may be about it.
 */
function addSentCheck(r, rows, meta, { helperOf, indexOf }) {
  const row = rows.find(x => x.fault.op === 'change-sent');
  // Its first failure says nothing when the test fails without a fault too, on its own in its serial group.
  if (!row || !row.fault.applied || row.fault.bodyStarted === false || rows.some(x => x.fault.op === 'alone' && killed(x))) return;
  const where = meta.sent.checked.map(shortEndpoint).join(', ');
  if (row.wavered) r.notes.push(`The run where the values the page sent in ${where} were wrong was repeated and came out differently; the weaker result is counted.`);
  if (killed(row)) {
    if (!assertionFailed(row)) return;
    if (r.grade === 'strong' && !r.via) { r.sentCheck = 'noticed'; r.notes.push(`Also failed when the values the page sent in ${where} were wrong.`); return; }
    const h = helperOf(row);
    if (r.grade === 'strong' && h) { r.sentCheck = 'noticed'; return; }
    r.notes.push(`Graded ${r.grade} on the server's answers alone: ${r.reason}`);
    r.grade = 'strong';
    delete r.via; delete r.stopsOnValue; delete r.stoppedAt; delete r.ownWriteSurvived; delete r.emptyListSurvived; delete r.lost;
    r.reason = `Failed when the values the page sent in ${where} were wrong.`;
    if (h) { r.via = 'helper'; r.reason = `Failed when the values the page sent in ${where} were wrong, but the assertion that failed is in a helper (${h.name ? h.name + ', ' : ''}${h.at}), not in the test.`; }
    r.evidence = row.error;
    r.decidedBy = indexOf(row);
    r.sentCheck = 'noticed';
    return;
  }
  if (row.status !== 'passed') return;
  const missed = `stayed green when the values the page sent in ${where} were wrong`;
  if (meta.sent.unclear) { r.sentUnclear = true; return; }
  r.sentCheck = 'missed';
  if (r.grade === 'decorative' || r.grade === 'no data check' || r.grade === 'weak') {
    r.notes.push(r.reason);
    r.grade = 'weak';
    r.reason = `Checks the request it sent, but ${missed}. Compare them with what the test entered.`;
  } else r.notes.push(`It ${missed}.`);
}

function grade(plan, faultResults) {
  const helperOf = helperFinder(process.env.MUSTFAIL_SOURCE_ROOT || faultResults.rootDir || '');
  const inHelper = row => !!helperOf(row);
  const byKey = new Map();
  for (const r of faultResults.rows) {
    if (!r.fault) continue;
    if (!byKey.has(r.key)) byKey.set(r.key, []);
    byKey.get(r.key).push(r);
  }

  const results = [];
  for (const [key, meta] of Object.entries(plan.info)) {
    const base = { key, title: printable(meta.title), file: meta.file, line: meta.line, project: meta.project, notes: [] };
    if (meta.visibilityOnly) base.notes.push('Only checks that elements are visible, not what they show.');
    if (meta.sleeps) base.notes.push(`Uses waitForTimeout (${meta.sleeps === 1 ? "once" : meta.sleeps + " times"}).`);

    // Tagged as a test of an outage: there is no run with every API call failing, and passing one is what it is for.
    const tagged = !!meta.survivesOutage;
    // Kept in the report: a grade made with the tag and one made without it do not compare (saved.js, compare.js).
    if (tagged || meta.tagIgnored) base.tag = tagged ? 'used' : 'ignored';
    if (tagged) base.notes.push(`Tagged ${OUTAGE_TAG}: not run with every API call failing.`);
    if (meta.tagIgnored) base.notes.push(`Its ${OUTAGE_TAG} tag was not used: that needs a mustfail cloud plan or trial.`);

    if (plan.excluded[key]) { results.push({ ...base, grade: 'not measurable', reason: plan.excluded[key] }); continue; }
    const noAssertions = meta.expects.length === 0;
    if (noAssertions) base.notes.push(`No assertion ran: it can only fail when ${meta.api ? 'its own code throws' : 'a wait or click times out'}.`);

    const allRows = byKey.get(key) || [];
    const alone = allRows.find(r => r.fault.op === 'alone');
    // Its fault runs are on their own too. When one of those got past setup, a setup that broke here was not for want of
    // the tests before it. A retry does not count when a test of the same group ran just before it (lost.js).
    const groupRan = !!meta.serialGroup && ((faultResults.lost || {}).cleaned || []).some(k => (plan.info[k] || {}).serialGroup === meta.serialGroup);
    const setupOnly = alone && alone.fault.bodyStarted === false &&
      allRows.some(r => r !== alone && r.fault.op !== 'clean' && r.fault.bodyStarted && !(r.retried && groupRan));
    if (alone && killed(alone) && !setupOnly) {
      results.push({ ...base, grade: 'not measurable', reason: 'It fails when run on its own, without the tests before it in its serial group, so it depends on them; its fault runs say nothing about its own checks.' });
      continue;
    }
    // The run that hands its assertions wrong sent values changes no traffic, and the one that fails the sign-in says
    // something only about a test of signing in: both are read apart, at the end (addSentCheck, sign-in.js).
    const ran = allRows.filter(r => !['alone', 'clean', 'change-sent', 'fail-sign-in'].includes(r.fault.op));
    // Runs that broke in setup before their fault touched anything (see lost.js) say nothing either way.
    const lostRuns = ran.filter(isLost);
    const rows = ran.filter(r => !isLost(r));
    if (lostRuns.length) {
      const err = (lostRuns[0].error || 'no error message').slice(0, 160);
      const what = `broke in setup before the fault touched anything (${err})`;
      const ownWrite = lostRuns.find(r => r.fault.op === 'fail-write');
      const lostBlackout = lostRuns.find(r => r.fault.op === 'blackout');
      if (lostBlackout || ownWrite || lostRuns.length * 2 >= ran.length) {
        const which = lostBlackout ? 'The run with every API call failing' : ownWrite ? `The run where ${describeFault(ownWrite.fault)}` : `${lostRuns.length} of its ${ran.length} fault runs`;
        results.push({ ...base, grade: 'not measurable', lost: lostRuns.length,
          reason: `${which} ${what}. The fault cannot have caused that: something an earlier failed run left behind did (see the warning at the top)${meta.serial ? ', or it needs the tests before it in its serial group' : ''}. Fix that and run mustfail again.` });
        continue;
      }
      base.notes.push(`${lostRuns.length === 1 ? 'One fault run' : `${lostRuns.length} fault runs`} ${what}; not counted.`);
    }
    const blackout = rows.find(r => r.fault.op === 'blackout');
    if (tagged ? !rows.length : !blackout) {
      const reason = tagged && allRows.some(r => r.fault.op === 'change-sent')
        ? 'It was not run with every API call failing, and no other fault could be aimed at its data.'
        : meta.serial
        ? 'It runs in serial mode (describe.configure({ mode: "serial" }) or the config): when an earlier test in the group failed under a fault, Playwright skipped this one, so it never ran under a fault of its own.'
        : 'The fault run did not reach this test.';
      results.push({ ...base, grade: 'not measurable', reason }); continue;
    }
    if (tagged ? !rows.some(r => r.fault.applied) : !blackout.fault.applied) {
      results.push({ ...base, grade: 'not measurable', reason: meta.unanswered
        ? 'It ended before any API call was answered, and in the fault run it made none that mustfail could fail (or it mocks them itself).'
        : 'No API call was made during the fault run.', noCalls: true });
      continue;
    }
    if (meta.unanswered) base.notes.push('It ended before any API call was answered, so nothing it checks came from one. If the server puts the data into the page itself, mustfail cannot test that.');
    if (meta.api) {
      const { notes = [], decidedBy, ...it } = gradeApiTest(meta, rows, { describeFault, helperOf });
      for (const r of rows) if (r.wavered) notes.push(`The run where ${describeFault(r.fault)} was repeated and came out differently; the weaker result is counted.`);
      results.push({ ...base, ...it, notes: [...base.notes, ...notes], ...(decidedBy ? { decidedBy: faultResults.rows.indexOf(decidedBy) } : {}) });
      continue;
    }
    const mocked = (meta.mockedEndpoints || []).map(shortEndpoint);
    if (mocked.length) base.notes.push(`Mocks ${mocked.join(', ')} itself.`);
    if (!tagged && !killed(blackout) && noAssertions) { results.push({ ...base, grade: 'decorative', reason: 'No assertion ran in this test, and it stayed green with every API call failing.' }); continue; }
    if (!tagged && !killed(blackout)) {
      if (meta.checksMockedData) {
        results.push({ ...base, grade: 'not measurable', reason: `Its assertions check data the test mocks itself (${mocked.join(', ')}), so server faults cannot reach them.` });
      } else if (meta.mocksFailure) {
        results.push({ ...base, grade: 'not measurable', reason: `The test makes a request fail itself (it mocks an error response for ${mocked.join(', ')}), so an outage is the condition it already creates: staying green when every call fails says nothing about it.` });
      } else {
        const n = blackout.fault.applied;
        results.push({ ...base, grade: 'decorative', reason: `Stayed green with every API call failing (${n} ${n === 1 ? 'call' : 'calls'} failed).` });
      }
      continue;
    }

    // A fault that broke the fixture before the body ran says nothing about the test: drop it,
    // like a fault that never applied.
    // A run where our route handler threw (an aborted or superseded request) let some real responses
    // through. A pass then is not "stayed green", and a failure is not clean proof either: with the fault
    // half applied, the test can get past a step the full fault would stop it at (a test found its row by
    // the real name, then failed on the changed one). Such runs count for neither side.
    const leaky = r => r.fault.handlerErrors > 0;
    const allTargeted = rows.filter(r => r.fault.op !== 'blackout' && r.fault.applied > 0 && !(killed(r) && r.fault.bodyStarted === false));
    const counted = allTargeted.filter(r => !leaky(r));
    // Experimental halve-list runs are read apart, after the grade is decided: they can raise a grade, never
    // lower it, because many good tests check one row and rightly ignore how many there are.
    const halves = counted.filter(r => r.fault.op === 'halve-list');
    // A failed write is a small outage: a tagged test that stays green through one does what its tag says.
    const allowed = tagged ? counted.filter(r => r.fault.op === 'fail-write' && !killed(r)) : [];
    // A field picked by its name can be another one than the page shows, and a test may set a checkbox itself before it
    // checks it: staying green then says nothing, so it is told and not counted. Nor is a stop anywhere but at a check of
    // such a control: the field may hide the button the test clicks next.
    const guessed = counted.filter(r => r.fault.byName && !(killed(r) && assertionFailed(r) && BOOL_MATCHER.test(failedMatcher(r))));
    const targeted = counted.filter(r => r.fault.op !== 'halve-list' && !allowed.includes(r) && !guessed.includes(r));
    for (const r of guessed) base.notes.push(`${killed(r) ? 'Stopped, but not at a check of a checkbox or button,' : 'Stayed green'} when ${describeFault(r.fault)}. Not counted: that field was picked by its name.`);
    if (allowed.length) base.notes.push(`Stayed green when ${allowed.map(r => describeFault(r.fault)).join(' and when ')}, which its tag allows.`);
    if (allTargeted.some(leaky)) base.notes.push(`The run where ${allTargeted.filter(leaky).map(r => describeFault(r.fault)).join(' and where ')} did not reach every response, so it is not counted.`);
    if (blackout?.fault.bodyStarted === false) base.notes.push('With every API call failing it broke during setup, before its body ran.');
    // When blocking every call breaks the fixture (a record created through the browser), that
    // says nothing about the test body, so the reasons must not credit the test with failing.
    const setupBroke = blackout?.fault.bodyStarted === false;
    const downLead = tagged ? 'It' : setupBroke ? 'Its setup breaks when every API call fails, which says nothing about the test itself, and it' : 'Fails when everything is down, but';
    const main0 = meta.mainList;
    // A kill proves the test checks data only if the fault touched what it checks. Emptying a list
    // the test merely clicks into (select a row, open a detail) proves it needs rows, nothing more.
    const proves = f => f.op !== 'empty-list' || f.linked === true ||
      (main0 && main0.checked && f.endpoint === main0.endpoint && JSON.stringify(f.path) === JSON.stringify(main0.path));
    // Faults aimed at a value the test checks (or at its own write) count on any assertion failure.
    // Broad probes (row text rewrites, unlinked changes) count only when a value assertion failed.
    const aimed = f => f.linked === true || f.op === 'fail-write' || (f.op === 'empty-list' && proves(f));
    // A failure before the body started (fixture setup broke) says nothing about the test's checks.
    // A failed write of the test's own counts however the test stopped: waiting for a save that never
    // completes is noticing it. For data faults, a timed-out wait only shows the test needed the data.
    // mustfail cannot tell a write the test is about from one it makes as setup (create a record, then
    // check something else), so a stop on the test's own write counts, and the reason says it was a stop.
    const ownSaveStopped = r => r.fault.op === 'fail-write';
    const isProof = r => killed(r) && r.fault.bodyStarted !== false && proves(r.fault) &&
      (ownSaveStopped(r) || (assertionFailed(r) && (aimed(r.fault) || !STATE_MATCHER.test(failedMatcher(r))
        // Flipped booleans: a checkbox or enabled-state assertion failing is the proof this fault looks for.
        || (r.fault.op === 'flip-booleans' && BOOL_MATCHER.test(failedMatcher(r))))));
    // When several faults made it fail, cite the most telling: a value change, then a persisting write.
    // `persisting` is stamped by the planner (it knows the baseline status); plans made before that lack it.
    const persistingWrite = f => f.op === 'fail-write' && (f.persisting ?? isPersistingWrite(f.endpoint));
    const rank = r => r.fault.op === 'fail-write' ? (persistingWrite(r.fault) ? 1 : 2) : 0;
    // A stop on the test's own write by a timed-out wait shows it waits for the save, not that any
    // assertion looks at the result. That is real, but it is a different claim from "an assertion
    // failed when the data was wrong", so it gets its own grade instead of hiding inside strong.
    const writeOnly = r => r.fault.op === 'fail-write' && !assertionFailed(r);
    const proofs = targeted.filter(isProof).sort((a, b) => rank(a) - rank(b));
    // Prefer a proof whose failed assertion is in the spec; fall back to one inside a helper.
    const caught = proofs.find(r => !writeOnly(r) && !inHelper(r)) || proofs.find(r => !writeOnly(r));
    const gated = caught ? null : proofs[0] || null;
    const needsRows = targeted.find(r => killed(r) && !isProof(r));
    const survived = targeted.filter(r => !killed(r));
    // For fix suggestions (removed before the report): a list emptied and the test stayed green.
    if (survived.some(r => r.fault.op === 'empty-list')) base.emptyListSurvived = true;
    // A write that persists something (by GraphQL name, or REST method and path) that the test made itself.
    const ownWriteSurvived = survived.find(r => persistingWrite(r.fault));
    const main = main0;
    const isMain = f => main && main.touched && f.op === 'empty-list' && f.endpoint === main.endpoint && JSON.stringify(f.path) === JSON.stringify(main.path);
    const emptySurvived = targeted.find(r => r.fault.op === 'empty-list' && !killed(r) && (isMain(r.fault) || r.fault.linked));
    // A run that was repeated and came out differently (confirm.js): the weaker result is the one counted.
    const SAID = ['it stayed green', 'a wait or click timed out', 'an assertion failed'];
    for (const r of counted) if (r.wavered) base.notes.push(`The run where ${describeFault(r.fault)} was repeated and came out differently (once ${SAID[r.wavered.first]}, once ${SAID[r.wavered.second]}); the weaker result is counted.`);
    const decided = caught || gated;
    if (decided) base.decidedBy = faultResults.rows.indexOf(decided);
    if ((caught || gated) && emptySurvived) base.notes.push(`Still passed when ${describeFault(emptySurvived.fault)}${isMain(emptySurvived.fault) ? ', the largest list on the page' : ''}: it may pass with no data.`);
    if (tagged && noAssertions && !targeted.some(killed)) {
      // The tag excuses a test from the outage check, not from checking something.
      results.push({ ...base, grade: 'decorative', reason: 'No assertion ran in this test, and it stayed green under every fault.' });
    } else if (tagged && meta.checksMockedData && !targeted.some(killed)) {
      results.push({ ...base, grade: 'not measurable', reason: `Its assertions check data the test mocks itself (${mocked.join(', ')}), so server faults cannot reach them.` });
    } else if (caught) {
      if (inHelper(caught)) {
        const h = helperOf(caught);
        results.push({ ...base, grade: 'strong', via: 'helper', reason: `Failed when ${describeFault(caught.fault)}, but the assertion that failed is in a helper (${h.name ? h.name + ', ' : ''}${h.at}), not in the test: often a page object checking the setup it just did. Check that the test's own assertions cover what it is named for.`,
          evidence: caught.error });
      } else {
        results.push({ ...base, grade: 'strong', reason: `Failed when ${describeFault(caught.fault)}.`,
          evidence: caught.error });
      }
    } else if (gated) {
      const rest = survived.length ? ` It stayed green when ${survived.map(r => describeFault(r.fault)).join(' and when ')}.` : '';
      // A value the test checks was changed and the test stopped, but on a click or wait that looks the row
      // up by that value: a wrong value does stop it, just not on an assertion. Worth saying; not proof.
      const onClick = targeted.find(r => killed(r) && r.fault.op === 'change-value' && r.fault.linked === true && !assertionFailed(r) && r.fault.bodyStarted !== false);
      const caughtPart = onClick
        ? `no assertion checked the result. When ${describeFault(onClick.fault)} it stopped too, but on a click or wait that finds the row by that value, before any assertion ran: a wrong value does stop it, so it is closer to strong than the grade says.`
        : 'no assertion checked the result, and nothing showed that wrong or missing data would be caught. If that write is only setup, it says even less about what the test is for.';
      // Where the failed-save run stopped, for the fix suggestion (removed before the report is written).
      const stoppedAt = gated.errorAt ? { at: gated.errorAt, frames: gated.errorFrames || [], error: gated.error, kind: gated.errorKind } : null;
      results.push({ ...base, grade: 'write-gated', ...(onClick ? { stopsOnValue: true } : {}), ...(stoppedAt ? { stoppedAt } : {}), reason: `Fails when ${describeFault(gated.fault)}, but only because a wait timed out: ${caughtPart}${rest}`,
        evidence: gated.error });
    } else if (ownWriteSurvived) {
      // Its own save, edit or delete failed and it still passed: what it checks does not depend on that
      // write succeeding (often a final check that cannot fail, or one the UI satisfies optimistically).
      const rest = survived.filter(r => r !== ownWriteSurvived);
      results.push({ ...base, grade: 'weak', ownWriteSurvived: ownWriteSurvived.fault.endpoint, reason: `Stayed green when its own write failed (${describeFault(ownWriteSurvived.fault)}): nothing it checks depends on that write succeeding.${rest.length ? ` It also stayed green when ${rest.map(r => describeFault(r.fault)).join(' and when ')}.` : ''}${needsRows ? ` It does fail when ${describeFault(needsRows.fault)}, ${assertionFailed(needsRows) ? 'on an assertion not tied to its values' : 'on a click or wait that needs that data'}.` : ''}` });
    } else if (targeted.length && meta.assertionsLinked && survived.length && !needsRows) {
      const pre = needsRows ? `Fails when ${describeFault(needsRows.fault)}, but` : downLead;
      results.push({ ...base, grade: 'weak', reason: `${pre} stayed green when ${survived.map(r => describeFault(r.fault)).join(' and when ')}.` });
    } else if (needsRows) {
      // It needs the data to exist, but no assertion we could see is tied to its values. Its real check
      // may be one mustfail cannot read (a boolean, a computed value), so this is not "no data check".
      const rest = survived.length ? ` It stayed green when ${survived.map(r => describeFault(r.fault)).join(' and when ')}.` : '';
      const how = assertionFailed(needsRows)
        ? 'so it needs that data, but none of the assertions mustfail could read are tied to its values; it cannot tell whether wrong values would be caught'
        : needsRows.fault.bodyStarted === false ? 'but before the test body started: its setup broke, which says nothing about its checks'
        : 'but only because a click or wait timed out: it uses that data to find its way, and no assertion failed on it';
      // Data nearly every test in the run receives (menus, schema, permissions) breaking a test shows the
      // app needs it, not that this test is about it.
      const wide = needsRows.fault.sessionWide && needsRows.fault.bodyStarted !== false
        ? ' Most tests in this run read that call, so it is probably the app\'s own configuration (menus, schema, permissions) rather than this test\'s data.' : '';
      results.push({ ...base, grade: 'unproven', reason: `Fails when ${describeFault(needsRows.fault)}, ${how}.${wide}${rest}` });
    } else if (targeted.length && !meta.assertionsLinked) {
      results.push({ ...base, grade: 'no data check', reason: `${tagged ? 'None' : setupBroke ? 'Its setup breaks when every API call fails, which says nothing about the test itself. None' : 'Fails when the page cannot load, but none'} of its assertions check a value from the server, and it stayed green when ${survived.map(r => describeFault(r.fault)).join(' and when ')}. Fine for browser-only behaviour (selection, date pickers, form rules); a gap if this test is meant to verify data.` });
    } else if (targeted.length) {
      results.push({ ...base, grade: 'weak', reason: `${downLead} stayed green when ${survived.map(r => describeFault(r.fault)).join(' and when ')}.` });
    } else if (tagged) {
      results.push({ ...base, grade: 'not measurable', reason: 'It was not run with every API call failing, and no fault that says something about it reached its data.' });
    } else {
      results.push({ ...base, grade: 'unproven', reason: setupBroke ? 'Its setup breaks when every API call fails, which says nothing about the test itself, and no fault could be aimed at its own data.' : 'Fails when everything is down, but no fault could be aimed at its own data.' });
    }
    if (halves.length) {
      const res = results[results.length - 1];
      // Proof: a value assertion failed (toHaveCount, or text from a dropped row). A timed-out wait or a
      // visibility check only shows the test looked for a row that was gone.
      const halfProof = halves.find(r => killed(r) && r.fault.bodyStarted !== false && assertionFailed(r) && !STATE_MATCHER.test(failedMatcher(r)));
      const halfSurvived = halves.find(r => !killed(r));
      if (halfProof && (res.grade === 'weak' || res.grade === 'unproven' || res.grade === 'no data check')) {
        res.notes.push(`Graded ${res.grade} on the other faults: ${res.reason}`);
        res.grade = 'strong';
        if (inHelper(halfProof)) {
          const h = helperOf(halfProof);
          res.via = 'helper';
          res.reason = `Failed when ${describeFault(halfProof.fault)}, but the assertion that failed is in a helper (${h.name ? h.name + ', ' : ''}${h.at}), not in the test.`;
        } else res.reason = `Failed when ${describeFault(halfProof.fault)}: ${/^(toHaveCount|toHaveLength)$/.test(failedMatcher(halfProof)) ? 'it checks how many rows the page shows' : 'an assertion failed without the missing rows'}.`;
        res.evidence = halfProof.error;
        res.decidedBy = faultResults.rows.indexOf(halfProof);
      // Only for a test whose assertions read the list's values: a test about something else on the page
      // (a heading, the signed-in user) rightly ignores how many rows there are, and the note would be noise.
      // Not when a value it reads was only in the dropped rows: green without them means it read that
      // value elsewhere on the page, so this list is not what it checks.
      // Not when it checks an exact count either: the list it counts may have been one row already (a filtered
      // result), so halving changed nothing it counts, and "no assertion checks how many rows" would be false.
      } else if (halfSurvived && res.grade !== 'not measurable' && !halfSurvived.fault.readsDropped && !meta.countsRows && halfSurvived.fault.touched) {
        res.notes.push(`Stayed green when ${describeFault(halfSurvived.fault)}: no assertion checks how many rows the page shows.`);
        res.halveSurvived = true;
      }
    }
  }
  for (const r of results) addSentCheck(r, byKey.get(r.key) || [], plan.info[r.key], { helperOf, indexOf: x => faultResults.rows.indexOf(x) });
  for (const r of results) { addSignInCheck(r, byKey.get(r.key) || [], plan.info[r.key], { helperOf, indexOf: x => faultResults.rows.indexOf(x) }); delete r.noCalls; }
  for (const r of results) addPageErrors(r, byKey.get(r.key) || [], plan.info[r.key]);
  results.sort((a, b) => GRADES.indexOf(a.grade) - GRADES.indexOf(b.grade) || a.file.localeCompare(b.file) || a.line - b.line);
  // A test that asserts what its page sent has a real check mustfail cannot fault. Say so on any grade
  // short of strong, so "no data check" or "write-gated" is not read as "checks nothing".
  for (const r of results) {
    const sent = plan.info?.[r.key]?.requestChecks;
    if (!sent?.length || r.sentCheck) continue;
    r.checksRequest = sent.map(shortEndpoint);
    if (r.grade === 'decorative' || r.grade === 'no data check' || r.grade === 'weak') {
      // Its only real check is on the request: grade it as that, not as checking nothing.
      r.notes.push(r.reason);
      r.grade = 'request check';
      r.reason = `Asserts the request it sent (${r.checksRequest.join(', ')}): a real check of what the app sends, which server faults cannot test. None of its assertions checks a value from the server.${r.sentUnclear ? ' It stayed green when mustfail made the sent values it could follow wrong, but it has other checks that may be about them.' : ''}`;
    } else if (r.grade !== 'strong' && r.grade !== 'not measurable') {
      r.reason += ` It also asserts the request it sent (${r.checksRequest.join(', ')}): a real check of what the app sends, which server faults cannot test.`;
    }
  }
  const counts = {};
  for (const r of results) { delete r.sentUnclear; counts[r.grade] = (counts[r.grade] || 0) + 1; }
  const viaHelper = results.filter(r => r.via === 'helper').length;
  if (viaHelper) counts['strong via a helper'] = viaHelper;
  const sentN = results.filter(r => r.checksRequest && r.grade !== 'request check').length;
  if (sentN) counts['checks its request'] = sentN;
  return { counts, results, ...(faultResults.lost ? { lost: faultResults.lost } : {}) };
}

module.exports = { grade, describeFault };
