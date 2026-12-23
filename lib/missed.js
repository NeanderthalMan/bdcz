/**
 * Why does a shipped command keep being done by hand? — the diagnosis six sessions ran
 * separately, in one call (bc-xl7n.473).
 *
 * Every "b7e-X keeps being done by hand — fix how workers find it" bead (bc-xl7n.466/.467/
 * .468, bc-tnd4y.52, bc-khoe.72/.73) asked the same questions and each session answered
 * them with its own grep, `sed -n` over the bin header, and `node -e` over
 * `refs/beadcause/audits:state.json`:
 *
 *   1. Is the command granted — what does its `@grant` say, is it on DEFAULT_TOOL_LIST?
 *   2. Where is it named for a worker — skills, the brief in lib/session.js, docs/ — and in
 *      which commit did each mention land?
 *   3. When did the audit see it done by hand, and was that before or after the newest
 *      mention? A miss before a mention is no evidence the mention failed; one after is.
 *   4. What did the cited sessions actually run instead (`--sessions`)?
 *
 * The pure half (`classifyMisses`, `daysSince`, `byHandLines`) takes plain values so a suite
 * can hand it a ledger with misses on both sides of a mention; `missedReport` reads the
 * checkout and the ledger.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git, ok, mainCheckout, readRefFile } from './gitref.js';
import { readLedger } from './sessionaudit.js';
import { declarationsIn, DEFAULT_TOOL_LIST } from './tooldecl.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const t = (iso) => Date.parse(iso || '');

export const COMMAND_RE = /^b7e-[a-z][a-z0-9-]*$/;

const mentionRe = (command) => new RegExp(`(?<![\\w-])${command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);

/** Misses for one command, oldest first, each marked against the newest mention's date. */
export function classifyMisses(misses = [], command, newestMentionAt = null) {
  return misses
    .filter((m) => (m.existing || m.slug) === command)
    .map((m) => ({
      at: m.at,
      sessions: Array.isArray(m.sessions) ? m.sessions : [],
      vs: !newestMentionAt ? 'unmentioned' : t(m.at) >= t(newestMentionAt) ? 'after' : 'before',
    }))
    .sort((a, b) => t(a.at) - t(b.at));
}

/** Whole days from `at` to `now`, or null. */
export function daysSince(at, now = Date.now()) {
  const x = t(at);
  return Number.isFinite(x) ? Math.floor((now - x) / DAY_MS) : null;
}

/** The Bash commands a session ran that are not the b7e command itself — what it did by hand. */
export function byHandLines(log, command, { max = 6, width = 160 } = {}) {
  const out = [];
  for (const line of String(log || '').split('\n')) {
    const m = /^\s*> Bash (.*)$/.exec(line);
    if (!m || line.includes(command)) continue;
    out.push(m[1].slice(0, width));
    if (out.length >= max) break;
  }
  return out;
}

function walk(dir, keep, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, keep, out);
    else if (keep(p)) out.push(p);
  }
  return out;
}

/** The files a worker's context is built from, relative to `dir`. The command's own doc is not a mention. */
export function candidateFiles(dir, command) {
  const rel = (p) => path.relative(dir, p).split(path.sep).join('/');
  const skills = walk(path.join(dir, 'skills'), (p) => path.basename(p) === 'SKILL.md').map(rel);
  const docs = walk(path.join(dir, 'docs'), (p) => p.endsWith('.md')).map(rel);
  const own = `docs/b7e/${command}.md`;
  return [...skills, 'lib/session.js', ...docs.filter((f) => f !== own)].filter((f) => fs.existsSync(path.join(dir, f)));
}

/** The commit and date a file first carried the command's name; null when git cannot say. */
async function landed(dir, file, command) {
  const out = await ok(git(dir, ['log', '-S' + command, '--reverse', '--format=%h%x09%cI', '--', file]));
  const first = (out || '').split('\n').find(Boolean);
  if (!first) return null;
  const [sha, at] = first.split('\t');
  return { sha, at };
}

export function grantOf(dir, command) {
  for (const f of [command, `${command}.js`]) {
    let text;
    try {
      text = fs.readFileSync(path.join(dir, 'bin', f), 'utf8');
    } catch {
      continue;
    }
    const kind = declarationsIn(text)[0] || null;
    return { file: `bin/${f}`, kind, why: '' };
  }
  return null;
}

export async function missedReport({ dir, command, sessions = false, now = Date.now() } = {}) {
  if (!COMMAND_RE.test(String(command || ''))) throw new Error(`not a b7e command name: ${command}`);
  const grant = grantOf(dir, command);
  const onList = DEFAULT_TOOL_LIST.includes(`Bash(${command}:*)`);

  const re = mentionRe(command);
  const mentions = [];
  for (const file of candidateFiles(dir, command)) {
    let lines;
    try {
      lines = fs.readFileSync(path.join(dir, file), 'utf8').split('\n');
    } catch {
      continue;
    }
    const hits = lines.map((l, i) => (re.test(l) ? i + 1 : 0)).filter(Boolean);
    if (!hits.length) continue;
    const l = await landed(dir, file, command);
    mentions.push({ file, lines: hits.slice(0, 5), count: hits.length, sha: l?.sha || null, at: l?.at || null });
  }
  mentions.sort((a, b) => t(a.at) - t(b.at));
  const dated = mentions.filter((m) => m.at);
  const newest = dated.length ? dated[dated.length - 1] : null;

  const ledger = await readLedger(dir);
  const misses = classifyMisses(ledger.misses, command, newest?.at);
  const last = misses.length ? misses[misses.length - 1] : null;
  const report = {
    command,
    grant,
    onList,
    mentions,
    newestMention: newest,
    misses,
    after: misses.filter((m) => m.vs === 'after').length,
    before: misses.filter((m) => m.vs === 'before').length,
    daysClean: last ? daysSince(last.at, now) : null,
    named: mentions.length > 0,
  };
  if (sessions) {
    const main = (await ok(mainCheckout(dir))) || dir;
    report.cited = {};
    for (const id of [...new Set(misses.flatMap((m) => m.sessions))]) {
      const log = await readRefFile(main, `refs/beadcause/sessions/${id}`, 'session.log');
      report.cited[id] = log ? byHandLines(log, command) : null;
    }
  }
  return report;
}

const day = (iso) => (iso ? String(iso).slice(0, 10) : '?');

export function formatReport(r) {
  const out = [];
  const g = r.grant;
  out.push(
    !g
      ? `${r.command}: no bin/ file by that name`
      : `${r.command}  @grant ${g.kind || 'none declared'}${g.why ? ` (${g.why})` : ''}  ${g.file}  — ${r.onList ? 'ON' : 'NOT on'} DEFAULT_TOOL_LIST`
  );
  if (!r.named) out.push('never named: no skills/*/SKILL.md, lib/session.js or docs/ file mentions it');
  else {
    out.push('mentions (oldest first):');
    for (const m of r.mentions) out.push(`  ${m.file}:${m.lines.join(',')}  ${m.sha || '(uncommitted)'} ${day(m.at)}`);
  }
  if (!r.misses.length) out.push('no ledger misses');
  else {
    out.push(`ledger misses (${r.misses.length}; ${r.before} before the newest mention, ${r.after} after):`);
    for (const m of r.misses) out.push(`  ${day(m.at)}  ${m.vs.padEnd(11)}  ${m.sessions.join(' ')}`);
    out.push(`last miss ${day(r.misses[r.misses.length - 1].at)}; ${r.daysClean} day(s) clean`);
  }
  if (r.cited) {
    out.push('cited sessions, by hand:');
    for (const [id, lines] of Object.entries(r.cited)) {
      out.push(`  ${id}${lines ? '' : '  (no archived log)'}`);
      for (const l of lines || []) out.push(`    > ${l}`);
    }
  }
  return out.join('\n');
}
