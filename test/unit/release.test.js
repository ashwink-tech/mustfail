'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { notesFor, packageProblems } = require('../release');

test('notesFor: one version\'s part of the changelog, and not one whose number only starts the same', () => {
  const log = '# Changelog\n\n## Unreleased\n\n- next\n\n## 0.1.0-alpha.51 (a title)\n\n- b\n\n### More\n\n- c\n\n## 0.1.0-alpha.5\n\n- a\n\n## 0.1.0-alpha.4\n';
  assert.equal(notesFor('0.1.0-alpha.51', log), '- b\n\n### More\n\n- c');
  assert.equal(notesFor('0.1.0-alpha.5', log), '- a');
  assert.equal(notesFor('0.1.0-alpha.4', log), null, 'a heading with nothing under it');
  assert.equal(notesFor('0.1.0-alpha.6', log), null);
});

test('packageProblems: names what is missing and what should not ship', () => {
  const always = ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE'];
  assert.deepEqual(packageProblems([...always, 'lib/a.js'], ['lib/a.js']), []);
  assert.deepEqual(packageProblems([...always, '.mustfail/baseline.json'], ['lib/a.js']), ['missing from the package: lib/a.js', 'should not be in the package: .mustfail/baseline.json']);
});
