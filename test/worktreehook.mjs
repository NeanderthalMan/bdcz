#!/usr/bin/env node
/**
 * `git worktree add` leaves a runnable worktree behind, without anyone remembering to — bc-lca3m.6.
 *
 *     node test/worktreehook.mjs
 *
 * End to end against a real git repo under `$TMPDIR`, seeded with this repo's own
 * `scripts/preflight.mjs`, `scripts/vendor.js` and `lib/borrow.js`:
 *
 * - `ensureWorktreeHook` installs `post-checkout` in the common git dir, and a second call
 *   writes nothing;
 * - a worktree added beside the main checkout (the studio box's `../<repo>-wt-<bead>`) and
 *   one under `.claude/worktrees/` both come out with `node_modules` linked and every
 *   bundle linked into a real `public/vendor/`;
 * - a detached tree somewhere else (router candidates, `lib/at.js`) is left alone;
 * - an ordinary branch switch in the main checkout does nothing;
 * - somebody else's `post-checkout` keeps its own lines, and gets the block after its shebang.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { bundlesOf, mainCheckoutOf } from '../lib/borrow.js';
import { BEGIN, ensureWorktreeHook, withBlock } from '../lib/worktreehook.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

let failures = 0;
let ran = 0;
const check = (name, cond, detail) => {
  ran += 1;
  if (cond) console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  else {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n      ${detail}` : ''}`);
  }
};

// A hook run from the gate, or this suite run from inside one, must not point git elsewhere.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = 't';
env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = 't@example.invalid';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-wthook-')));
const write = (p, body) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};
const BUNDLES = bundlesOf(ROOT);
const isLink = (p) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
const borrowed = (wt, main) =>
  isLink(path.join(wt, 'node_modules')) &&
  fs.realpathSync(path.join(wt, 'node_modules')) === path.join(main, 'node_modules') &&
  fs.lstatSync(path.join(wt, 'public', 'vendor')).isDirectory() &&
  !isLink(path.join(wt, 'public', 'vendor')) &&
  BUNDLES.every((to) => isLink(path.join(wt, 'public', 'vendor', to)) && fs.readFileSync(path.join(wt, 'public', 'vendor', to), 'utf8') === `/* ${to} */`);

try {
  const main = path.join(tmp, 'proj');
  write(path.join(main, 'package.json'), JSON.stringify({ name: 'x', type: 'module', dependencies: { yaml: '*' } }));
  write(path.join(main, '.gitignore'), 'node_modules\npublic/vendor\n');
  for (const rel of ['scripts/vendor.js', 'scripts/preflight.mjs', 'lib/borrow.js']) write(path.join(main, rel), fs.readFileSync(path.join(ROOT, rel)));
  write(path.join(main, 'node_modules', 'yaml', 'package.json'), '{}');
  for (const to of BUNDLES) write(path.join(main, 'public', 'vendor', to), `/* ${to} */`);
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'seed');

  // ── install ──────────────────────────────────────────────────────────────
  const first = ensureWorktreeHook(main);
  const hook = path.join(main, '.git', 'hooks', 'post-checkout');
  check('ensureWorktreeHook installs post-checkout in the common git dir', first.state === 'installed' && fs.existsSync(hook), JSON.stringify(first));
  check('and makes it executable', (fs.statSync(hook).mode & 0o111) === 0o111);
  const second = ensureWorktreeHook(main);
  check('a second call finds it present and writes nothing', second.state === 'present', JSON.stringify(second));

  // ── a sibling worktree, the studio layout ───────────────────────────────
  const sib = path.join(tmp, 'proj-wt-abc');
  git(main, 'worktree', 'add', '-q', '-b', 'abc', sib);
  check('siblingMainOf: mainCheckoutOf names the checkout a sibling worktree belongs to', mainCheckoutOf(sib) === main + path.sep, mainCheckoutOf(sib));
  check('git worktree add beside the main checkout leaves node_modules and public/vendor borrowed', borrowed(sib, main));
  check('the links are relative, so moving the pair keeps them resolving', !path.isAbsolute(fs.readlinkSync(path.join(sib, 'node_modules'))), fs.readlinkSync(path.join(sib, 'node_modules')));
  check('and nothing it wrote shows up in git status', git(sib, 'status', '--porcelain').trim() === '', git(sib, 'status', '--porcelain'));

  // ── a .claude/worktrees one, the EnterWorktree layout ───────────────────
  const nested = path.join(main, '.claude', 'worktrees', 'def');
  git(main, 'worktree', 'add', '-q', '-b', 'def', nested);
  check('git worktree add under .claude/worktrees leaves both borrowed too', borrowed(nested, main));

  // ── a detached tree elsewhere is not ours to set up ─────────────────────
  const away = path.join(tmp, 'elsewhere', 'cand');
  fs.mkdirSync(path.dirname(away), { recursive: true });
  git(main, 'worktree', 'add', '-q', '--detach', away, 'HEAD');
  check('a worktree that is not beside the main checkout is left alone', !fs.existsSync(path.join(away, 'node_modules')) && !fs.existsSync(path.join(away, 'public', 'vendor')));

  // ── a branch switch is not a new tree ────────────────────────────────────
  git(nested, 'checkout', '-q', '-b', 'ghi');
  fs.rmSync(path.join(nested, 'node_modules'));
  git(nested, 'checkout', '-q', 'def');
  check('an ordinary checkout in an existing worktree does not act', !isLink(path.join(nested, 'node_modules')));

  // ── somebody else's hook ─────────────────────────────────────────────────
  const foreign = '#!/usr/bin/env sh\necho theirs\nexec true "$@"\n';
  const merged = withBlock(foreign);
  check('a foreign hook keeps its shebang first and every line of its own', merged.startsWith('#!/usr/bin/env sh\n# >>> beadcause') && merged.endsWith('echo theirs\nexec true "$@"\n'), merged);
  check('and the block goes in exactly once however often it is applied', withBlock(merged) === merged && merged.split(BEGIN).length === 2);
  const elsewhere = path.join(tmp, 'hooks-elsewhere');
  write(path.join(elsewhere, 'post-checkout'), foreign);
  const upd = ensureWorktreeHook(main, { hooksDir: elsewhere });
  check('ensureWorktreeHook reports that as updated, not installed', upd.state === 'updated', JSON.stringify(upd));

  // ── core.hooksPath belongs to whoever set it ─────────────────────────────
  git(main, 'config', 'core.hooksPath', path.join(tmp, 'theirs'));
  const skipped = ensureWorktreeHook(main);
  check('with core.hooksPath set, it skips and says why', skipped.state === 'skipped' && /hooksPath/.test(skipped.reason), JSON.stringify(skipped));
} catch (err) {
  failures += 1;
  console.log(`  \x1b[31m✗\x1b[0m threw: ${err?.stderr || err?.stack || err}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
