'use strict';
// The run's grades on the GitHub Actions summary page: this run only, with no history. GitHub gives each step a file
// (GITHUB_STEP_SUMMARY) and shows what the step appends to it.
const fs = require('fs');
const path = require('path');
const { GRADES, MEANING } = require('./grades');
const { esc, code } = require('./report');
const { pullRequestHead } = require('./upload');
const { clipPair } = require('./expected');
const VERSION = require('../package.json').version;

// GitHub drops a step's whole summary above 1 MiB. Rows and text are capped to stay well under it.
const MAX_BYTES = 1024 * 1024;
const ROWS = 100;

const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
// Everything is HTML on single lines: inside an HTML block GitHub reads no Markdown, so a test title holding a pipe,
// a star or a line break cannot break the page. A blank line would end the block, hence no newlines in a value.
const clip = (s, max) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(), c = [...t]; return c.length > max ? c.slice(0, max - 1).join('') + '…' : t; };
const text = (s, max = 200) => esc(clip(s, max));

/** A function giving a test's address on GitHub, or null where it has none (outside the repository, or no commit). */
function linker(meta, env, cwd) {
  const sha = pullRequestHead(env) || env.GITHUB_SHA;
  if (!env.GITHUB_SERVER_URL || !env.GITHUB_REPOSITORY || !env.GITHUB_WORKSPACE || !sha) return () => null;
  const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const top = real(env.GITHUB_WORKSPACE), root = real(path.resolve(cwd, meta.root || '.'));
  return r => {
    const rel = path.relative(top, path.resolve(root, r.file));
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/blob/${sha}/${rel.split(path.sep).map(encodeURIComponent).join('/')}#L${r.line}`;
  };
}

function table(head, rows) {
  const tr = (tag, cells) => `<tr>${cells.map(c => `<${tag}>${c}</${tag}>`).join('')}</tr>`;
  const more = rows.length > ROWS ? `\n<p>And ${rows.length - ROWS} more, in the log.</p>` : '';
  return `<table>\n${tr('th', head)}\n${rows.slice(0, ROWS).map(c => tr('td', c)).join('\n')}\n</table>${more}`;
}
const details = (title, body) => `<details><summary>${title}</summary>\n${body}\n</details>`;

/**
 * The summary as Markdown. `check` is the comparison with the saved grades (saved.js), when the run made one, and
 * `file` the saved grades file. `hit` holds the tests --fail-on matched by grade alone. `unusable`: most tests
 * failed with no fault, so the grades say nothing.
 */
function summaryMarkdown({ meta = {}, counts = {}, results = [], lost, expectedChanges = [] }, { check = null, file = '', hit = [], failOn = [], unusable = false, env = process.env, cwd = process.cwd() } = {}) {
  const link = linker(meta, env, cwd);
  const where = r => { const at = `<code>${text(r.file)}:${r.line}</code>`, url = link(r); return url ? `<a href="${esc(url)}">${at}</a>` : at; };
  const name = r => `${text(r.title)}${r.project ? ` <sub>${text(r.project, 60)}</sub>` : ''}<br>${where(r)}`;
  const moved = items => table(['Test', 'Saved', 'Now', 'Why'], items.map(t => [name(t), t.from ? esc(t.from) : 'new', `<b>${esc(t.to)}</b>`, code(clip(t.reason, 400))]));
  const weaker = check?.weaker || [], failing = check?.failing || [];
  const out = [];

  const verdict = weaker.length ? `❌ ${n(weaker.length, 'test')} got weaker`
    : failing.length || hit.length ? `❌ ${n(failing.length + hit.length, 'test')} at a grade that fails the run`
      : unusable ? '⚠️ too few tests could be judged'
        : !results.length ? 'nothing to grade'
          : check ? '✅ no test got weaker' : failOn.length ? '✅ no test at a grade that fails the run' : `${n(results.length, 'test')} graded`;
  const values = expectedChanges.length;
  out.push(`## mustfail: ${verdict}${values ? ` · ⚠️ ${n(values, 'expected value')} changed` : ''}`);
  if (meta.scope === 'changed') {
    const since = `<code>${text(meta.base)}</code> (${esc(String(meta.baseCommit).slice(0, 7))})`;
    out.push(results.length ? `<p>Only the spec files changed since ${since}, or whose imports changed. Other tests were not graded.</p>`
      : `<p>No spec file changed since ${since}, nor anything one imports.</p>`);
  }
  if (unusable) out.push('<p><b>Most tests fail with no fault at all.</b> Check the app is up and the suite passes on its own before reading these grades.</p>');
  if (lost) out.push(`<p>⚠️ ${n(lost.lost, 'fault run')} in ${n(lost.tests, 'test')} broke in setup before the fault touched anything. The log says why.</p>`);

  if (weaker.length) out.push(`<h3>Weaker than in ${text(file)}</h3>`, moved(weaker));
  if (failing.length) out.push('<h3>At a grade that fails the run, and not saved at it</h3>', moved(failing));
  if (weaker.length || failing.length) out.push(`<p>If a lower grade is intended, save it with <code>npx mustfail save</code> and commit <code>${text(file)}</code>.</p>`);
  if (hit.length) out.push('<h3>At a grade that fails the run</h3>', table(['Test', 'Grade', 'Why'], hit.map(r => [name(r), `<b>${esc(r.grade)}</b>`, code(clip(r.reason, 400))])));

  if (values) {
    out.push('<h3>Expected values this branch changed</h3>', '<p>Check that each new answer is right, and not only what the app shows now. This does not fail the run.</p>',
      table(['Assertion', 'Before', 'Now'], expectedChanges.map(c => {
        const [before, now] = clipPair(c.before, c.after);
        return [`${c.test ? `${text(c.test)}<br>` : ''}${where(c)}`, `<code>${text(before)}</code>`, `<code>${text(now)}</code>`];
      })));
  }

  if (results.length) {
    out.push(`<h3>Grades (${n(results.length, 'test')})</h3>`,
      table(['Grade', 'Tests', 'What it means'], GRADES.filter(g => counts[g]).map(g => [esc(g), String(counts[g]), MEANING[g]])));
    for (const g of GRADES) {
      const rows = results.filter(r => r.grade === g);
      if (rows.length) out.push(details(`${esc(g)} (${rows.length})`, table(['Test', 'Why'], rows.map(r => [name(r), code(clip(r.reason, 400))]))));
    }
  }
  if (check) {
    if (check.unranked.length) out.push(details(`Became or stopped being measurable, not counted as weaker (${check.unranked.length})`, moved(check.unranked)));
    if (check.gone.length) {
      out.push(details(`Saved but no longer there: deleted, moved or renamed (${check.gone.length})`,
        table(['Test', 'Saved'], check.gone.map(t => [text(t.key.replace(/^ › /, '')), esc(t.from)]))));
    }
    const better = [...(check.stronger.length ? [`${n(check.stronger.length, 'test')} stronger than saved`] : []), ...(check.added ? [`${n(check.added, 'test')} not saved yet`] : [])];
    if (better.length) out.push(`<p>${better.join(', ')}.</p>`);
  }
  out.push(`<p><sub>mustfail ${esc(VERSION)} · Playwright ${text(meta.playwright)} · ${Number(meta.seconds) || 0} s</sub></p>`);
  return out.join('\n\n') + '\n';
}

/**
 * Append the summary to the step's file. Does nothing outside GitHub Actions. Returns a line for the log when it could
 * not be written: a summary must never change how the run ends.
 */
function writeSummary(report, opts = {}) {
  const file = (opts.env || process.env).GITHUB_STEP_SUMMARY;
  if (!file) return null;
  try {
    const used = fs.existsSync(file) ? fs.statSync(file).size : 0;
    let md = '\n' + summaryMarkdown(report, opts);
    // Too long with what the step already wrote: keep the part above the per-grade lists.
    if (used + Buffer.byteLength(md) > MAX_BYTES) md = md.split('\n\n<details>')[0] + '\n\n<p>Too long to list every test here. The log has them all.</p>\n';
    if (used + Buffer.byteLength(md) > MAX_BYTES) return 'Note: no room left in this step\'s GitHub summary for the grades.';
    fs.appendFileSync(file, md);
    return null;
  } catch (e) { return `Note: could not write the GitHub summary (${e.code || e.message}).`; }
}

module.exports = { summaryMarkdown, writeSummary };
