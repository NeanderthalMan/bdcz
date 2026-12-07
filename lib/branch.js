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
 * 4. `git worktree lock` it, the reason naming the calling pid.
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
import { parseWorktrees } from './tidy.js';
import { windowsFor } from './onbead.js';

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

function lockReason(pid) {
  return `b7e-branch pid ${pid}`;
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

async function lockTree(main, dir, pid) {
  await ok(git(main, ['worktree', 'lock', '--reason', lockReason(pid), dir]));
}

/**
 * @returns {{status:'created'|'reused', path:string, branch:string, sha:string,
 *            live?:boolean, state?:string, setup:object, locked:boolean}}
 * Throws `Refused` when it would not be safe to go on.
 */
export async function ensureBranch({ main, bead, slug, from = null, pid = process.ppid, cfg = {}, workspace = null }) {
  if (!BEAD_RE.test(bead || '')) throw new Refused(`"${bead}" is not a bead id`);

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
    if (!pick.worktree?.locked) await lockTree(main, dir, pid);
    const sha = (await git(dir, ['rev-parse', 'HEAD'])).trim();
    return {
      status: 'reused',
      path: dir,
      branch: pick.branch,
      sha,
      live,
      state: live ? 'live' : 'a dead earlier attempt',
      setup,
      locked: true,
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
  await lockTree(main, dir, pid);
  return { status: 'created', path: dir, branch, sha, setup, locked: true };
}
