/**
 * Every `b7e-*` call, written down — the counter behind the Skills view (bc-dgx7.6).
 *
 * Until this existed nothing knew how often a skill was run, by which session, or whether
 * it had been run at all this month, so lib/skills.js drew calls, adoption and dead skills
 * as "not tracked". This is the one fact all three are downstream of: **a line per call**,
 * with the skill, the session, the bead and the agent.
 *
 * ## The seam is one import line in every command
 *
 * The `bin/b7e-*` commands (161 of them in November 2026) are separate node scripts with no dispatcher in front of
 * them, and no module in `lib/` is imported by all of them — the widest, lib/timing.js,
 * reaches 105. The alternatives that are *outside* the scripts were each worse:
 *
 * - **`NODE_OPTIONS=--import` in the session's environment** reaches every node process the
 *   session starts, and a path it names that has moved is a node that refuses to start at
 *   all — every `node`, in every live window, broken by a rename in this file.
 * - **A Claude Code hook on Bash** sees the command *text*, so `grep b7e-context` counts as
 *   a call, and a command run by another command is invisible.
 *
 * So `import '../lib/skillcall.js';` is the first import of every command — written in by
 * `b7e-scaffold` for a new one, and held there by test/skillcall.mjs, which fails the repo
 * on any `bin/b7e-*` without it. ES imports evaluate in order, so this runs before
 * anything else the command loads, and a command that later throws has still been called.
 *
 * ## Identity is what the session already carries
 *
 * Nothing new is invented. Claude Code exports `CLAUDE_CODE_SESSION_ID` into every Bash
 * call it makes; the spawner stamps `BEADCAUSE_AGENT` and, for a window about a bead,
 * `BEADCAUSE_BEAD` (agentExports in lib/foundation.js, sessionCommand in lib/session.js).
 * A command run by hand outside any session is still recorded, with an empty session, so
 * it counts as a call and not as a session.
 *
 * ## It must never be why a command behaves differently
 *
 * Synchronous, one `appendFileSync` of one short line, everything inside a `try` that
 * swallows. A full disk, a read-only home or a missing directory costs the record and
 * nothing else: no output, no exit code, no delay worth measuring. It imports nothing
 * from `lib/` — config.js alone pulls in a dozen modules, and every command would pay
 * for them — so the config directory is resolved here the same way lib/config.js does.
 *
 * Suites are not sessions: a suite that spawns a command a hundred times would otherwise be
 * the busiest "user" of the library. scripts/test.mjs sets `BEADCAUSE_NO_LAUNCH` on every
 * suite it runs, and a command whose **process ancestry** includes a suite — `node
 * test/<x>.mjs`, run by hand from any checkout — is skipped too (`suiteAncestor`). A copy
 * under the temp directory (a suite's scaffolded command) is skipped on its path alone.
 * `BEADCAUSE_SKILL_CALLS=off` turns recording off by hand, and `=on` forces it past all
 * three.
 *
 * ## Every way a command is invoked counts (bc-ip8t0.17)
 *
 * The first version skipped any command run from a linked worktree's `bin/`, on the
 * reasoning that a worktree is where a session tests its own change. That made the log
 * undercount exactly the calls that matter before retiring a command on its evidence: a
 * worker in a worktree running `node bin/b7e-<x>`, and a command that spawns a sibling
 * by its own `bin/` path when the parent itself ran from a worktree. The worktree guard
 * was standing in for "a suite run by hand", so it is now that check, asked directly of
 * the process tree, and a worktree call is recorded with `where: "worktree"`.
 *
 * The same walk names the command that ran this one, if any (`via`): `b7e-detach`
 * forking `b7e-gate` is a call of `b7e-gate` *by* `b7e-detach`, which counts as a call —
 * a command only other commands use is not dead — and the reader can still tell it from a
 * session typing it. The walk stops at a `claude` process, so a session a command opens
 * is not "via" the command that opened it. `host` is the short hostname, so the logs of
 * two machines can be read together.
 *
 * The walk is a few `/proc` reads on Linux and one `ps` elsewhere, and any failure in it
 * is an empty ancestry: the call is recorded without `via`, and is not suspected of being
 * a suite.
 *
 * ## The file
 *
 * `<config dir>/skill-calls.jsonl`, one JSON object per line. One generation is kept: past
 * `ROTATE_BYTES` the file is renamed to `skill-calls.1.jsonl` and a new one started, and
 * the reader reads both, which at a few hundred calls a day is months of history. A line
 * is well under `PIPE_BUF`, so concurrent appends from a dozen windows do not interleave.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The name a command is matched on — the filename is the command. */
export const SKILL_RE = /^b7e-[a-z][a-z0-9-]*$/;

/** The switch: any of `OFF_VALUES` turns recording off, `on` forces it for a worktree. */
export const OFF_ENV = 'BEADCAUSE_SKILL_CALLS';
const OFF_VALUES = new Set(['off', '0', 'false', 'no']);

/**
 * Where this command's file lives: `'tmp'` under the temp directory (a suite's scaffolded
 * copy), `'worktree'` in a linked git worktree's `bin/` (its `.git` is a file), `'main'`
 * otherwise — every window types `b7e-*` by name and gets the main checkout's `bin/`
 * (lib/foundation.js puts it first on PATH, and the ~/.local/bin shims exec it).
 */
export function whereFrom(argv = process.argv) {
  try {
    const real = fs.realpathSync(String(argv[1] || ''));
    if (real.startsWith(fs.realpathSync(os.tmpdir()) + path.sep)) return 'tmp';
    return fs.statSync(path.join(path.dirname(real), '..', '.git')).isFile() ? 'worktree' : 'main';
  } catch {
    return 'main';
  }
}

/** Is this command running out of a linked git worktree (or a temp copy) rather than a main checkout? */
export const fromWorktree = (argv = process.argv) => whereFrom(argv) !== 'main';

/** How far up the process tree the walk goes. A suite's chain is claude → shell → node test → (sh) → node bin. */
export const MAX_ANCESTORS = 8;

/** A suite's own argv — the same shape lib/launchguard.js `startedByASuite` matches. */
const SUITE_RE = /(^|\/)test\/[^/]+\.m?js$/;

const isClaude = (args) => /(^|\/)claude$/.test(String(args[0] || ''));

/** `[ppid, argv]` for one pid from /proc, or null. */
function procEntry(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
  return [ppid, args];
}

/**
 * The argv of each ancestor of `pid`, nearest first, stopping after a `claude` process
 * (a session boundary), at pid 1, or after `MAX_ANCESTORS`. `[]` on any failure.
 * `ps` gives a command line as one string, so off Linux an argv is split on whitespace —
 * lossy for a path with a space in it, which only costs a match. `proc: false` takes the
 * `ps` road on Linux too, which is how the suite covers the Mac's.
 */
export function ancestorsOf(pid = process.ppid, { proc = fs.existsSync('/proc/self/stat') } = {}) {
  const out = [];
  try {
    let table = null;
    const entry = (p) => {
      if (proc) return procEntry(p);
      if (!table) {
        table = new Map();
        const text = execFileSync('ps', ['-ww', '-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
        for (const line of text.split('\n')) {
          const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
          if (m) table.set(Number(m[1]), [Number(m[2]), m[3].trim().split(/\s+/)]);
        }
      }
      return table.get(p) || null;
    };
    let p = Number(pid);
    while (p > 1 && out.length < MAX_ANCESTORS) {
      const e = entry(p);
      if (!e) break;
      out.push(e[1]);
      if (isClaude(e[1])) break;
      p = e[0];
    }
  } catch {
    /* a sandbox without ps, a process that exited mid-walk: what was read so far stands */
  }
  return out;
}

/** The suite among these ancestors, or `''`. */
export function suiteAncestor(ancestors = []) {
  for (const args of ancestors) {
    const hit = args.slice(1).find((a) => SUITE_RE.test(a));
    if (hit) return hit;
  }
  return '';
}

/**
 * The nearest `b7e-*` command among these ancestors — the one that ran this one — or `''`.
 * A suite is a boundary like a session: `b7e-gate` running a suite that runs a command
 * did not run that command.
 */
export function viaOf(ancestors = []) {
  for (const args of ancestors) {
    if (suiteAncestor([args])) return '';
    const skill = skillOf(args);
    if (skill) return skill;
  }
  return '';
}

/** The short hostname, as lib/handsession.js `localHost` reads it. */
const hostName = () => {
  try {
    return os.hostname().split('.')[0];
  } catch {
    return '';
  }
};

/** Past this the file is rotated to `.1`. */
export const ROTATE_BYTES = 16 * 1024 * 1024;

export const callsDir = (env = process.env) => env.BEADCAUSE_CONFIG_DIR || path.join(os.homedir(), '.config', 'beadcause');
export const callsPath = (env = process.env) => path.join(callsDir(env), 'skill-calls.jsonl');
export const rotatedPath = (env = process.env) => path.join(callsDir(env), 'skill-calls.1.jsonl');

/**
 * The skill a process is, from `argv[1]` — `''` for anything that is not a `b7e-*` command.
 *
 * The extension comes off first, the same `.js`/`.mjs`/`.sh` that `skillLibrary` in
 * lib/sessionaudit.js strips: a command whose file is `bin/b7e-owes.js` is run by its shim
 * as `node bin/b7e-owes.js`, and it is the library's `b7e-owes`. Matching the bare filename
 * dropped every call of those commands, so the Skills view read "no call recorded" for
 * them however often they ran (bc-jsavy).
 */
export function skillOf(argv = process.argv) {
  const base = path.basename(String(argv[1] || '')).replace(/\.(js|mjs|sh)$/, '');
  return SKILL_RE.test(base) ? base : '';
}

/**
 * Why this call is not recorded, or `''` when it is. `ancestors` is the list, or a function
 * returning it, so the process tree is only walked when the cheaper reasons have not
 * already decided it.
 */
export function skipReason(env = process.env, argv = process.argv, ancestors = ancestorsOf) {
  if (!skillOf(argv)) return 'not a b7e-* command';
  const sw = String(env[OFF_ENV] || '').toLowerCase();
  if (OFF_VALUES.has(sw)) return `${OFF_ENV} is off`;
  if (sw === 'on') return '';
  if (env.BEADCAUSE_NO_LAUNCH) return 'running under a test suite';
  if (whereFrom(argv) === 'tmp') return "running from a temp copy (a suite's scaffold)";
  const suite = suiteAncestor(typeof ancestors === 'function' ? ancestors() : ancestors);
  if (suite) return `running under a test suite (${suite})`;
  return '';
}

/** The record for one call. */
export function callRecord(env = process.env, argv = process.argv, now = new Date(), ancestors = []) {
  const rec = {
    at: now.toISOString(),
    skill: skillOf(argv),
    session: env.CLAUDE_CODE_SESSION_ID || '',
    bead: env.BEADCAUSE_BEAD || '',
    agent: env.BEADCAUSE_AGENT || '',
    cwd: process.cwd(),
    host: hostName(),
    where: whereFrom(argv),
  };
  const via = viaOf(ancestors);
  if (via) rec.via = via;
  return rec;
}

/**
 * Append one call. Returns the record written, or `null` when it was skipped or failed —
 * never throws, whatever the filesystem says.
 */
export function recordCall({ env = process.env, argv = process.argv, now = new Date(), ancestors = null } = {}) {
  try {
    let tree = ancestors;
    const walk = () => (tree ??= ancestorsOf());
    if (skipReason(env, argv, walk)) return null;
    const rec = callRecord(env, argv, now, walk());
    const file = callsPath(env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > ROTATE_BYTES) fs.renameSync(file, rotatedPath(env));
    } catch {
      /* no file yet, or another process rotated it first */
    }
    fs.appendFileSync(file, JSON.stringify(rec) + '\n');
    return rec;
  } catch {
    return null;
  }
}

/** Every recorded call, oldest first. Unparseable lines are skipped, a missing file is `[]`. */
export function readCalls(env = process.env) {
  const out = [];
  for (const file of [rotatedPath(env), callsPath(env)]) {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line);
        if (r && typeof r.skill === 'string' && r.at) out.push(r);
      } catch {
        /* a torn line from a full disk */
      }
    }
  }
  return out;
}

/**
 * Per skill: how many calls, how many distinct sessions made them, and the last one.
 * A call with no session counts as a call and not as a session.
 */
export function callStats(calls = []) {
  const by = new Map();
  for (const c of calls) {
    if (!by.has(c.skill)) by.set(c.skill, { skill: c.skill, calls: 0, sessions: new Set(), lastAt: null, firstAt: null });
    const s = by.get(c.skill);
    s.calls += 1;
    if (c.session) s.sessions.add(c.session);
    if (!s.lastAt || c.at > s.lastAt) s.lastAt = c.at;
    if (!s.firstAt || c.at < s.firstAt) s.firstAt = c.at;
  }
  const out = {};
  for (const s of by.values()) out[s.skill] = { calls: s.calls, sessions: s.sessions.size, lastAt: s.lastAt, firstAt: s.firstAt };
  return out;
}

// The side effect every `bin/b7e-*` imports this module for. Only a process whose
// `argv[1]` is a `b7e-*` command records anything, so importing it from a suite or from
// the server to use `readCalls` writes nothing.
recordCall();
