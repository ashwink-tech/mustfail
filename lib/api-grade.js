'use strict';
// The grade of an API test (api-plan.js), from its fault runs. The grades mean what they mean for a browser test:
// strong needs an assertion that failed because the data was wrong, not only because a call did.
const { killed, assertionFailed } = require('./runs');
const { shortEndpoint } = require('./shared');

/**
 * `rows` are the test's usable fault runs, the blackout among them. `tell` has what grade.js knows:
 * describeFault and helperOf. Returns { grade, reason, notes, ... , decidedBy: the row it rests on }.
 */
function gradeApiTest(meta, rows, { describeFault, helperOf }) {
  const down = rows.find(r => r.fault.op === 'blackout');
  const n = down.fault.applied, noAssertions = meta.expects.length === 0;
  if (!killed(down)) {
    return { grade: 'decorative', reason: noAssertions ? 'No assertion ran in this test, and it stayed green with every API call failing.'
      : `Stayed green with every API call failing (${n} ${n === 1 ? 'call' : 'calls'} failed).` };
  }
  const when = list => list.map(r => describeFault(r.fault)).join(' and when ');
  const usable = rows.filter(r => r !== down && r.fault.applied > 0 && !r.fault.handlerErrors && !(killed(r) && r.fault.bodyStarted === false));
  const of = op => usable.filter(r => r.fault.op === op);
  const checked = r => killed(r) && assertionFailed(r);
  const data = of('change-data'), [empty] = of('empty-list'), [write] = of('fail-write'), [undeleted] = of('skip-delete'), [refusal] = of('break-refusal'), [filled] = of('fill-list');
  const survived = data.filter(r => !killed(r));
  const notes = [];
  if (meta.tidying) notes.push(`${meta.tidying.map(shortEndpoint).join(' and ')} comes after its last assertion: taken for cleanup.`);

  const proof = data.find(r => checked(r) && !helperOf(r)) || data.find(checked);
  if (proof) {
    if (empty && !killed(empty)) notes.push(`Still passed when ${describeFault(empty.fault)}: it may pass with no data.`);
    if (write && !killed(write)) notes.push(`Stayed green when its own write failed (${describeFault(write.fault)}).`);
    const helper = helperOf(proof);
    return { grade: 'strong', notes, decidedBy: proof, evidence: proof.error, ...(helper ? { via: 'helper' } : {}),
      reason: helper ? `Failed when ${describeFault(proof.fault)}, but the assertion that failed is in a helper (${helper.name}, ${helper.at}), not in the test.` : `Failed when ${describeFault(proof.fault)}.` };
  }
  if (refusal && checked(refusal)) {
    return { grade: 'strong', notes, decidedBy: refusal, evidence: refusal.error, reason: `Checks that the API refuses the call (${refusal.fault.status}): it failed when ${describeFault(refusal.fault)}.` };
  }
  if (write && !killed(write)) {
    return { grade: 'weak', notes, reason: `Stayed green when its own write failed (${describeFault(write.fault)}): nothing it checks depends on that write succeeding.${survived.length ? ` It also stayed green when ${when(survived)}.` : ''}` };
  }
  // A test of a delete: what the other calls answered is its setup.
  if (undeleted && checked(undeleted)) {
    if (survived.length) notes.push(`Stayed green when ${when(survived)}.`);
    return { grade: 'strong', notes, decidedBy: undeleted, evidence: undeleted.error, reason: `Failed when ${describeFault(undeleted.fault)}.` };
  }
  if (filled && checked(filled)) {
    return { grade: 'strong', notes, decidedBy: filled, evidence: filled.error, reason: `Failed when ${describeFault(filled.fault)}: it checks that there are none.` };
  }
  if (undeleted && !killed(undeleted) && undeleted.fault.again) {
    return { grade: 'weak', notes, reason: `Stayed green when ${describeFault(undeleted.fault)}: it reads the record again, but does not check that it is gone.` };
  }
  const unseen = filled && !killed(filled) && filled.fault.only;
  if (survived.length || unseen) {
    const kept = survived.filter(r => r.fault.idsKept).map(r => shortEndpoint(r.fault.endpoint));
    if (kept.length) notes.push(`The ids in ${kept.join(' and ')} stayed right, because the test or its cleanup uses them. mustfail cannot tell whether it checks those.`);
    for (const r of [undeleted, refusal]) if (r && !killed(r)) survived.push(r);
    if (unseen) survived.push(filled);
    if (empty && !killed(empty)) survived.push(empty);
    else if (empty && checked(empty)) return { grade: 'weak', notes, reason: `Notices when ${describeFault(empty.fault)}, but stayed green when ${when(survived)}.` };
    return { grade: 'no data check', notes, reason: `${noAssertions || !assertionFailed(down) ? 'Fails when every call fails, but nothing checks the values that come back' : 'Checks that its calls succeed, not the values that come back'}: it stayed green when ${when(survived)}. Fine for a test of a status code; a gap if this test is meant to verify data.` };
  }
  if (data.length) {
    return { grade: 'unproven', reason: `Fails when ${when(data)}, but on an error in its own code before any assertion looked at the values, so mustfail cannot tell whether a wrong value would be caught.` };
  }
  // No response holds a value to change (an empty answer, a file, only ids a later call needs).
  if (meta.refused && checked(down)) {
    return { grade: 'strong', decidedBy: down, evidence: down.error, reason: `Checks that the API refuses the call (${meta.refused}): it failed when every call answered 500 instead.` };
  }
  if (write && checked(write)) return { grade: 'strong', decidedBy: write, evidence: write.error, reason: `Failed when ${describeFault(write.fault)}. Its responses hold no value mustfail could change.` };
  if (empty && !killed(empty)) return { grade: 'weak', reason: `Fails when every API call fails, but stayed green when ${describeFault(empty.fault)}.` };
  return { grade: 'unproven', reason: 'Fails when every API call fails, but its responses hold no value mustfail could change.' };
}

module.exports = { gradeApiTest };
