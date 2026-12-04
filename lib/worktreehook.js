/**
 * A `post-checkout` hook that borrows `node_modules` and `public/vendor` into every new
 * worktree the moment `git worktree add` makes it — bc-lca3m.6.
 *
 * `lib/borrow.js` and `scripts/preflight.mjs` already know how to make a worktree runnable,
 * and `npm test` runs that before its first suite. But a session that runs one suite by
 * hand, or one of the `scripts/*-check.mjs` browser checks, never goes through `npm test`,
 * and every such session relearned the same two commands (`ln -s …/node_modules
 * node_modules`, `node scripts/vendor.js`) — two memories exist for nothing else. Worktrees
 * here are made by hand, by `EnterWorktree`, and by a dozen places in `lib/`, so there is no
 * one creation step of beadcause's own to hang this on. git's `post-checkout` is the one
 * thing every one of them goes through.
 *
 * The hook is deliberately thin. It acts only when the previous HEAD is the null sha —
 * a tree that was just made, never an ordinary branch switch — and it hands the new tree
 * to that tree's own `scripts/preflight.mjs --worktree`, which does nothing at all unless
 * `mainCheckoutOf` recognises the tree as one that borrows (under `.claude/worktrees/`, or
 * beside the main checkout). Router candidates, gate runs and `$TMPDIR` trees keep their
 * own setup. It never fails the checkout: a worktree that could not borrow is exactly the
 * worktree `npm test`'s own preflight will name the fix for.
 *
 * Installed the way `lib/jsonmergedriver.js` installs the merge driver: the daemon calls
 * `ensureWorktreeHook` on its own checkout at every startup, and since hooks live in the
 * common git directory, one write covers the main checkout and every worktree of it.
 *
 * A `post-checkout` that is somebody else's (bd installs hooks of its own) is not
 * replaced: the block is inserted after its shebang line, between markers, so it runs
 * before anything that might `exec` away, and is rewritten in place on the next startup.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const BEGIN = '# >>> beadcause: borrow node_modules and public/vendor into a new worktree (bc-lca3m.6) >>>';
export const END = '# <<< beadcause <<<';

/** The block, markers included. `$1` all zeros is git's "there was no HEAD before". */
export const BLOCK = [
  BEGIN,
  '# $1 is the null sha only when the tree was just made (git worktree add, or a clone).',
  'case "$1" in',
  '  *[!0]*) ;;',
  '  *) if [ -f scripts/preflight.mjs ] && command -v node >/dev/null 2>&1; then',
  '       node scripts/preflight.mjs --worktree >&2 || true',
  '     fi ;;',
  'esac',
  END,
].join('\n');

const FRESH = `#!/bin/sh\n${BLOCK}\n`;

/** Where git looks for this clone's hooks, or `{ reason }` when it is not ours to write. */
export function hooksDirOf(dir) {
  const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let hooksPath = '';
  try {
    hooksPath = git(['config', '--get', 'core.hooksPath']);
  } catch {
    /* unset, which is the ordinary case */
  }
  if (hooksPath) return { reason: `core.hooksPath is set (${hooksPath}); that directory belongs to whoever set it` };
  const common = path.resolve(dir, git(['rev-parse', '--git-common-dir']));
  return { dir: path.join(common, 'hooks') };
}

/** `text` with the block in it, exactly once, up to date. */
export function withBlock(text) {
  if (!text.trim()) return FRESH;
  const at = text.indexOf(BEGIN);
  if (at !== -1) {
    const end = text.indexOf(END, at);
    if (end !== -1) return text.slice(0, at) + BLOCK + text.slice(end + END.length);
  }
  const nl = text.indexOf('\n');
  if (text.startsWith('#!')) {
    return nl === -1 ? `${text}\n${BLOCK}\n` : `${text.slice(0, nl + 1)}${BLOCK}\n${text.slice(nl + 1)}`;
  }
  return `${BLOCK}\n${text}`;
}

/**
 * Make sure the hook is installed in `dir`'s clone. Never throws.
 *
 * Returns `{ state, file?, reason? }`, `state` one of `present` (nothing written),
 * `installed` (a new file), `updated` (an existing file now carries the current block),
 * `skipped` (`reason`), or `failed` (`reason`).
 */
export function ensureWorktreeHook(dir, { hooksDir = null } = {}) {
  try {
    if (!fs.existsSync(path.join(dir, 'scripts', 'preflight.mjs'))) {
      return { state: 'skipped', reason: 'no scripts/preflight.mjs for the hook to call' };
    }
    let where = hooksDir;
    if (!where) {
      const found = hooksDirOf(dir);
      if (found.reason) return { state: 'skipped', reason: found.reason };
      where = found.dir;
    }
    const file = path.join(where, 'post-checkout');
    let was = null;
    try {
      was = fs.readFileSync(file, 'utf8');
    } catch {
      /* none yet */
    }
    const next = withBlock(was ?? '');
    if (was === next) {
      const mode = fs.statSync(file).mode;
      if (mode & 0o100) return { state: 'present', file };
    } else {
      fs.mkdirSync(where, { recursive: true });
      fs.writeFileSync(file, next);
    }
    fs.chmodSync(file, fs.statSync(file).mode | 0o755);
    return { state: was === null ? 'installed' : 'updated', file };
  } catch (err) {
    return { state: 'failed', reason: String(err?.message || err).trim() };
  }
}

/** One line for the daemon's startup log, or null when there is nothing worth saying. */
export function describeWorktreeHook(r) {
  if (!r) return null;
  if (r.state === 'installed') return `wt-hook     installed ${r.file} — new worktrees borrow node_modules and public/vendor`;
  if (r.state === 'updated') return `wt-hook     brought the borrow block in ${r.file} up to date`;
  if (r.state === 'failed') return `wt-hook     could not install the post-checkout hook: ${r.reason}`;
  if (r.state === 'skipped' && /hooksPath/.test(r.reason)) return `wt-hook     not installed: ${r.reason}`;
  return null;
}
