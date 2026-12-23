#!/usr/bin/env node
/**
 * `scripts/worktree-branch-release.sh` — renames the branch of an idle worktree to
 * `worktree-<dir>`, so the name is free to check out elsewhere (bc-tnd4y.1).
 *
 *     npm test
 *     node test/branchrelease.mjs
 *
 * Wired on SessionStart by lib/claudehooks.js, so it runs in the background at the start of
 * every session on every host — which makes the cases where it must NOT rename the ones
 * that matter. A worktree in use keeps its branch: one touched within the idle window, one
 * whose lock names a live pid, one whose lock cannot be read, one whose mtimes cannot be
 * read. The last is the Linux bug this port fixed: the hand-made copy read mtimes with
 * `stat -f %m || stat -c %Y`, which on GNU coreutils prints file-system details before the
 * fallback's answer, so every worktree looked idle since 1970 and a Linux host would have
 * renamed every unlocked branch it swept. The fresh-worktree case below is that bug.
 *
 * Real bash, real git worktrees in a temp root, real mtimes set with utimes. HOME and TMPDIR
 * are temp dirs too, so the log and the one-sweep lock are fixtures.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'worktree-branch-release.sh');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-branchrelease-')));
const home = path.join(tmp, 'home');
const tmpdir = path.join(tmp, 'tmpdir');
fs.mkdirSync(home);
fs.mkdirSync(tmpdir);

let failures = 0;
let ran = 0;
const check = async (name, fn) => {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 8).join('\n       ')}`);
  }
};

const env = (extra = {}) => ({ ...process.env, HOME: home, TMPDIR: tmpdir, BEADCAUSE_WORKTREE_ROOTS: '', ...extra });
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();

/** A repo under `root` that opts in, with one worktree per `{ name, branch }` under .claude/worktrees. */
function repo(root, name, trees) {
  const main = path.join(root, name);
  fs.mkdirSync(path.join(main, '.claude', 'worktrees'), { recursive: true });
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'first');
  const out = {};
  for (const t of trees) {
    const wt = path.join(main, '.claude', 'worktrees', t.name);
    git(main, 'worktree', 'add', '-q', '-b', t.branch, wt);
    const gitdir = path.join(main, '.git', 'worktrees', t.name);
    out[t.name] = { wt, gitdir, branch: () => git(wt, 'symbolic-ref', '--short', 'HEAD') };
  }
  return { main, trees: out };
}

/** Make a worktree look untouched for `hours`: every file the script reads mtimes from. */
function age(gitdir, hours) {
  const when = new Date(Date.now() - hours * 3600 * 1000);
  for (const f of ['HEAD', 'index', path.join('logs', 'HEAD')]) {
    const p = path.join(gitdir, f);
    if (fs.existsSync(p)) fs.utimesSync(p, when, when);
  }
}

const sweep = (args, extra) => spawnSync('bash', [SCRIPT, ...args], { env: env(extra), encoding: 'utf8', timeout: 60000 });
const log = () => {
  const p = path.join(home, '.claude', 'logs', 'worktree-branch-release.log');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
};

// A live pid that is not ours, and one that is certainly gone.
const sibling = spawn('sleep', ['120'], { stdio: 'ignore' });
const dead = spawnSync('bash', ['-c', 'echo $$']).stdout.toString().trim();

console.log('worktree-branch-release.sh');

await check('renames an idle, unlocked worktree, and leaves every busy one alone', () => {
  const root = path.join(tmp, 'r1');
  const { trees } = repo(root, 'app', [
    { name: 'idle', branch: 'feature-idle' },
    { name: 'fresh', branch: 'feature-fresh' },
    { name: 'live', branch: 'feature-live' },
    { name: 'opaque', branch: 'feature-opaque' },
    { name: 'stale', branch: 'feature-stale' },
    { name: 'mine', branch: 'worktree-mine' },
  ]);
  for (const t of ['idle', 'live', 'opaque', 'stale', 'mine']) age(trees[t].gitdir, 48);
  age(trees.fresh.gitdir, 1);
  fs.writeFileSync(path.join(trees.live.gitdir, 'locked'), `claude session live (pid ${sibling.pid} start x)\n`);
  fs.writeFileSync(path.join(trees.opaque.gitdir, 'locked'), 'bc-x / session 1234abcd\n');
  fs.writeFileSync(path.join(trees.stale.gitdir, 'locked'), `b7e-branch pid ${dead}\n`);

  const r = sweep([root]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(trees.idle.branch(), 'worktree-idle');
  assert.equal(trees.stale.branch(), 'worktree-stale', 'a lock whose pid is gone is not a claim');
  assert.equal(trees.fresh.branch(), 'feature-fresh', 'touched an hour ago — the GNU stat bug renamed exactly this');
  assert.equal(trees.live.branch(), 'feature-live', 'a live lock is a session at work');
  assert.equal(trees.opaque.branch(), 'feature-opaque', 'a lock with no pid cannot be judged, so it is left');
  assert.equal(trees.mine.branch(), 'worktree-mine');
  assert.match(log(), /RENAMED .*idle: feature-idle -> worktree-idle/);
  assert.equal(log().match(/RENAMED/g).length, 2, `one line per rename, no repeats:\n${log()}`);
});

await check('--dry-run says what it would rename and changes nothing', () => {
  const root = path.join(tmp, 'r2');
  const { trees } = repo(root, 'app', [{ name: 'idle', branch: 'feature-idle' }]);
  age(trees.idle.gitdir, 48);
  const r = sweep(['--dry-run', root]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would rename\t.*idle\tfeature-idle -> worktree-idle/);
  assert.equal(trees.idle.branch(), 'feature-idle');
});

await check('a branch tracking its live, unmerged remote branch keeps its name — it is its PR’s (bc-tnd4y.14.1, .37.1, .37.2, .41.1)', () => {
  const root = path.join(tmp, 'r7');
  const { main, trees } = repo(root, 'app', [
    { name: 'pr', branch: 'feature-pr' },
    { name: 'gone', branch: 'feature-gone' },
    { name: 'merged', branch: 'feature-merged' },
    { name: 'behind', branch: 'feature-behind' },
  ]);
  const remote = path.join(tmp, 'r7-origin.git');
  git(tmp, 'init', '-q', '--bare', remote);
  git(main, 'remote', 'add', 'origin', remote);
  git(main, 'push', '-q', '--set-upstream', 'origin', 'main');
  // Each worktree has work of its own, so main does not hold its tip until it merges.
  for (const t of ['pr', 'gone', 'merged', 'behind']) git(trees[t].wt, 'commit', '-q', '--allow-empty', '-m', t);
  // What bin/deliver.js leaves behind: `git push --set-upstream origin HEAD:<branch>`.
  for (const t of ['pr', 'gone', 'merged', 'behind']) git(trees[t].wt, 'push', '-q', '--set-upstream', 'origin', `HEAD:feature-${t}`);
  // The PR for feature-gone merged: its branch was deleted and a fetch pruned it.
  git(main, 'push', '-q', 'origin', '--delete', 'feature-gone');
  // The PR for feature-merged merged too, and — as GitHub does here — its branch stayed.
  git(main, 'merge', '-q', '--no-ff', '--no-edit', 'feature-merged');
  // feature-behind's first round merged, and its PR head then took a newer commit from
  // somewhere else (bc-tnd4y.41.1): the local tip is in main, origin/feature-behind is not.
  git(main, 'merge', '-q', '--no-ff', '--no-edit', 'feature-behind');
  const more = git(main, 'commit-tree', '-p', 'feature-behind', '-m', 'round 2', 'feature-behind^{tree}');
  git(main, 'push', '-q', 'origin', `${more}:refs/heads/feature-behind`);
  git(main, 'push', '-q', 'origin', 'main');
  git(main, 'fetch', '-q', '--prune', 'origin');
  assert.ok(git(main, 'show-ref', 'refs/remotes/origin/feature-merged'), 'the merged head is still on the remote');
  // A branch started from origin/main tracks main, which always exists; no PR has its name.
  const tmWt = path.join(main, '.claude', 'worktrees', 'trackmain');
  git(main, 'worktree', 'add', '-q', '--track', '-b', 'feature-y', tmWt, 'origin/main');
  git(tmWt, 'commit', '-q', '--allow-empty', '-m', 'y');
  assert.equal(git(tmWt, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/main');
  const trackmain = { wt: tmWt, gitdir: path.join(main, '.git', 'worktrees', 'trackmain'), branch: () => git(tmWt, 'symbolic-ref', '--short', 'HEAD') };
  assert.equal(git(main, 'rev-parse', 'refs/remotes/origin/feature-behind'), more, 'the PR head moved on past the local tip');
  for (const t of ['pr', 'gone', 'merged', 'behind']) age(trees[t].gitdir, 48);
  age(trackmain.gitdir, 48);

  const dry = sweep(['--dry-run', root]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /keep\t.*\/pr\tfeature-pr \(tracks a live, unmerged remote branch\)/);
  assert.match(dry.stdout, /keep\t.*\/behind\tfeature-behind \(tracks a live, unmerged remote branch\)/);
  assert.match(dry.stdout, /would rename\t.*\/gone\tfeature-gone -> worktree-gone/);
  assert.match(dry.stdout, /would rename\t.*\/merged\tfeature-merged -> worktree-merged/);
  assert.match(dry.stdout, /would rename\t.*\/trackmain\tfeature-y -> worktree-trackmain/);

  const r = sweep([root]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(trees.pr.branch(), 'feature-pr', 'renamed, a resumed delivery would open a second PR on worktree-pr');
  assert.equal(trees.gone.branch(), 'worktree-gone', 'its remote branch is gone, so nothing is cut off');
  assert.equal(trees.merged.branch(), 'worktree-merged', 'main holds its tip: the PR merged though its head was never deleted');
  assert.equal(trees.behind.branch(), 'feature-behind', 'the local tip merged, but its PR head has newer commits main does not hold');
  assert.equal(trackmain.branch(), 'worktree-trackmain', 'tracking origin/main does not make it a PR’s branch');
  assert.doesNotMatch(log(), /feature-pr/, 'a kept branch is not logged on every session start');
});

await check('with no main on the remote to compare with, a live upstream is still kept', () => {
  const root = path.join(tmp, 'r8');
  const { main, trees } = repo(root, 'app', [{ name: 'pr', branch: 'feature-pr' }]);
  const remote = path.join(tmp, 'r8-origin.git');
  git(tmp, 'init', '-q', '--bare', remote);
  git(main, 'remote', 'add', 'origin', remote);
  git(trees.pr.wt, 'push', '-q', '--set-upstream', 'origin', 'HEAD:feature-pr');
  age(trees.pr.gitdir, 48);
  const r = sweep([root]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(trees.pr.branch(), 'feature-pr', 'cannot tell it merged, so it is the PR’s');
});

await check('a lock that exists but cannot be read keeps its own worktree, and only that one (bc-tnd4y.14.5, .41.2)', () => {
  if (process.getuid && process.getuid() === 0) {
    console.log('       (skipped: root reads a mode-000 file)');
    return;
  }
  // A mode-000 lock makes `git worktree list --porcelain` fail for the whole repo (git 2.43
  // exits 128). The sweep then reads the worktrees' admin directories itself, so the lock
  // still reaches in_use_by_lock — which is what keeps 'shut' — and 'idle', which has no
  // lock, is still swept. Each assertion goes red without its half of the fix: put -r back
  // in in_use_by_lock and 'shut' is renamed; drop the fallback and 'idle' is left.
  const root = path.join(tmp, 'r9');
  const { trees } = repo(root, 'app', [
    { name: 'shut', branch: 'feature-shut' },
    { name: 'idle', branch: 'feature-idle' },
  ]);
  for (const t of ['shut', 'idle']) age(trees[t].gitdir, 48);
  const lock = path.join(trees.shut.gitdir, 'locked');
  fs.writeFileSync(lock, `claude session (pid ${dead})\n`);
  fs.chmodSync(lock, 0o000);
  try {
    const r = sweep([root]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(trees.shut.branch(), 'feature-shut', 'an unreadable claim is not read as no claim');
    assert.equal(trees.idle.branch(), 'worktree-idle', 'one unreadable lock does not stop the sweep for the rest of the repo');
  } finally {
    fs.chmodSync(lock, 0o644);
  }
});

await check('--idle-hours moves the window', () => {
  const root = path.join(tmp, 'r3');
  const { trees } = repo(root, 'app', [{ name: 'idle', branch: 'feature-idle' }]);
  age(trees.idle.gitdir, 5);
  sweep(['--idle-hours', '24', root]);
  assert.equal(trees.idle.branch(), 'feature-idle');
  sweep(['--idle-hours', '2', root]);
  assert.equal(trees.idle.branch(), 'worktree-idle');
});

await check('roots come from BEADCAUSE_WORKTREE_ROOTS, and a repo that has not opted in is skipped', () => {
  const a = path.join(tmp, 'r4a');
  const b = path.join(tmp, 'r4b');
  const one = repo(a, 'one', [{ name: 'w', branch: 'feature-a' }]);
  const two = repo(b, 'two', [{ name: 'w', branch: 'feature-b' }]);
  // A repo with no .claude/worktrees of its own, whose worktree still sits on a path that
  // has one in it — only the repo's opting in decides.
  const out = path.join(b, 'out');
  fs.mkdirSync(out);
  git(out, 'init', '-q', '-b', 'main');
  git(out, 'commit', '-q', '--allow-empty', '-m', 'first');
  const outWt = path.join(b, 'parked', '.claude', 'worktrees', 'w');
  git(out, 'worktree', 'add', '-q', '-b', 'feature-c', outWt);
  age(path.join(out, '.git', 'worktrees', 'w'), 48);
  for (const r of [one, two]) age(r.trees.w.gitdir, 48);
  const r = sweep([], { BEADCAUSE_WORKTREE_ROOTS: `${a}:${b}` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(one.trees.w.branch(), 'worktree-w');
  assert.equal(two.trees.w.branch(), 'worktree-w');
  assert.equal(git(outWt, 'symbolic-ref', '--short', 'HEAD'), 'feature-c', 'no .claude/worktrees, not swept');
});

await check('one sweep at a time: a held lock means the second does nothing', () => {
  const root = path.join(tmp, 'r5');
  const { trees } = repo(root, 'app', [{ name: 'idle', branch: 'feature-idle' }]);
  age(trees.idle.gitdir, 48);
  const lock = path.join(tmpdir, `worktree-branch-release.${process.getuid()}.lock`);
  fs.mkdirSync(lock);
  sweep([root]);
  assert.equal(trees.idle.branch(), 'feature-idle', 'another sweep holds the lock');
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  fs.utimesSync(lock, old, old);
  sweep([root]);
  assert.equal(trees.idle.branch(), 'worktree-idle', 'a lock older than an hour is a sweep that died');
  assert.ok(!fs.existsSync(lock), 'and the lock is given back');
});

await check('detach returns at once and the sweep still happens', async () => {
  const root = path.join(tmp, 'r6');
  const { trees } = repo(root, 'app', [{ name: 'idle', branch: 'feature-idle' }]);
  age(trees.idle.gitdir, 48);
  const t0 = Date.now();
  // What the SessionStart hook runs: a payload on stdin it never reads, and no wait.
  const r = spawnSync('bash', [SCRIPT, 'detach', root], { env: env(), input: '{"hook_event_name":"SessionStart"}', encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '', 'a SessionStart hook that prints is injecting context');
  assert.ok(Date.now() - t0 < 5000, 'the hook must not wait on the sweep');
  for (let i = 0; i < 100 && trees.idle.branch() !== 'worktree-idle'; i += 1) await new Promise((res) => setTimeout(res, 100));
  assert.equal(trees.idle.branch(), 'worktree-idle');
});

await check('with no roots at all it sweeps the directory this checkout sits in, and exits 0', () => {
  const r = sweep(['--dry-run']);
  assert.equal(r.status, 0, r.stderr);
});

sibling.kill();
await cleanupTmp(tmp);
console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n${ran} passed\n`);
process.exit(failures ? 1 : 0);
