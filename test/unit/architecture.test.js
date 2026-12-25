'use strict';
// The structure docs/architecture.md describes, checked: a change that breaks one of its rules fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { builtinModules } = require('module');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const listed = dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map(f => `${dir}/${String(f).replace(/\\/g, '/')}`).filter(f => /\.m?js$/.test(f));
const FILES = ['bin/mustfail.js', ...listed('lib')];

// Loaded inside the user's Playwright processes, not by the mustfail command.
const WORKER = ['register.js', 'register-esm.mjs', 'esm-hooks.mjs', 'hook-scope.js', 'shim.js', 'shim.mjs', 'fixture.js', 'api-calls.js', 'expect-wrap.js', 'reporter.js'].map(f => `lib/${f}`);
// Decides grades. Works on data it is given, so a saved run can be graded again anywhere.
const PURE = ['shared.js', 'grades.js', 'runs.js', 'plan.js', 'api-plan.js', 'evidence.js', 'grade.js', 'api-grade.js', 'lost.js', 'confirm.js', 'compare.js', 'target.js', 'colour.js'].map(f => `lib/${f}`);
const layerOf = f => (f.startsWith('bin/') ? 'bin' : f.startsWith('lib/cli/') ? 'cli' : WORKER.includes(f) ? 'worker' : 'core');
const MAY_USE = { bin: ['cli'], cli: ['cli', 'core'], core: ['core'], worker: ['worker'] };

// What a file loads by name. Comments go first: some of them hold example imports. In lib/cli/wrapper.js the config it
// generates is a template, whose requires have no quotes around a literal name.
function imports(file) {
  const code = read(file).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const names = [...code.matchAll(/\brequire\w*\(\s*'([^']+)'\s*\)|\)\('([^']+)'\)|^\s*import\b[^'\n]*'([^']+)'|\bregister\('([^']+)'/gm)].map(m => m[1] || m[2] || m[3] || m[4]);
  const local = [], outside = [];
  for (const n of names) {
    if (!n.startsWith('.')) { outside.push(n.replace(/^node:/, '')); continue; }
    const at = path.posix.join(path.posix.dirname(file), n);
    const hit = [at, `${at}.js`].find(f => FILES.includes(f));
    if (hit) local.push(hit); else assert.equal(at, 'package.json', `${file} loads ${n}, which is not there`);
  }
  return { local, outside };
}
const GRAPH = new Map(FILES.map(f => [f, imports(f)]));

test('no module depends on itself through others', () => {
  const done = new Set();
  const visit = (f, trail) => {
    assert.ok(!trail.includes(f), `cycle: ${[...trail.slice(trail.indexOf(f)), f].join(' -> ')}`);
    if (done.has(f)) return;
    for (const d of GRAPH.get(f).local) visit(d, [...trail, f]);
    done.add(f);
  };
  for (const f of FILES) visit(f, []);
});

test('layers depend one way: bin on cli, cli on core, and what runs inside Playwright on shared.js alone', () => {
  assert.ok(GRAPH.get('lib/cli/run.js').local.includes('lib/grade.js') && GRAPH.get('lib/shim.js').local.includes('lib/fixture.js'), 'imports are being read');
  for (const [f, { local }] of GRAPH) for (const d of local) {
    const ok = MAY_USE[layerOf(f)].includes(layerOf(d)) || (layerOf(f) === 'worker' && d === 'lib/shared.js');
    assert.ok(ok, `${f} (${layerOf(f)}) must not use ${d} (${layerOf(d)})`);
  }
});

test('nothing outside Node is loaded, and the package has no dependencies', () => {
  for (const [f, { outside }] of GRAPH) for (const n of outside) assert.ok(builtinModules.includes(n), `${f} loads ${n}`);
  assert.equal(require('../../package.json').dependencies, undefined);
});

test('grading works on data: it opens no file, runs no program and makes no request', () => {
  for (const f of PURE) {
    const { local, outside } = GRAPH.get(f);
    assert.deepEqual(outside, [], f);
    // grade.js names the helper an assertion sits in, which call-site.js reads from the user's source.
    for (const d of local) assert.ok(PURE.includes(d) || (f === 'lib/grade.js' && d === 'lib/call-site.js'), `${f} uses ${d}, which is not pure`);
  }
});

test('docs/architecture.md names every module, variable and output file', () => {
  const doc = read('docs/architecture.md');
  const missing = new Set(FILES.map(f => path.posix.basename(f)).filter(n => !doc.includes(n)));
  for (const f of FILES) for (const [v] of read(f).matchAll(/MUSTFAIL_[A-Z_]*[A-Z]/g)) if (!doc.includes(v)) missing.add(v);
  for (const [, n] of read('lib/cli/output.js').matchAll(/'([\w-]+\.(?:json|html))'/g)) if (!doc.includes(n)) missing.add(n);
  assert.deepEqual([...missing], []);
});
