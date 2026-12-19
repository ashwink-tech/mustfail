'use strict';
// Who last changed each test, for `mustfail upload`: git blame on the test's lines, from its first line to the
// line before the next test in the same file (or the end of the file). The newest commit in that range wins.
// A commit whose Co-authored-by trailer (or whose author) names an AI coding tool marks the test as written
// with that tool. Only author names and tool names are sent, never email addresses.
//
// In a shallow clone (actions/checkout's default fetch-depth: 1) every line blames to the one commit the clone
// has, which says nothing about who wrote it: those lines are left out, and the caller says so.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// How AI coding tools sign commits, as an author or a Co-authored-by trailer: a name that is only the tool's
// (a person can be called Claude or Devin), or an address at the tool's domain or GitHub bot account.
const AI_TOOLS = [
  ['Claude', /^claude( code)?$/i, /@anthropic\.com$/i],
  ['Copilot', /copilot/i, /copilot/i],
  ['Cursor', /^cursor( agent)?$/i, /@cursor\.(com|sh)$/i],
  ['Codex', /^(codex|chatgpt)( codex)?$/i, /@openai\.com$|chatgpt-codex/i],
  ['Devin', /^devin-ai/i, /devin-ai|@devin\.ai$|@cognition/i],
  ['Aider', /^aider\b/i, /@aider\.chat$/i],
  ['Gemini', /^(gemini|jules)( code assist)?$|google-labs-jules/i, /google-labs-jules|gemini-code-assist/i],
  ['Windsurf', /^(windsurf|codeium)/i, /@(windsurf|codeium)\.com$/i],
  ['Amazon Q', /^amazon q/i, /amazon-q-developer/i],
  ['Junie', /^junie$/i, /@jetbrains\.com$/i],
];
// "Name <address>", or a name and an address apart.
function aiTool(name, mail) {
  if (mail === undefined) {
    const m = /^(.*?)\s*<([^>]*)>\s*$/.exec(String(name || ''));
    [name, mail] = m ? [m[1], m[2]] : [name, ''];
  }
  const n = String(name || '').trim();
  const a = String(mail || '').replace(/^<|>$/g, '').trim();
  const hit = AI_TOOLS.find(([, byName, byMail]) => byName.test(n) || (a && byMail.test(a)));
  return hit ? hit[0] : null;
}

const LIMIT_MS = 60_000;
const NOT_COMMITTED = /^0{40}$/;

function git(args, cwd, timeout = 20_000) {
  try {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
  } catch { return null; }
}

// `git blame --line-porcelain` as one entry per line: commit, author, time, and whether it is a boundary.
function parseBlame(out) {
  const lines = [];
  const commits = new Map();
  let cur = null;
  for (const l of out.split('\n')) {
    if (l.startsWith('\t')) { if (cur) lines.push(cur); cur = null; continue; }
    const head = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l);
    if (head) { cur = commits.get(head[1]) || { sha: head[1] }; commits.set(head[1], cur); continue; }
    if (!cur) continue;
    if (l.startsWith('author ')) cur.author = l.slice(7);
    else if (l.startsWith('author-mail ')) cur.mail = l.slice(12);
    else if (l.startsWith('author-time ')) cur.time = Number(l.slice(12));
    else if (l === 'boundary') cur.boundary = true;
  }
  return lines;
}

// Co-authored-by trailers of each commit, in one git call.
function trailers(shas, root) {
  const out = new Map();
  if (!shas.length) return out;
  const text = git(['show', '-s', '--format=%H%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1e)%x1d', ...shas], root);
  if (!text) return out;
  for (const rec of text.split('\x1d')) {
    const [sha, t] = rec.trim().split('\x1f');
    if (/^[0-9a-f]{40}$/.test(sha || '')) out.set(sha, (t || '').split('\x1e').map(s => s.trim()).filter(Boolean));
  }
  return out;
}

/**
 * Who last changed each result's test. Returns a Map from result key to { author, ai }, and why some are
 * missing: 'shallow' (the clone has no history), 'no-git', or null.
 * @param {{ key: string, file?: string, line?: number }[]} results
 * @param {{ cwd: string, root?: string, now?: () => number }} where root: the report's meta.root (Playwright's
 *   rootDir, relative to cwd), which result files are relative to.
 */
function authorsOf(results, { cwd, root = '.', now = Date.now }) {
  const found = new Map();
  const shown = (git(['rev-parse', '--show-toplevel'], cwd) || '').trim();
  if (!shown) return { found, missing: 'no-git' };
  // git gives the real path; a folder reached through a link (macOS's /var is /private/var) or a short Windows
  // name (RUNNER~1) must match it.
  const top = fs.realpathSync.native(shown);
  const shallow = (git(['rev-parse', '--is-shallow-repository'], top) || '').trim() === 'true';
  const byFile = new Map();
  for (const r of results) {
    if (!r.file || !Number.isInteger(r.line)) continue;
    if (!byFile.has(r.file)) byFile.set(r.file, []);
    byFile.get(r.file).push(r);
  }
  const started = now();
  const picked = new Map();
  let skipped = 0;
  for (const [file, tests] of byFile) {
    if (now() - started > LIMIT_MS) break;
    const given = path.resolve(cwd, root, file);
    if (!fs.existsSync(given)) continue;
    const abs = fs.realpathSync.native(given);
    const out = git(['blame', '--line-porcelain', '--', path.relative(top, abs).split(path.sep).join('/')], top);
    if (!out) continue;
    const lines = parseBlame(out);
    const starts = [...new Set(tests.map(t => t.line))].sort((a, b) => a - b);
    for (const t of tests) {
      const next = starts.find(n => n > t.line) || lines.length + 1;
      let best = null;
      for (let n = t.line; n < next && n <= lines.length; n++) {
        const c = lines[n - 1];
        if (!c || NOT_COMMITTED.test(c.sha) || (shallow && c.boundary)) continue;
        if (!best || c.time > best.time) best = c;
      }
      if (best) picked.set(t.key, best);
      else if (shallow) skipped++;
    }
  }
  const tr = trailers([...new Set([...picked.values()].map(c => c.sha))], top);
  for (const [key, c] of picked) {
    const co = tr.get(c.sha) || [];
    const ai = aiTool(c.author, c.mail || '') || co.map(x => aiTool(x)).find(Boolean) || null;
    found.set(key, { author: String(c.author || '').slice(0, 100), ai });
  }
  return { found, missing: shallow && skipped ? 'shallow' : null };
}

module.exports = { authorsOf, _internal: { parseBlame, aiTool } };
