'use strict';
// The structure docs/architecture.md describes, checked: a change that breaks one of its rules fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { builtinModules } = require('module');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); // git writes \r\n on Windows
const listed = dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map(f => `${dir}/${String(f).replace(/\\/g, '/')}`).filter(f => /\.m?js$/.test(f));
const FILES = ['bin/mustfail.js', ...listed('lib')];

// Loaded inside the user's Playwright processes, not by the mustfail command.
const WORKER = ['register.js', 'register-esm.mjs', 'esm-hooks.mjs', 'hook-scope.js', 'shim.js', 'shim.mjs', 'fixture.js', 'api-calls.js', 'visited.js', 'expect-wrap.js', 'responses.js', 'sent.js', 'reporter.js'].map(f => `lib/${f}`);
// Decides grades. Works on data it is given, so a saved run can be graded again anywhere.
const PURE = ['corrections.js', 'shared.js', 'grades.js', 'runs.js', 'plan.js', 'api-plan.js', 'evidence.js', 'grade.js', 'breaks.js', 'api-grade.js', 'lost.js', 'confirm.js', 'compare.js', 'prove.js', 'target.js', 'colour.js', 'mocks.js', 'sign-in.js'].map(f => `lib/${f}`);
const layerOf = f => (f.startsWith('bin/') ? 'bin' : f.startsWith('lib/cli/') ? 'cli' : WORKER.includes(f) ? 'worker' : 'core');
const MAY_USE = { bin: ['cli'], cli: ['cli', 'core'], core: ['core'], worker: ['worker'] };

const codeOf = file => read(file).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
// What a file loads by name, not counting comments: some of them hold example imports. In lib/cli/wrapper.js the config it
// generates is a template, whose requires have no quotes around a literal name.
function imports(file) {
  const names = [...codeOf(file).matchAll(/(?:\b(?:require\w*|import|register)|\))\(\s*(['"])([^'"\n]+)\1|^\s*(?:import|export)\b[^'"\n]*(['"])([^'"\n]+)\3/gm)].map(m => m[2] || m[4]);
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
    assert.doesNotMatch(codeOf(f), /\bfetch\s*\(|\bglobalThis\.fetch\b/, `${f} makes a request`); // needs no import
    // grade.js names the helper an assertion sits in, which call-site.js reads from the user's source.
    for (const d of local) assert.ok(PURE.includes(d) || (f === 'lib/grade.js' && d === 'lib/call-site.js'), `${f} uses ${d}, which is not pure`);
  }
});

const DOC = read('docs/architecture.md');
test('the module table in docs/architecture.md lists each module once, in its layer, and none that is gone', () => {
  const rows = DOC.split('## Modules')[1].split('\n## ')[0].split('\n').filter(l => /^\|.*`/.test(l)).map(l => l.split('|').map(c => c.trim()));
  let layer = '';
  const table = rows.flatMap(([, name, modules]) => { layer = name || layer; return [...modules.matchAll(/`([^`]+)`/g)].map(m => `${layer}: ${m[1]}`); });
  const files = FILES.map(f => `${PURE.includes(f) ? 'core, pure' : layerOf(f)}: ${path.posix.basename(f)}`);
  assert.deepEqual(table.sort(), files.sort());
});

test('docs/architecture.md names every mustfail variable and every file a run writes, and none that is gone', () => {
  const variables = text => [...new Set(text.match(/MUSTFAIL_[A-Z_]*[A-Z]/g))].sort();
  assert.deepEqual(variables(DOC), variables(FILES.map(read).join('\n')));
  const written = FILES.filter(f => layerOf(f) === 'cli').flatMap(f => [...codeOf(f).matchAll(/'([\w-]+\.(?:json|html))'/g)].map(m => m[1])).filter(f => f !== 'package.json');
  const table = DOC.split('Files in the output folder')[1].split('\n\n')[1];
  assert.deepEqual([...table.matchAll(/`([\w-]+\.\w+)`/g)].map(m => m[1]).sort(), [...new Set(written)].sort());
});
