/**
 * Release a branch's worktree locks whose holder is dead, before a resolver is opened on
 * it — bc-i6wmp.
 *
 * Four resolver windows in one sweep (#622, #629, #633, #639) each stood down because
 * the branch's worktree was "locked by a live session". Every pid they named was already
 * dead, and the SessionStart hook was at that moment printing all four as `STALE pid —
 * prunable`. The brief has told resolvers since bc-7uie to take over a lock whose pid
 * `ps` does not know; they read the lock reason, believed it, and handed the pull request
 * back as a conflict needing Adam anyway. Prose was not enough, so the daemon does the
 * check itself before the window opens: a lock naming a pid that is definitely gone
 * (`lockHolderGone`, the same rule the tidy sweep uses) is released, and the resolver
 * finds a tree it can lock as its own.
 *
 * A lock with no pid in its reason, or one whose holder cannot be shown gone (EPERM, a
 * live pid), is left exactly where it is: unlocking a live session's tree is the thing
 * this must never do.
 *
 * Synchronous, because `openConflictSession` is: it is one `git worktree list` and at
 * most a handful of `unlock`s. Never throws — a resolver opened without this is no worse
 * off than before it existed.
 */
import { execFileSync } from 'node:child_process';
import { lockHolderGone, parseWorktrees } from './tidy.js';

const gitSync = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * `{ released: [{ path, reason }], kept: [{ path, reason }] }` for every worktree that has
 * `branch` checked out and is locked. `alive` and `git` are for tests.
 */
export function releaseDeadLocks(dir, branch, { alive = null, git = gitSync } = {}) {
  const released = [];
  const kept = [];
  if (!dir || !branch) return { released, kept };
  let rows = [];
  try {
    rows = parseWorktrees(git(dir, ['worktree', 'list', '--porcelain']));
  } catch {
    return { released, kept };
  }
  for (const wt of rows) {
    if (wt.branch !== branch || !wt.locked) continue;
    if (!lockHolderGone(wt.lockReason, { alive })) {
      kept.push({ path: wt.path, reason: wt.lockReason });
      continue;
    }
    try {
      git(dir, ['worktree', 'unlock', wt.path]);
      released.push({ path: wt.path, reason: wt.lockReason });
    } catch {
      kept.push({ path: wt.path, reason: wt.lockReason });
    }
  }
  return { released, kept };
}
