'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { readSaved, writeSaved, update, narrows, check, checkLines, mostlyBroken, experimentalMismatch } = require('../../lib/saved');

const key = (title, file = 'a.spec.ts', project = 'app') => `${project} › ${file} › ${title}`;
const res = (title, grade, file, project) => ({ key: key(title, file, project), title, grade, file: file || 'a.spec.ts', line: 1 });
const savedAs = o => new Map(Object.entries(o).map(([t, g]) => [key(t), g]));

test('a saved file reads back, one test per line in a stable order', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-saved-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'g.json');
  assert.equal(readSaved(file), null);
  writeSaved(file, savedAs({ b: 'weak', a: 'strong' }));
  assert.deepEqual([...readSaved(file)], [[key('a'), 'strong'], [key('b'), 'weak']]);
  fs.writeFileSync(file, '{\n<<<<<<< HEAD\n');
  assert.throws(() => readSaved(file), /merge conflict/);
  fs.writeFileSync(file, '{"grades":[]}');
  assert.throws(() => readSaved(file), /holds no grades/);
});

test('check: only a drop below the saved grade fails; the backlog does not', () => {
  const c = check(savedAs({ old: 'decorative', drop: 'strong', up: 'weak', lost: 'strong' }),
    { results: [res('old', 'decorative'), res('drop', 'weak'), res('up', 'strong'), res('lost', 'not measurable'), res('new', 'decorative')] }, ['weaker']);
  assert.deepEqual(c.weaker.map(x => x.title), ['drop']);
  assert.deepEqual(c.failing, []);
  assert.deepEqual(c.unranked.map(x => x.title), ['lost']);
  assert.deepEqual([c.stronger.length, c.added], [1, 1]);
});

test('check: a grade listed beside weaker counts for new tests, not for saved or improved ones', () => {
  const saved = savedAs({ old: 'decorative', up: 'decorative', was: 'not measurable' });
  const c = check(saved, { results: [res('old', 'decorative'), res('up', 'weak'), res('was', 'weak'), res('new', 'decorative')] }, ['weaker', 'decorative', 'weak']);
  assert.deepEqual(c.weaker, []);
  assert.deepEqual(c.failing.map(x => x.title), ['was', 'new']);
});

test('checkLines: a failing run does not suggest saving improvements, which would save the drop too', () => {
  const saved = savedAs({ drop: 'strong', up: 'weak' });
  const failed = checkLines(check(saved, { results: [res('drop', 'weak'), res('up', 'strong')] }), 'g.json').join('\n');
  assert.match(failed, /1 test got weaker than in g\.json/);
  assert.match(failed, /drop: strong -> weak/);
  assert.doesNotMatch(failed, /stronger than saved/);
  const passed = checkLines(check(saved, { results: [res('drop', 'strong'), res('up', 'strong')] }), 'g.json').join('\n');
  assert.match(passed, /No test got weaker[\s\S]*1 test stronger than saved/);
});

test('check: a saved test that is gone is listed, only where the run looked, and does not fail', () => {
  const saved = new Map([[key('gone'), 'strong'], [key('elsewhere', 'b.spec.ts'), 'weak']]);
  const gone = meta => check(saved, { meta, results: [res('renamed', 'weak')] }, ['weaker']).gone.map(x => x.key);
  assert.deepEqual(gone({}), [key('gone'), key('elsewhere', 'b.spec.ts')]);
  assert.deepEqual(gone({ scope: 'changed' }), [key('gone')]);
  assert.deepEqual(gone({ filtered: true }), []);
  const c = check(saved, { meta: { scope: 'changed' }, results: [res('renamed', 'weak')] }, ['weaker']);
  assert.deepEqual([c.weaker.length, c.failing.length], [0, 0]);
  assert.match(checkLines(c, 'g.json').join('\n'), /no longer there[^\n]*1 test\.\n[^\n]*gone: was strong/);
});

test('update: a full run drops tests that are gone, and names the ones saved lower', () => {
  const u = update(savedAs({ gone: 'strong', drop: 'strong' }), { meta: {}, results: [res('drop', 'weak'), res('new', 'strong')] });
  assert.deepEqual([...u.grades], [[key('drop'), 'weak'], [key('new'), 'strong']]);
  assert.deepEqual([u.added, u.changed, u.removed], [1, 1, 1]);
  assert.deepEqual(u.lowered.map(x => [x.title, x.from, x.grade]), [['drop', 'strong', 'weak']]);
});

test('update: a --changed run drops only tests gone from the files it graded', () => {
  const saved = new Map([[key('gone'), 'strong'], [key('elsewhere', 'b.spec.ts'), 'weak'], [key('kept', 'a.spec.ts', 'other'), 'weak']]);
  const u = update(saved, { meta: { scope: 'changed' }, results: [res('here', 'strong')] });
  assert.deepEqual([...u.grades.keys()].sort(), [key('elsewhere', 'b.spec.ts'), key('here'), key('kept', 'a.spec.ts', 'other')].sort());
});

test('update: a run narrowed by Playwright arguments drops nothing; another project is never touched', () => {
  const saved = new Map([[key('gone'), 'strong'], [key('kept', 'a.spec.ts', 'other'), 'weak']]);
  const results = [res('here', 'strong')];
  assert.equal(update(saved, { meta: { filtered: true }, results }).grades.size, 3);
  assert.deepEqual([...update(saved, { meta: {}, results }).grades.keys()], [key('kept', 'a.spec.ts', 'other'), key('here')]);
});

test('grades saved on Windows match a run on Linux', () => {
  const u = update(null, { results: [{ ...res('t', 'strong'), key: 'app › sub\\a.spec.ts › t' }] });
  assert.deepEqual([...u.grades.keys()], ['app › sub/a.spec.ts › t']);
  assert.equal(check(u.grades, { results: [res('t', 'weak', 'sub/a.spec.ts')] }).weaker.length, 1);
});

test('narrows: a project or worker count keeps every test; a file, --grep or an unknown flag may not', () => {
  for (const extra of [[], ['--project=chromium'], ['--project', 'chromium', '-j', '2', '--headed']]) assert.equal(narrows(extra), false, extra.join(' '));
  for (const extra of [['tests/checkout'], ['--project=chromium', 'tests'], ['--grep', 'x'], ['-g', 'x'], ['--shard=1/2'], ['--some-new-flag']]) assert.equal(narrows(extra), true, extra.join(' '));
});

test('update: a test the run could not judge keeps its grade; one that cannot be measured does not', () => {
  const nm = (title, reason) => ({ ...res(title, 'not measurable'), reason });
  const u = update(savedAs({ down: 'strong', flaky: 'weak', skipped: 'strong', api: 'strong' }), { results: [
    nm('down', 'Fails without any fault (x), so its result says nothing about faults.'), nm('flaky', 'Unstable: passed and failed across two identical baseline runs.'),
    nm('skipped', 'The test skipped itself in baseline'), nm('api', 'No API calls seen in the browser')] });
  assert.deepEqual([...u.grades.values()], ['strong', 'weak', 'strong', 'not measurable']);
  assert.deepEqual(u.kept.map(x => x.title), ['down', 'flaky', 'skipped']);
  assert.deepEqual(u.lowered.map(x => x.title), ['api']);
});

test('mostlyBroken: more than half failed with no fault; an empty run is not broken', () => {
  const bad = { reason: 'Fails without any fault, so' }, ok = { reason: 'Failed when' };
  assert.equal(mostlyBroken([bad, bad, ok]), true);
  assert.equal(mostlyBroken([bad, ok]), false);
  assert.equal(mostlyBroken([]), false);
});

test('grades saved with an experimental fault compare only with runs that use it', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-saved-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'g.json');
  writeSaved(file, savedAs({ a: 'strong' }), ['halve-list']);
  assert.equal(experimentalMismatch(readSaved(file), ['halve-list']), null);
  assert.match(experimentalMismatch(readSaved(file), []), /saved from a run with --experimental halve-list, and this one is without/);
  writeSaved(file, savedAs({ a: 'strong' }));
  assert.equal(experimentalMismatch(readSaved(file), []), null);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /experimental/);
});

// The @survives-outage tag: a run without an upload key (a pull request from a fork) grades these tests as if untagged.
const withTag = (r, tag) => ({ ...r, tag });
const savedTagged = () => update(null, { results: [withTag(res('rate', 'strong'), 'used'), res('plain', 'strong')] }).grades;

test('check: a test saved with its tag in use is not compared in a run that could not use it', () => {
  const c = check(savedTagged(), { results: [withTag(res('rate', 'decorative'), 'ignored'), res('plain', 'strong')] }, ['weaker', 'decorative']);
  assert.deepEqual([c.weaker, c.failing], [[], []]);
  assert.deepEqual(c.tagLost.map(x => [x.title, x.from, x.to]), [['rate', 'strong', 'decorative']]);
  const lines = checkLines(c, 'g.json').join('\n');
  assert.match(lines, /^No other test got weaker than in g\.json\.\nNot compared: 1 test saved with the @survives-outage tag/);
});

test('check: a tag gets nothing else past the saved grades', () => {
  const report = r => ({ results: [r] });
  // Added to a test saved without it: in a run that cannot use it, and in one that can.
  assert.equal(check(savedTagged(), report(withTag(res('plain', 'decorative'), 'ignored')), ['weaker']).weaker.length, 1);
  assert.equal(check(savedTagged(), report(withTag(res('plain', 'weak'), 'used')), ['weaker']).weaker.length, 1);
  // Taken off, or in use and really weaker.
  assert.equal(check(savedTagged(), report(res('rate', 'decorative')), ['weaker']).weaker.length, 1);
  assert.equal(check(savedTagged(), report(withTag(res('rate', 'weak'), 'used')), ['weaker']).weaker.length, 1);
});

test('update: saving from a run that could not use the tag keeps the grade made with it', t => {
  const u = update(savedTagged(), { results: [withTag(res('rate', 'decorative'), 'ignored'), res('plain', 'weak')] });
  assert.equal(u.grades.get(key('rate')), 'strong'); assert.equal(u.grades.get(key('plain')), 'weak');
  assert.deepEqual(u.keptTag.map(x => x.title), ['rate']); assert.deepEqual(u.lowered.map(x => x.title), ['plain']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-saved-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'g.json');
  writeSaved(file, u.grades);
  assert.deepEqual([...readSaved(file).tagged], [key('rate')]);
  // Once the tag is off, or the test is gone, so is the entry; a file with none has no `tagged`.
  for (const results of [[res('rate', 'weak'), res('plain', 'weak')], [res('plain', 'weak')]]) {
    writeSaved(file, update(readSaved(file), { results }).grades);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('"tagged"'));
    writeSaved(file, u.grades);
  }
});
