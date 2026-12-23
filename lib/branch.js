/**
 * A bead's own worktree — made once, off a fresh `origin/main`, runnable and locked.
 * `bin/b7e-branch` is the argv shell; this is the work.
 *
 * bc-xl7n.282. Nine sessions each left a dirty, parked main checkout by hand with
 * `git worktree add`, each with its own spelling of the path and branch, some without a
 * `git fetch`, a hand `ln -s` that failed, none locked. `lib/at.js` makes a *throwaway*
 * detached tree under the temp dir; this makes the *bead's* tree — a named branch, a
 * stable sibling path, kept.
 *
 * ## What it does, in order
 *
 * 1. If the bead already owns a branch or worktree (`branchesFor`, lib/prior.js), return
 *    that one — `reused` — and say whether a live session is in it. Never a second tree.
 * 2. Otherwise fetch `origin` (unless `--from` names a ref explicitly), resolve the base,
 *    `git worktree add -b <bead>-<slug> <main>/../<bead>-wt <sha>`.
 * 3. Link `node_modules` from the main checkout and run the new tree's own
 *    `scripts/vendor.js`, the same two steps `b7e-worktree` owns.
 * 4. `git worktree lock` it, the reason naming the calling pid: `b7e-branch pid N` when N is
 *    the session's `claude` process, `b7e-branch shell pid N` when there was no claude
 *    ancestor and N is just the parent (a person's terminal, the daemon). A reused tree
 *    is locked too, and its lock replaced when `staleLock` says it no longer holds.
 *
 * The main checkout is never written to: a worktree add touches `.git/worktrees/` and a
 * ref, neither of which `git status` in main can see. That is the acceptance criterion
 * the dirty, other-branch main exists to prove.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { git, ok } from './gitref.js';
import { branchesFor } from './prior.js';
import { parseWorktrees, lockHolderGone } from './tidy.js';
import { windowsFor } from './onbead.js';
import { claudeAncestor, psRow, isClaudeArgs } from './handsession.js';

export class Refused extends Error {}

const BEAD_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** `"Fix the board render"` → `fix-the-board-render`, at most `max` characters. */
export function slugify(words, max = 32) {
  const s = String(words || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = s.slice(0, max).replace(/-+$/, '');
  return cut || 'work';
}

export function branchName(bead, slug) {
  return `${bead}-${slugify(slug)}`;
}

/** The one spelling of the path: a sibling of the main checkout, `<bead>-wt`. */
export function treePath(main, bead) {
  return path.join(path.dirname(main), `${bead}-wt`);
}

/**
 * The pid a tree's lock should name (bc-tnd4y.13). From a Claude Code Bash call, `ppid` is
 * the per-call wrapper shell, which is gone as soon as the command returns; the session's
 * `claude` process lives for the whole session. Walk up to it, fall back to `ppid`.
 */
export function lockPid({ start = process.ppid, table = psRow } = {}) {
  return lockHolder({ start, table }).pid;
}

/**
 * `lockPid`, saying which it was (bc-tnd4y.32.1): `{pid, shell:false}` for a claude
 * ancestor, `{pid: start, shell:true}` for the `ppid` fallback. The fallback is a live
 * interactive shell or node process on purpose, so its lock has to be told apart from a
 * claude-shaped one — see `staleLock`.
 */
export function lockHolder({ start = process.ppid, table = psRow } = {}) {
  const pid = claudeAncestor(start, table)?.pid;
  return pid ? { pid, shell: false } : { pid: start, shell: true };
}

/**
 * The reason a tree is locked with. `shell pid N` still reads as `pid N` to every parser
 * the sweeps use (`lockHolderGone`, `lockPidOf`, worktree-guard.sh), so liveness is judged
 * the same; only `OUR_REASON_RE` below refuses it.
 */
export function lockReason(pid, { shell = false } = {}) {
  return shell ? `b7e-branch shell pid ${pid}` : `b7e-branch pid ${pid}`;
}

/** The claude-ancestor shape — and every lock written before bc-tnd4y.13, which named the wrapper. */
const OUR_REASON_RE = /^b7e-branch pid (\d+)$/;

/**
 * Should a reused tree's existing lock be replaced with ours (bc-tnd4y.22.1)?
 *
 * Every lock this command wrote before bc-tnd4y.13 names the per-call Bash wrapper,
 * which died the moment the command returned, and the reuse path used to keep any
 * existing lock — so those trees stayed pinned to a dead pid for ever. Relock when:
 *
 * - the reason names a pid that is gone (`lockHolderGone`, the same rule the sweeps use), or
 * - it is one of *our* reasons (`b7e-branch pid N`) and N is alive but is not a `claude`
 *   process — a leftover wrapper pid, or one the kernel has since reused. Only our own
 *   shape is judged this way: a resolver's lock (`resolver pid N #pr`) legitimately
 *   names a node process, and stealing it would be the failure that loses work.
 *
 * A reason with no pid, our own pid, or a live claude process is left alone — another
 * session's live lock is a claim, and claims are honoured. So is `b7e-branch shell pid N`
 * (bc-tnd4y.32.1): that is a b7e-branch run with no claude ancestor — a person's terminal,
 * the daemon — which names a non-claude process deliberately, so it is judged by liveness
 * alone, like a resolver's.
 */
export function staleLock(reason, { pid, alive = null, table = psRow } = {}) {
  const m = /\bpid (\d+)/.exec(String(reason || ''));
  if (!m) return false;
  const held = Number(m[1]);
  if (held === Number(pid)) return false;
  if (lockHolderGone(reason, { alive })) return true;
  if (!OUR_REASON_RE.test(String(reason).trim())) return false;
  const row = table(held);
  return Boolean(row) && !isClaudeArgs(row.args);
}

/**
 * Every branch this bead owns: the `worktree-*-<tag>` ones `branchesFor` knows, plus the
 * `<bead>-<slug>` ones this command makes, which that function's `worktree-*` glob never
 * lists. A second call must find the first call's tree, so it has to see both.
 */
async function ownedRows(main, bead) {
  const rows = await branchesFor(main, bead);
  const seen = new Set(rows.map((r) => r.branch));
  const out = await ok(git(main, ['for-each-ref', '--format=%(refname)', `refs/heads/${bead}-*`, `refs/remotes/origin/${bead}-*`]));
  const trees = parseWorktrees((await ok(git(main, ['worktree', 'list', '--porcelain']))) || '');
  const extra = new Map();
  for (const ref of String(out || '').trim().split('\n').filter(Boolean)) {
    const local = ref.startsWith('refs/heads/');
    const name = ref.replace(/^refs\/(heads|remotes\/origin)\//, '');
    if (seen.has(name)) continue;
    const row = extra.get(name) || { branch: name, local: false, remote: false };
    if (local) row.local = true;
    else row.remote = true;
    extra.set(name, row);
  }
  for (const row of extra.values()) {
    const wt = trees.find((w) => w.branch === row.branch);
    row.worktree = wt ? { path: wt.path, locked: Boolean(wt.locked) } : null;
    rows.push(row);
  }
  return rows;
}

/** Link node_modules and build public/vendor in `dir`; both idempotent, neither fatal. */
export function setupTree(main, dir) {
  const nmSource = path.join(main, 'node_modules');
  const nmDest = path.join(dir, 'node_modules');
  if (fs.existsSync(nmSource) && !fs.existsSync(nmDest)) {
    try {
      fs.symlinkSync(fs.realpathSync(nmSource), nmDest);
    } catch {
      /* a racing hook linked it first */
    }
  }
  const script = path.join(dir, 'scripts', 'vendor.js');
  let vendored = false;
  if (fs.existsSync(script)) {
    try {
      execFileSync(process.execPath, [script], { cwd: dir, stdio: 'pipe' });
      vendored = true;
    } catch {
      /* best effort, as lib/at.js — the tree is still usable */
    }
  }
  return { nodeModules: fs.existsSync(nmDest), vendor: vendored || fs.existsSync(path.join(dir, 'public', 'vendor')) };
}

async function lockTree(main, dir, reason) {
  await ok(git(main, ['worktree', 'lock', '--reason', reason, dir]));
}

/** A worktree's current lock reason, or null when it is not locked. */
async function currentLock(main, dir) {
  const trees = parseWorktrees((await ok(git(main, ['worktree', 'list', '--porcelain']))) || '');
  const want = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  const wt = trees.find((w) => w.path === want || w.path === dir);
  return wt?.locked ? wt.lockReason : null;
}

/**
 * @returns {{status:'created'|'reused', path:string, branch:string, sha:string,
 *            live?:boolean, state?:string, setup:object, locked:boolean, lock:string|null,
 *            relocked?:string, relockFailed?:{was:string, now:string|null}}}
 * `lock` is the reason the tree is locked with afterwards, read back from git. `relocked`
 * is the stale reason that was replaced; `relockFailed` says a stale lock could not be
 * replaced and what is there instead (null: the tree was left unlocked).
 * Throws `Refused` when it would not be safe to go on.
 */
export async function ensureBranch({ main, bead, slug, from = null, pid = process.ppid, shell = false, cfg = {}, workspace = null, alive = null, table = psRow }) {
  if (!BEAD_RE.test(bead || '')) throw new Refused(`"${bead}" is not a bead id`);
  const reason = lockReason(pid, { shell });

  // 1. Already there?
  const rows = await ownedRows(main, bead);
  const withTree = rows.find((r) => r.worktree);
  const pick = withTree || rows.find((r) => r.local) || rows[0];
  if (pick) {
    let dir = pick.worktree?.path;
    if (!dir) {
      dir = treePath(main, bead);
      if (fs.existsSync(dir)) throw new Refused(`${dir} exists but is not a worktree of ${pick.branch}`);
      const args = pick.local
        ? ['worktree', 'add', '-q', dir, pick.branch]
        : ['worktree', 'add', '-q', '-b', pick.branch, dir, `origin/${pick.branch}`];
      try {
        await git(main, args);
      } catch (err) {
        throw new Refused(`could not re-attach ${pick.branch}: ${String(err.message || err).split('\n')[0]}`);
      }
    }
    let live = false;
    try {
      const wins = await windowsFor(main, bead, { cfg, workspace });
      live = wins.some((w) => w.kind === 'branch' && w.branch === pick.branch && w.session);
    } catch {
      /* liveness is advice; a failure to ask is "not known live" */
    }
    const setup = setupTree(main, dir);
    // Unlock and lock both swallow failure (`ok`), so what the tree is locked with
    // afterwards is read back, not assumed (bc-tnd4y.32.2). A lock that could not be
    // healed is reported, never fatal: the tree is no worse off than before.
    let relock = null;
    let now = await currentLock(main, dir);
    if (now === null) {
      await lockTree(main, dir, reason);
      now = await currentLock(main, dir);
    } else if (staleLock(now, { pid, alive, table })) {
      const held = now;
      await ok(git(main, ['worktree', 'unlock', dir]));
      await lockTree(main, dir, reason);
      now = await currentLock(main, dir);
      relock = now === reason ? { relocked: held } : { relockFailed: { was: held, now } };
    }
    const sha = (await git(dir, ['rev-parse', 'HEAD'])).trim();
    return {
      status: 'reused',
      path: dir,
      branch: pick.branch,
      sha,
      live,
      state: live ? 'live' : 'a dead earlier attempt',
      setup,
      locked: now !== null,
      lock: now,
      ...relock,
    };
  }

  // 2. Create.
  let ref = from;
  if (!ref) {
    try {
      await git(main, ['fetch', '--quiet', 'origin']);
    } catch (err) {
      throw new Refused(`git fetch origin failed, so origin/main may be stale: ${String(err.message || err).split('\n')[0]} (pass --from <ref> to choose a base without fetching)`);
    }
    ref = 'origin/main';
  }
  let sha;
  try {
    sha = (await git(main, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
  } catch {
    throw new Refused(`${ref} is not a commit here`);
  }
  const branch = branchName(bead, slug);
  const dir = treePath(main, bead);
  if (fs.existsSync(dir)) throw new Refused(`${dir} already exists and is not a worktree of a branch for ${bead}`);
  try {
    await git(main, ['worktree', 'add', '-q', '-b', branch, dir, sha]);
  } catch (err) {
    throw new Refused(`git worktree add failed: ${String(err.message || err).split('\n')[0]}`);
  }
  const setup = setupTree(main, dir);
  await lockTree(main, dir, reason);
  const lock = await currentLock(main, dir);
  return { status: 'created', path: dir, branch, sha, setup, locked: lock !== null, lock };
}
