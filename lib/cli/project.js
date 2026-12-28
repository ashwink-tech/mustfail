'use strict';
// The project mustfail runs in: its Playwright config, its module type and its own copy of Playwright.
const fs = require('fs');
const path = require('path');
const { fail } = require('./stop');
const corrections = require('../corrections');

const LIB = path.join(__dirname, '..');

function findConfig(explicit) {
  if (explicit) {
    const p = path.resolve(explicit);
    if (!fs.existsSync(p)) fail(`Config not found: ${explicit}`);
    return p;
  }
  for (const ext of ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs']) {
    const p = path.resolve(`playwright.config.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  fail('No playwright.config found in this folder. Run from your project root or pass --config.');
}

// The hook that redirects @playwright/test: --require for CommonJS, plus an ESM loader wherever Node has
// module.register (20.6+). A "type": "module" project needs the loader; a CommonJS project needs it too when a
// fixtures package it uses is ES modules (its `import '@playwright/test'` never passes through require).
const CAN_REGISTER = typeof require('module').register === 'function';
function nodeOptions(isModule) {
  const parts = [process.env.NODE_OPTIONS || '', `--require ${JSON.stringify(path.join(LIB, 'register.js'))}`];
  if (isModule || CAN_REGISTER) parts.push(`--import ${JSON.stringify(require('url').pathToFileURL(path.join(LIB, 'register-esm.mjs')).href)}`);
  return parts.join(' ').trim();
}

function nearestPackageJson(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    const p = path.join(d, 'package.json');
    if (fs.existsSync(p)) return p;
    if (path.dirname(d) === d) return null;
  }
}

/** What mustfail.config.json, next to the Playwright config, says about the user's API: { text, calls, fields }, and
 * applies it here. Null when there is no such file. */
function readCorrections(configPath) {
  const file = path.join(path.dirname(configPath), corrections.FILE);
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { if (e.code === 'ENOENT') return null; fail(`Cannot read ${corrections.FILE}: ${e.message}`); }
  let data;
  try { data = JSON.parse(text); } catch (e) { fail(`${corrections.FILE} is not valid JSON: ${e.message}`); }
  try { return { text: JSON.stringify(data), ...corrections.setCorrections(data) }; } catch (e) { fail(`${corrections.FILE}: ${e.message}`); }
}

/** What every later step needs to know about the project under test: { configPath, isModule, playwrightVersion }. */
function checkProject(configPath) {
  const ext = path.extname(configPath);
  const pkg = nearestPackageJson(path.dirname(configPath));
  let pkgType = null;
  if (pkg) { try { pkgType = JSON.parse(fs.readFileSync(pkg, 'utf8')).type; } catch (e) { fail(`Cannot read ${pkg}: ${e.message}`); } }
  const isModule = ext === '.mjs' || ext === '.mts' || (pkgType === 'module' && !['.cjs', '.cts'].includes(ext));
  if (isModule) {
    // ES modules: imports are redirected by a loader hook registered with module.register (Node 20.6+).
    const [maj, min] = process.versions.node.split('.').map(Number);
    if (maj < 20 || (maj === 20 && min < 6)) {
      fail('This project loads its tests as ES modules. mustfail needs Node 20.6 or newer for that (you have ' + process.versions.node + ').');
    }
  }
  let playwrightVersion = 'unknown';
  try {
    const pj = require.resolve('@playwright/test/package.json', { paths: [path.dirname(configPath)] });
    playwrightVersion = JSON.parse(fs.readFileSync(pj, 'utf8')).version;
  } catch {
    fail('Could not find @playwright/test in this project. Install your dependencies first.');
  }
  const [pmaj, pmin] = playwrightVersion.split('.').map(Number);
  if (pmaj === 1 && pmin < 50) console.warn(`mustfail: Playwright ${playwrightVersion} is older than 1.50, the oldest version mustfail is tested on. It may still work.`);
  return { configPath, isModule, playwrightVersion };
}

// Always run the project's own Playwright, never a copy next to mustfail.
function playwrightCli(configPath) {
  return require.resolve('@playwright/test/cli', { paths: [path.dirname(configPath)] });
}

module.exports = { readCorrections, findConfig, checkProject, nodeOptions, playwrightCli };
