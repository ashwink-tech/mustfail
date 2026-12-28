'use strict';
// The command line: the help text, and argv turned into options or a clear refusal.
const { GRADES } = require('../grades');
const saved = require('../saved');
const { OUTAGE_TAG } = require('../shared');
const { fail } = require('./stop');

// Faults behind --experimental until their grades have been checked on real suites.
const EXPERIMENTAL = ['halve-list', 'api-tests'];
const HELP = `mustfail: find Playwright tests that stay green when the app is broken.

Usage:
  npx mustfail run [options] [-- <extra playwright test args>]
  npx mustfail fix [--dry-run] [-o <dir>]   Apply the last run's fix suggestions that need no judgment
  npx mustfail prove --before <url> [--changed [ref]] [--require-proof] [-- <playwright args>]
                                            Run the tests this branch changed against a copy of the app
                                            without the change too, and list the new or edited tests that
                                            pass there as well: those do not prove the fix. You start
                                            that copy; --before is its address
  npx mustfail save [--grades <file>]       Save the last run's grades to a file you commit, for
                                            --fail-on weaker
  npx mustfail upload --server <url> --key <key> [--project <name>] [--no-authors]
                      [--send-fixes] [--dry-run] [-o <dir>]
                                            Send the last run's grades to a mustfail cloud dashboard
                                            (names, grades, reasons, git branch and commit, and who last
                                            changed each test by git blame; never response samples or
                                            email addresses). --send-fixes also sends the code of the fix
                                            for each decorative or weak test, so the dashboard can open a
                                            pull request with it, except from a pull request build.
                                            With --dry-run it prints that code and sends nothing.
                                            Also MUSTFAIL_SERVER, MUSTFAIL_UPLOAD_KEY.

Options:
  -c, --config <file>        Playwright config (default: playwright.config.{ts,js,mts,mjs,cjs,cts})
  -o, --out <dir>            Output folder (default: .mustfail)
      --changed [ref]        Grade only the spec files this branch changed, or whose imports it changed.
                             Compared with where the branch left the pull request's target (in CI) or
                             origin's default branch, or with the ref you name
      --max-targeted <n>     Targeted faults per test after the blackout (default: 3)
      --experimental <names> Faults still being validated, comma-separated. halve-list: drop the second
                             half of the rows of the list the test reads; never lowers a grade. api-tests:
                             grade tests that call the API with \`request\` and open no browser
      --expect-timeout <ms>  Assertion timeout during fault runs (default: derived from baseline)
      --action-timeout <ms>  Action timeout during fault runs (default: your config's)
      --allow-remote         Allow a baseURL, or saves, that are not local (fault runs repeat real writes)
      --fail-on <grades>     Exit with code 1 if any test gets one of these grades
                             (comma-separated, e.g. decorative,weak) — for CI. "weaker" fails only tests
                             graded lower than in the saved grades file; a grade listed beside it then
                             counts only for tests not saved at that grade, such as new ones
      --grades <file>        The saved grades file (default: ${saved.FILE})
      --require-proof        prove: exit with code 1 unless a test fails without the change and passes with it
      --no-confirm           Do not repeat the run each strong or write-gated grade rests on
      --no-summary           In GitHub Actions, do not add the grades to the run's summary page
      --yes                  Skip the confirmation prompt
  -h, --help                 Show this help
  -v, --version              Show mustfail's version

With a mustfail cloud plan or trial (run finds the upload key in MUSTFAIL_UPLOAD_KEY or --key):
  tag a test ${OUTAGE_TAG} if it should pass in an outage: it is not run with every API call failing.
  Output on a terminal is coloured; NO_COLOR turns that off.

Run it against a local or disposable environment: fault runs repeat each test's
requests, including writes the fault does not target.

Examples:
  npx mustfail run
  npx mustfail run -- --project=chromium tests/checkout
  npx mustfail run --yes --changed --fail-on weaker
  npx mustfail prove --before http://localhost:4000`;

function parseArgs(argv) {
  if (argv[0] === '-h' || argv[0] === '--help') argv = ['help', ...argv.slice(1)];
  if (argv[0] === '-v' || argv[0] === '--version') argv = ['version', ...argv.slice(1)];
  const value = (i, name) => {
    const v = argv[i];
    // An empty value is most often an unset variable in CI: `--fail-on "$GRADES"` must not turn the check off.
    if (!v || !v.trim() || v.startsWith('-')) fail(`${name} needs a value.\n\n${HELP}`);
    return v;
  };
  const number = (i, name, min) => {
    const n = Number(value(i, name));
    if (!Number.isInteger(n) || n < min) fail(`${name} needs a number, got: ${argv[i]} (a whole number, ${min} or more)`);
    return n;
  };
  const list = (i, name) => {
    const items = value(i, name).split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    if (!items.length) fail(`${name} needs a value, got: ${argv[i]}`);
    return items;
  };
  const opts = { cmd: argv[0], config: null, out: '.mustfail', maxTargeted: 3, expectTimeout: null, actionTimeout: null, allowRemote: false, yes: false, confirm: true, summary: true, changed: false, baseRef: null, grades: saved.FILE, experimental: [], extra: [] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    refuseForeign(argv[0], a);
    if (a === '--') { opts.extra = argv.slice(i + 1); break; }
    else if (a === '-c' || a === '--config') opts.config = value(++i, a);
    else if (a === '-o' || a === '--out') opts.out = value(++i, a);
    else if (a === '--max-targeted') opts.maxTargeted = number(++i, a, 0);
    else if (a === '--experimental') {
      opts.experimental = list(++i, a);
      const bad = opts.experimental.filter(x => !EXPERIMENTAL.includes(x));
      if (bad.length) fail(`--experimental: unknown ${bad.join(', ')}. Known: ${EXPERIMENTAL.join(', ')}.`);
    }
    else if (a === '--expect-timeout') opts.expectTimeout = number(++i, a, 1);
    else if (a === '--action-timeout') opts.actionTimeout = number(++i, a, 1);
    else if (a === '--allow-remote') opts.allowRemote = true;
    else if (a === '--no-confirm') opts.confirm = false;
    else if (a === '--no-summary') opts.summary = false;
    else if (a === '--fail-on') {
      opts.failOn = list(++i, a);
      const bad = opts.failOn.filter(g => g !== 'weaker' && !GRADES.includes(g));
      if (bad.length) fail(`--fail-on: unknown grade ${bad.join(', ')}. Grades: ${GRADES.join(', ')}; or weaker, against saved grades.`);
    }
    // The ref is optional: `--changed`, `--changed origin/main` or `--changed=origin/main`.
    else if (a === '--changed' || a.startsWith('--changed=')) {
      opts.changed = true;
      if (a !== '--changed') opts.baseRef = a.slice('--changed='.length);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('-')) opts.baseRef = argv[++i];
      if (opts.baseRef !== null && !/^[^-\s]\S*$/.test(opts.baseRef)) fail(`--changed: not a branch or commit: ${opts.baseRef || '(empty)'}`);
    }
    else if (a === '--before') {
      opts.before = value(++i, a);
      if (!/^https?:\/\//i.test(opts.before) || !URL.canParse(opts.before)) fail(`--before needs the address of the app without the change, such as http://localhost:4000, got: ${opts.before}`);
    }
    else if (a === '--require-proof') opts.requireProof = true;
    else if (a === '--grades') opts.grades = value(++i, a);
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--server') opts.server = value(++i, a);
    else if (a === '--key') opts.key = value(++i, a);
    else if (a === '--project') opts.project = value(++i, a);
    else if (a === '--no-authors') opts.authors = false;
    else if (a === '--send-fixes') opts.sendFixes = true;
    else if (a === '-h' || a === '--help') opts.cmd = 'help';
    else fail(`Unknown option: ${a}\n\n${HELP}`);
  }
  // Playwright flags that would undo what mustfail sets in its config or cut fault runs short.
  const sharded = 'Playwright would give the baseline and the fault runs different tests, since each repeat of a test counts as one of its own. Give each job its own files or --project instead';
  const ownConfig = 'it would replace the config mustfail generates. Put it before the --';
  const clash = { '--shard': sharded, '-c': ownConfig, '--config': ownConfig,
    '--retries': 'mustfail runs with retries off', '--repeat-each': 'mustfail sets the repeat count itself',
    '--reporter': 'mustfail needs its own reporter', '--max-failures': 'fault runs are meant to fail; it would stop the run early',
    '-x': 'fault runs are meant to fail; it would stop the run early', '--ui': 'mustfail runs headless from the command line',
    '--debug': 'mustfail runs headless from the command line', '--list': 'mustfail lists tests itself',
    '-u': 'fault runs must not rewrite your snapshots', '--update-snapshots': 'fault runs must not rewrite your snapshots',
    '--only-changed': 'use mustfail\'s own: npx mustfail run --changed [ref]',
    '--last-failed': 'fault runs change which tests failed last, so the phases would run different tests',
    '--global-timeout': 'mustfail runs each test several times; it scales your config\'s globalTimeout itself' };
  for (const a of opts.extra) {
    const flag = a.split('=')[0];
    if (clash[flag]) fail(`${flag} cannot be passed to Playwright through mustfail: ${clash[flag]}.`);
  }
  return opts;
}
// Options that mean something to only some commands. Taking one silently is a trap: `run --dry-run` ran everything,
// writes included, and `run --project x` ran every project.
const ONLY_FOR = {
  '-c': ['run', 'prove'], '--config': ['run', 'prove'], '--before': ['prove'], '--require-proof': ['prove'], '--max-targeted': ['run'], '--experimental': ['run'], '--expect-timeout': ['run'],
  '--action-timeout': ['run'], '--allow-remote': ['run', 'prove'], '--no-confirm': ['run'], '--no-summary': ['run'], '--fail-on': ['run'], '--changed': ['run', 'prove'],
  '--grades': ['run', 'save'], '--dry-run': ['fix', 'upload'],
  '--server': ['run', 'upload'], '--key': ['run', 'upload'], '--project': ['upload'], '--no-authors': ['upload'], '--send-fixes': ['upload'],
};
function refuseForeign(cmd, arg) {
  const flag = arg.startsWith('--changed=') ? '--changed' : arg;
  const owners = ONLY_FOR[flag];
  if (!owners || !['run', 'fix', 'prove', 'save', 'upload'].includes(cmd) || owners.includes(cmd)) return;
  if (['run', 'prove'].includes(cmd) && flag === '--project') fail(`To pick a Playwright project, put it after --: npx mustfail ${cmd} -- --project=<name>`);
  fail(`${flag} is not an option of \`mustfail ${cmd}\`: it belongs to \`mustfail ${owners.join('\` and \`mustfail ')}\`.`);
}

module.exports = { parseArgs, HELP };
