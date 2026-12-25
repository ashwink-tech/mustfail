'use strict';
// The output folder (.mustfail by default): which files a run writes there, and reading them back. The phases of a run
// hand their results to each other through these files; docs/architecture.md says what each one holds.
const fs = require('fs');
const path = require('path');
const { readSaved } = require('../saved');
const { fail } = require('./stop');

const NAMES = {
  baseline: 'baseline.json', plan: 'plan.json', faults: 'faults.json',
  retryPlan: 'retry-plan.json', retry: 'retry.json', confirmPlan: 'confirm-plan.json', confirm: 'confirm.json',
  report: 'report.json', html: 'report.html',
};
const filesIn = out => Object.fromEntries(Object.entries(NAMES).map(([k, f]) => [k, path.join(out, f)]));
const removeAll = files => { for (const f of Object.values(files)) fs.rmSync(f, { force: true }); };

/** A path with its links resolved, for one that may not exist yet: on macOS /var is a link to /private/var. */
function realPath(p) {
  try { return fs.realpathSync.native(p); } catch { return path.dirname(p) === p ? p : path.join(realPath(path.dirname(p)), path.basename(p)); }
}

/** Makes the output folder ready, or stops with why it cannot be used. */
function prepareFolder(opts, configPath) {
  const out = path.resolve(opts.out);
  // The output folder gets a .gitignore for everything in it, and files of ours are deleted from it.
  const inside = path.relative(realPath(out), realPath(path.dirname(configPath)));
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) fail(`--out ${opts.out} holds your Playwright config. Give mustfail a folder of its own.`);
  try {
    if (!fs.existsSync(out)) fs.mkdirSync(out, { recursive: true });
    fs.accessSync(out, fs.constants.W_OK);
    // baseline.json and plan.json hold samples of what the API returned (names, emails, whatever the app
    // shows). Keep the folder out of git unless the user decides otherwise.
    const ignore = path.join(out, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '# Created by mustfail: this folder holds samples of API responses.\n*\n');
  } catch (e) {
    fail(`Cannot write to the output folder ${out} (${e.code || e.message}). Pick another with --out.`);
  }
  return out;
}

function readJson(p) {
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { fail(`Cannot read ${p} (${e.message}). Playwright may have been stopped while writing it: run mustfail again.`); }
}

/** The last run's report, for the commands that work from it. */
function lastReport(opts) {
  const file = path.resolve(opts.out, NAMES.report);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fail(`No report at ${file}. Run \`npx mustfail run\` first.`); }
}

/** The saved grades, or null when there is no file. Stops when the file cannot be used. */
function savedGrades(file) {
  try { return readSaved(file); } catch (e) { fail(e.message); }
}

module.exports = { filesIn, removeAll, prepareFolder, readJson, lastReport, savedGrades };
