#!/usr/bin/env node
/**
 * Run the fast evals base-versus-candidate when an instruction changes, and keep what they
 * said. bc-ip8t0.19.
 *
 *     node evals/watch.mjs --base origin/main --candidate HEAD            # decide, run, record
 *     node evals/watch.mjs --base origin/main --candidate HEAD --dry-run  # only decide
 *     node evals/watch.mjs --base origin/main --candidate HEAD --detach   # what bin/deliver.js runs
 *     node evals/watch.mjs --history [--last 10]                          # what earlier runs said
 *
 * ## Why this exists
 *
 * `evals/arms.mjs` could already run one eval under two harness trees. Nothing ran it: an
 * edit to the work brief, a skill or a foundation shipped on its diff being read, and the
 * A/B was a command somebody had to remember, with its report in a temp file. This is the
 * trigger and the record. `bin/deliver.js` calls it with `--detach` on every delivery of a
 * tree that has this file, so a branch that touches an instruction file gets measured
 * against the `main` it was cut from while its pull request waits — and a branch that
 * touches none costs one `git diff`.
 *
 * ## What counts as an instruction
 *
 * `INSTRUCTIONS` below: the files whose text reaches a session's prompt — the work brief
 * (lib/session.js), the memory brief (lib/memory.js), the foundations and the role
 * prompts, and the skills. A list rather than "anything in lib/", because every merge here
 * touches lib/, and an eval run on each one is a bill for measuring nothing.
 *
 * ## What it runs, and on what
 *
 * Every `fast` eval that exists in both trees (one only the candidate has has nothing to
 * be compared with), `--reps` each (default 3) in each arm, on `--model` (default haiku).
 * Haiku because it is both the cheapest — a whole watch is well under a dollar — and the
 * model an instruction is likeliest to stop working for: an edit that makes a rule
 * easier to miss shows on the weaker model first (docs/model-floor.md). The base is the
 * merge-base of the two, not the base's tip, so the contrast is this branch's edit and
 * nobody else's.
 *
 * ## The history
 *
 * One JSON line per watch in `history.jsonl` under the beadcause config dir (or
 * `$BEADCAUSE_EVALS_HISTORY`), never a temp dir: which shas, which instruction files, the
 * model, and per eval per arm the passes, the reps and the mean graded score. Each rep's
 * full trace goes beside it in `runs/<candidate>.jsonl`. A base/candidate/model triple
 * already in the history is not run again unless `--force`, so a branch delivered three
 * times is measured once per commit.
 *
 * It is evidence, not a gate, exactly as `--arm` is: nothing reads the history to refuse a
 * merge. Three reps a side on one model cannot carry that weight (arms.mjs says why).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * The files an instruction lives in. An entry ending in `/` is a directory prefix.
 * Each says why, so the next file that starts carrying prompt text can be judged against
 * the same question: does its text reach a session's prompt?
 */
export const INSTRUCTIONS = [
  { path: 'lib/session.js', why: 'the work brief every worker window is opened with' },
  { path: 'lib/memory.js', why: 'the memory brief every session carries' },
  { path: 'lib/foundation.js', why: 'the foundations: every role\'s system prompt and tool grants' },
  { path: 'lib/rolecontract.js', why: 'what a role promises, written into its prompt' },
  { path: 'lib/effortadvocate.js', why: 'the effort advocate\'s brief' },
  { path: 'lib/mergeadvocate.js', why: 'the merge advocate\'s brief' },
  { path: 'lib/reviewadvocate.js', why: 'the review advocate\'s brief' },
  { path: 'lib/reviewanswer.js', why: 'the brief a reviewed worker answers in' },
  { path: 'lib/editwork.js', why: 'the brief for in-app edit work' },
  { path: 'lib/reqbrief.js', why: 'requirements quoted into a brief' },
  { path: 'lib/decision.js', why: 'the decision-block template briefs hand out' },
  { path: 'skills/', why: 'the skills a session loads' },
];

/** The changed files that are instructions, each with the entry that made it one. */
export function instructionFiles(changed, list = INSTRUCTIONS) {
  const out = [];
  for (const f of changed) {
    const hit = list.find((e) => (e.path.endsWith('/') ? f.startsWith(e.path) : f === e.path));
    if (hit) out.push({ file: f, why: hit.why });
  }
  return out;
}

/* ----------------------------------------------------------------- the history */

const configDir = () => process.env.BEADCAUSE_CONFIG_DIR || path.join(os.homedir(), '.config', 'beadcause');

/** Where the history is kept. Not a temp dir: it outlives the run, the worktree and a reboot. */
export const historyPath = () => process.env.BEADCAUSE_EVALS_HISTORY || path.join(configDir(), 'evals', 'history.jsonl');

/** Every entry, oldest first. A torn last line (a run killed mid-write) is skipped, not fatal. */
export function readHistory(file = historyPath()) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* torn */
    }
  }
  return out;
}

export function appendHistory(entry, file = historyPath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
  return file;
}

/** The earlier entry for this exact comparison, if there is one. */
export const priorRun = (history, { base, candidate, model }) =>
  history.find((h) => h.base === base && h.candidate === candidate && (h.model || null) === (model || null) && !h.skipped) || null;

/**
 * Whether to run, and why — pure, so the gate can test every branch of it.
 * `changed` is the files that differ between base and candidate.
 */
export function plan({ changed, history = [], base, candidate, model = null, force = false }) {
  const instructions = instructionFiles(changed);
  if (!instructions.length) return { run: false, why: `no instruction file changed between ${base.slice(0, 8)} and ${candidate.slice(0, 8)} (${changed.length} file${changed.length === 1 ? '' : 's'} did)`, instructions };
  const prior = priorRun(history, { base, candidate, model });
  if (prior && !force) return { run: false, why: `already measured at ${prior.at} — pass --force to run it again`, instructions, prior };
  return { run: true, why: `${instructions.length} instruction file${instructions.length === 1 ? '' : 's'} changed: ${instructions.map((i) => i.file).join(', ')}`, instructions };
}

/** One history line from an A/B's results: per eval, per arm, passes and mean score. */
export function entryFrom({ at = new Date().toISOString(), base, candidate, model, reps, instructions, results, trigger = null, runs = null }) {
  const evals = {};
  for (const r of results) {
    const e = (evals[r.id] ||= {});
    const a = (e[r.arm] ||= { pass: 0, fail: 0, error: 0, scoreSum: 0, scored: 0, costUsd: 0 });
    a[r.outcome === 'pass' ? 'pass' : r.outcome === 'fail' ? 'fail' : 'error']++;
    a.costUsd += r.costUsd || 0;
    for (const s of Array.isArray(r.scores) ? r.scores : []) {
      a.scoreSum += s.value;
      a.scored++;
    }
  }
  for (const e of Object.values(evals)) {
    for (const [arm, a] of Object.entries(e)) {
      e[arm] = { pass: a.pass, fail: a.fail, error: a.error, score: a.scored ? Number((a.scoreSum / a.scored).toFixed(3)) : null, costUsd: Number(a.costUsd.toFixed(4)) };
    }
  }
  const costUsd = Number(results.reduce((s, r) => s + (r.costUsd || 0), 0).toFixed(4));
  return { at, base, candidate, model, reps, trigger, instructions: instructions.map((i) => i.file), evals, costUsd, errored: results.filter((r) => r.outcome === 'error').length, runs };
}

/** Where an eval moved between the arms: pass rate or mean score. The lines `--history` prints. */
export function movements(entry) {
  const out = [];
  for (const [id, arms] of Object.entries(entry.evals || {})) {
    const b = arms.base;
    const c = arms.candidate;
    if (!b || !c) continue;
    const rate = (a) => (a.pass + a.fail ? a.pass / (a.pass + a.fail) : null);
    const rb = rate(b);
    const rc = rate(c);
    const moved = (rb !== null && rc !== null && rb !== rc) || (b.score !== null && c.score !== null && Math.abs(b.score - c.score) >= 0.1);
    out.push({ id, moved, line: `${id}: base ${b.pass}/${b.pass + b.fail}${b.score !== null ? ` (${b.score.toFixed(2)})` : ''} → candidate ${c.pass}/${c.pass + c.fail}${c.score !== null ? ` (${c.score.toFixed(2)})` : ''}` });
  }
  return out;
}

export function describe(entry) {
  if (entry.skipped) return `${entry.at}  ${String(entry.candidate).slice(0, 8)}  not run — ${entry.skipped}`;
  const moves = movements(entry);
  const moved = moves.filter((m) => m.moved);
  const head = `${entry.at}  ${String(entry.base).slice(0, 8)} → ${String(entry.candidate).slice(0, 8)}  ${entry.model || 'default model'} x${entry.reps}  $${(entry.costUsd || 0).toFixed(2)}${entry.trigger ? `  (${entry.trigger})` : ''}`;
  const lines = [head, `  instructions: ${entry.instructions.join(', ')}`];
  if (!moved.length) lines.push(`  nothing moved across ${moves.length} eval${moves.length === 1 ? '' : 's'}${entry.errored ? `; ${entry.errored} rep(s) errored` : ''}`);
  for (const m of moved) lines.push(`  moved: ${m.line}`);
  return lines.join('\n');
}

/* -------------------------------------------------------------------- the CLI */

export function parseArgs(argv) {
  const o = { base: null, candidate: null, model: 'haiku', reps: 3, width: 3, only: null, force: false, dryRun: false, detach: false, history: false, last: 10, trigger: null, root: null, candidateTree: null };
  const whole = (flag, v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} wants a whole number of at least 1, got ${JSON.stringify(v)}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let val = null;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0) {
      val = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    const next = () => (val !== null ? val : String(argv[++i] ?? ''));
    if (a === '--base') o.base = next();
    else if (a === '--candidate') o.candidate = next();
    else if (a === '--model') o.model = next() || null;
    else if (a === '--reps') o.reps = whole('--reps', next());
    else if (a === '--width') o.width = whole('--width', next());
    else if (a === '--only') o.only = next();
    else if (a === '--trigger') o.trigger = next();
    else if (a === '--root') o.root = next();
    else if (a === '--candidate-tree') o.candidateTree = next();
    else if (a === '--last') o.last = whole('--last', next());
    else if (a === '--force') o.force = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--detach') o.detach = true;
    else if (a === '--history') o.history = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!o.history && !o.help && (!o.base || !o.candidate)) throw new Error('--base and --candidate are both required (refs git can resolve here)');
  return o;
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();

/** The main checkout of the repo `dir` is in — a worktree's refs and objects live there too. */
export function mainRoot(dir) {
  const common = git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return path.basename(common) === '.git' ? path.dirname(common) : common;
}

const hasClaude = () => {
  try {
    execFileSync('which', ['claude'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

/** Only one watch at a time on a machine: each one is a dozen agent runs. */
async function withLock(fn, { file = path.join(path.dirname(historyPath()), 'watch.lock'), waitMs = 3 * 3600 * 1000 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      break;
    } catch {
      const holder = Number(fs.readFileSync(file, 'utf8')) || 0;
      let live = false;
      try {
        if (holder) process.kill(holder, 0);
        live = !!holder;
      } catch {}
      if (!live) {
        fs.rmSync(file, { force: true });
        continue;
      }
      if (Date.now() > until) throw new Error(`another watch (pid ${holder}) has held ${file} for hours — not waiting longer`);
      await new Promise((r) => setTimeout(r, 20000));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`evals watch: ${err.message}`);
    process.exit(2);
  }
  if (o.help) {
    const head = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0];
    console.log(head.replace(/^#!.*\n/, '').replace(/^\/\*\*?\n?|^ \* ?|^ \*$/gm, '').trim());
    return;
  }
  if (o.history) {
    const all = readHistory();
    if (!all.length) console.log(`no watch has run yet — the history is ${historyPath()}`);
    for (const e of all.slice(-o.last)) console.log(`${describe(e)}\n`);
    return;
  }

  // Refs are resolved where the watch was called — `HEAD` in a worktree is that worktree's
  // branch, and in the main checkout it is whatever that checkout has out. Everything after
  // works on shas, which the main checkout's object store shares with all its worktrees.
  const here = o.root || process.cwd();
  const root = o.root || mainRoot(here);
  const candidate = git(here, 'rev-parse', '--verify', `${o.candidate}^{commit}`);
  const tip = git(here, 'rev-parse', '--verify', `${o.base}^{commit}`);
  const base = git(root, 'merge-base', tip, candidate);
  const changed = git(root, 'diff', '--name-only', base, candidate).split('\n').filter(Boolean);
  const decided = plan({ changed, history: readHistory(), base, candidate, model: o.model, force: o.force });

  if (!decided.run) {
    console.log(`evals watch: not run — ${decided.why}`);
    return;
  }
  if (o.dryRun) {
    console.log(`evals watch: would run — ${decided.why}`);
    return;
  }
  if (!hasClaude()) {
    console.log('evals watch: not run — no `claude` on PATH to run the evals with');
    return;
  }

  if (o.detach) {
    // The candidate is unpacked to a tree of its own and the run is started from *its*
    // copy of this file: a worktree is retired minutes after its delivery, and a run that
    // imported from it would lose its eval files halfway through.
    const { resolveArm } = await import('./arms.mjs');
    const tree = resolveArm({ name: 'candidate', spec: candidate }, { root });
    const self = path.join(tree.tree, 'evals', 'watch.mjs');
    if (!fs.existsSync(self)) {
      tree.cleanup();
      console.log(`evals watch: not run — ${candidate.slice(0, 8)} has no evals/watch.mjs`);
      return;
    }
    const logDir = path.join(path.dirname(historyPath()), 'runs');
    fs.mkdirSync(logDir, { recursive: true });
    const log = path.join(logDir, `${candidate.slice(0, 12)}.log`);
    const fd = fs.openSync(log, 'a');
    const args = [self, '--root', root, '--candidate-tree', tree.tree, '--base', base, '--candidate', candidate, '--reps', String(o.reps), '--width', String(o.width)];
    if (o.model) args.push('--model', o.model);
    if (o.only) args.push('--only', o.only);
    if (o.trigger) args.push('--trigger', o.trigger);
    if (o.force) args.push('--force');
    const child = spawn(process.execPath, args, { cwd: tree.tree, detached: true, stdio: ['ignore', fd, fd], env: process.env });
    child.unref();
    console.log(`evals watch: started (pid ${child.pid}) — ${decided.why}; log ${log}, history ${historyPath()}`);
    return;
  }

  const { discover, load } = await import('./run.mjs');
  const { abRun } = await import('./arms.mjs');
  const loaded = [];
  for (const entry of discover()) loaded.push(await load(entry));
  const inBase = (id) => {
    try {
      git(root, 'cat-file', '-e', `${base}:evals/${id}.mjs`);
      return true;
    } catch {
      return false;
    }
  };
  const ids = loaded.filter((e) => e.meta.tag === 'fast' && (!o.only || e.id.includes(o.only)) && inBase(e.id)).map((e) => e.id);
  if (!ids.length) {
    console.log('evals watch: not run — no fast eval exists in both trees');
    return;
  }

  await withLock(async () => {
    const runs = path.join(path.dirname(historyPath()), 'runs', `${candidate.slice(0, 12)}.jsonl`);
    fs.mkdirSync(path.dirname(runs), { recursive: true });
    const arms = [
      { name: 'base', spec: base },
      { name: 'candidate', spec: o.candidateTree || candidate },
    ];
    console.log(`evals watch: ${decided.why}\n`);
    let results = [];
    try {
      ({ results } = await abRun({ ids, arms, reps: o.reps, width: o.width, model: o.model, out: runs, root }));
    } finally {
      if (o.candidateTree && o.candidateTree.startsWith(os.tmpdir())) fs.rmSync(o.candidateTree, { recursive: true, force: true });
    }
    const entry = entryFrom({ base, candidate, model: o.model, reps: o.reps, instructions: decided.instructions, results, trigger: o.trigger, runs });
    appendHistory(entry);
    console.log(`\n${describe(entry)}\n\nrecorded in ${historyPath()}`);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
