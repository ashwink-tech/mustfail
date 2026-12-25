'use strict';
// The commands that work from the last run's report: fix, save and upload.
const path = require('path');
const { fixAll } = require('../fix');
const saved = require('../saved');
const { upload, noticeLine } = require('../upload');
const { OUTAGE_TAG } = require('../shared');
const { fail } = require('./stop');
const { lastReport } = require('./output');

// `mustfail fix`: apply the mechanical suggestions from the last report, list the rest.
function runFix(opts) {
  const report = lastReport(opts);
  if (!report.results.some(r => r.suggestions)) { console.log('No fix suggestions in the last report.'); return; }
  const root = path.resolve(report.meta?.root || '.');
  const { applied, skipped, changed } = fixAll(report.results, root, { write: !opts.dryRun });
  const files = Object.keys(changed);
  console.log(opts.dryRun ? `Would change ${files.length} file(s):` : `Changed ${files.length} file(s):`);
  for (const f of files) console.log(`  ${path.relative(process.cwd(), path.resolve(root, f))}`);
  for (const a of applied) console.log(`  ${opts.dryRun ? 'would apply' : 'applied'}  ${a.kind.padEnd(15)} ${a.file}  ${a.title}`);
  if (skipped.length) {
    console.log(`\nLeft for you (${skipped.length}):`);
    for (const s of skipped) console.log(`  ${s.kind.padEnd(15)} ${s.file}  ${s.title}\n      ${s.reason}: ${s.why.replace(/`/g, '')}`);
  }
  if (!opts.dryRun && files.length) console.log('\nRun `npx mustfail run` again to see the new grades. Review the changes with `git diff` first.');
}

// `mustfail save`: write the last report's grades to the file --fail-on weaker reads.
function runSave(opts) {
  const report = lastReport(opts);
  if (!report.results.length) { console.log('The last run graded no tests, so there is nothing to save.'); return; }
  const file = path.resolve(opts.grades);
  if (saved.mostlyBroken(report.results)) {
    fail('Most tests in the last run failed with no fault at all, so its grades say nothing. Nothing was saved.\nCheck the app is up and the suite passes on its own (npx playwright test), then run mustfail again.');
  }
  const before = savedGrades(file);
  const used = report.meta?.experimental || [];
  // After a full run every grade is replaced, so there is nothing to mix.
  const partial = report.meta?.filtered || report.meta?.scope === 'changed';
  const mismatch = before && partial && saved.experimentalMismatch(before, used);
  if (mismatch) fail(`The grades in ${opts.grades} ${mismatch}. Nothing was saved.\nRun the same way as before, or save from a full run.`);
  const u = saved.update(before, report);
  try { saved.writeSaved(file, u.grades, used); } catch (e) { fail(`Cannot write ${opts.grades}: ${e.message}`); }
  console.log(`Saved ${u.grades.size} grades to ${opts.grades} (${u.added} new, ${u.changed} changed, ${u.removed} removed).`);
  if (u.lowered.length) {
    console.log('Saved at a lower grade than before, or no longer measurable:');
    for (const t of u.lowered) console.log(`  ${t.file}:${t.line}  ${t.title}: ${t.from} -> ${t.grade}`);
  }
  if (u.keptTag.length) {
    console.log(`Kept the grade saved before, since the last run could not use the ${OUTAGE_TAG} tag these were saved with:`);
    for (const t of u.keptTag) console.log(`  ${t.file}:${t.line}  ${t.title}: ${t.from}`);
  }
  if (u.kept.length) {
    console.log('Kept the grade saved before, since the last run could not judge these (they failed or wavered with no fault, or were skipped):');
    for (const t of u.kept) console.log(`  ${t.file}:${t.line}  ${t.title}: ${t.from}`);
  }
  console.log(`Commit it, and run \`npx mustfail run --fail-on weaker${used.length ? ` --experimental ${used.join(',')}` : ''}\` in CI.`);
}
/** The saved grades, or null when there is no file. Stops when the file cannot be used. */
function savedGrades(file) {
  try { return saved.readSaved(file); } catch (e) { fail(e.message); }
}

// `mustfail upload`: send the last report's grades to a mustfail cloud server.
async function runUpload(opts) {
  const report = lastReport(opts);
  try {
    const r = await upload({ report, server: opts.server || process.env.MUSTFAIL_SERVER, key: opts.key || process.env.MUSTFAIL_UPLOAD_KEY, project: opts.project, authors: opts.authors !== false });
    if (r.authors) console.log(r.authors);
    console.log(`Uploaded ${r.sent.report.results.length} tests to ${r.sent.project}${r.sent.git.branch ? ` (${r.sent.git.branch})` : ''}.${r.url ? ` ${r.url}` : ''}`);
    const notice = noticeLine(r);
    if (notice) console.log(notice);
  } catch (e) { fail(e.message); }
}

module.exports = { runFix, runSave, runUpload, savedGrades };
