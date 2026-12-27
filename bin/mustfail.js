#!/usr/bin/env node
'use strict';
const { parseArgs, HELP } = require('../lib/cli/args');
const { runCommand } = require('../lib/cli/run');
const { runProve } = require('../lib/cli/prove');
const { runFix, runSave, runUpload } = require('../lib/cli/commands');
const { Stop, fail } = require('../lib/cli/stop');

const COMMANDS = {
  help: () => console.log(HELP),
  version: () => console.log(require('../package.json').version),
  run: runCommand,
  fix: runFix,
  prove: runProve,
  save: runSave,
  upload: runUpload,
};

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cmd = opts.cmd || 'help';
  if (!Object.hasOwn(COMMANDS, cmd)) fail(`Unknown command: ${cmd}\n\n${HELP}`);
  // A command that can finish and still fail the build (run, with --fail-on) returns its exit code.
  process.exitCode = await COMMANDS[cmd](opts) || 0;
}

main().catch(e => {
  if (e instanceof Stop) { console.error(e.message); process.exitCode = 2; }
  else { console.error(e && e.stack || e); process.exitCode = 1; }
});
