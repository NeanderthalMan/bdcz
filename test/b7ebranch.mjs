#!/usr/bin/env node
//
// b7e-branch — a bead's own worktree off origin/main, locked and ready (bc-xl7n.282).
//
//   node test/b7ebranch.mjs
//
// Acceptance, replayed against a throwaway repo with a bare origin: main checkout dirty
// and parked on another branch; one call creates the tree; a second returns it (exit-3
// case, `reused`); main's `git status` is byte-identical before and after.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-branch');
const { ensureBranch, slugify, branchName, treePath, Refused, lockPid, lockHolder, lockReason, staleLock } = await import(path.join(ROOT, 'lib', 'branch.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-branch-')));
process.on('exit', () => removeTreeSync(tmp));

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran++;
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL  ${name}\n        ${String(err.message || err).split('\n').join('\n        ')}`);
  }
}
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

const origin = path.join(tmp, 'origin.git');
const main = path.join(tmp, 'work', 'repo');
fs.mkdirSync(main, { recursive: true });
sh(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
sh(main, 'init', '-q', '-b', 'main');
sh(main, 'config', 'user.email', 't@t');
sh(main, 'config', 'user.name', 't');
fs.writeFileSync(path.join(main, 'a.txt'), 'one\n');
sh(main, 'add', '.');
sh(main, 'commit', '-qm', 'one');
sh(main, 'remote', 'add', 'origin', origin);
sh(main, 'push', '-q', 'origin', 'main');
// origin moves ahead of local main: the fetch is what makes the base fresh.
fs.writeFileSync(path.join(main, 'a.txt'), 'two\n');
sh(main, 'commit', '-qam', 'two');
sh(main, 'push', '-q', 'origin', 'main');
sh(main, 'reset', '-q', '--hard', 'HEAD~1');
// park main on another branch, dirty
sh(main, 'checkout', '-q', '-b', 'parked');
fs.writeFileSync(path.join(main, 'a.txt'), 'dirty\n');
fs.writeFileSync(path.join(main, 'untracked.txt'), 'x\n');
fs.mkdirSync(path.join(main, 'node_modules'));

const status = () => sh(main, 'status', '--porcelain=v2', '--branch');
const before = status();
const head = (dir) => sh(dir, 'rev-parse', 'HEAD').trim();

let first;
await check('slug and names are one spelling', () => {
  assert.equal(slugify('Fix: the Board render!'), 'fix-the-board-render');
  assert.equal(slugify('???'), 'work');
  assert.equal(branchName('bc-x.1', 'a b'), 'bc-x.1-a-b');
  assert.equal(treePath('/p/repo', 'bc-x.1'), '/p/bc-x.1-wt');
});

await check('creates a locked tree on a new branch at the fetched origin/main', async () => {
  first = await ensureBranch({ main, bead: 'bc-x.1', slug: 'thing', pid: 4242 });
  assert.equal(first.status, 'created');
  assert.equal(first.branch, 'bc-x.1-thing');
  assert.equal(first.path, path.join(tmp, 'work', 'bc-x.1-wt'));
  const originMain = sh(main, 'rev-parse', 'origin/main').trim();
  assert.equal(first.sha, originMain);
  assert.equal(head(first.path), originMain);
  assert.equal(fs.readFileSync(path.join(first.path, 'a.txt'), 'utf8'), 'two\n');
  assert.equal(sh(first.path, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'bc-x.1-thing');
  assert.ok(fs.existsSync(path.join(first.path, 'node_modules')), 'node_modules linked');
  const list = sh(main, 'worktree', 'list', '--porcelain');
  assert.match(list, /locked b7e-branch pid 4242/);
});

await check('lockPid walks up to the claude session, not the throwaway bash shell', () => {
  const rows = {
    900: { ppid: 800, args: '/bin/bash -c source ~/.claude/shell-snapshots/x.sh && eval b7e-branch' },
    800: { ppid: 700, args: '/home/u/.local/bin/claude --permission-mode auto' },
    700: { ppid: 1, args: 'zsh' },
  };
  assert.equal(lockPid({ start: 900, table: (p) => rows[p] || null }), 800);
  assert.equal(lockPid({ start: 700, table: (p) => rows[p] || null }), 700, 'no claude ancestor: ppid');
  assert.deepEqual(lockHolder({ start: 900, table: (p) => rows[p] || null }), { pid: 800, shell: false });
  assert.deepEqual(lockHolder({ start: 700, table: (p) => rows[p] || null }), { pid: 700, shell: true }, 'the fallback says so');
  assert.equal(lockReason(800), 'b7e-branch pid 800');
  assert.equal(lockReason(700, { shell: true }), 'b7e-branch shell pid 700');
});

await check('a second call returns the same tree, reused, creating nothing', async () => {
  const again = await ensureBranch({ main, bead: 'bc-x.1', slug: 'other', pid: 4243 });
  assert.equal(again.status, 'reused');
  assert.equal(again.path, first.path);
  assert.equal(again.branch, first.branch);
  assert.equal(again.live, false);
  assert.equal(sh(main, 'worktree', 'list').trim().split('\n').length, 2);
});

const lockOf = (dir) => {
  const block = sh(main, 'worktree', 'list', '--porcelain').split('\n\n').find((b) => b.startsWith(`worktree ${dir}\n`));
  return /\nlocked ?(.*)/.exec(block || '')?.[1] ?? null;
};
const relock = (reason) => {
  sh(main, 'worktree', 'unlock', first.path);
  sh(main, 'worktree', 'lock', '--reason', reason, first.path);
};
// A fake process table: 5001 is the session doing the reuse, 6001 another live claude,
// 7001 a live bash (the pre-bc-tnd4y.13 wrapper pid, or a reused one), 8001 a resolver.
const procs = {
  5001: { ppid: 1, args: '/home/u/.local/bin/claude --permission-mode auto' },
  6001: { ppid: 1, args: 'claude --resume abc' },
  7001: { ppid: 1, args: '/bin/bash -c source ~/.claude/shell-snapshots/x.sh' },
  8001: { ppid: 1, args: 'node bin/resolver.js' },
};
const fakes = { alive: (p) => Boolean(procs[p]), table: (p) => procs[p] || null };
const reuse = () => ensureBranch({ main, bead: 'bc-x.1', slug: 'thing', pid: 5001, ...fakes });

await check('staleLock: dead pid or our-shape non-claude pid is stale; live claude, own pid, no pid, foreign shapes are not', () => {
  assert.equal(staleLock('b7e-branch pid 9999', { pid: 5001, ...fakes }), true, 'dead');
  assert.equal(staleLock('b7e-branch pid 7001', { pid: 5001, ...fakes }), true, 'live bash');
  assert.equal(staleLock('b7e-branch pid 6001', { pid: 5001, ...fakes }), false, 'live claude, not ours');
  assert.equal(staleLock('b7e-branch pid 5001', { pid: 5001, ...fakes }), false, 'ours');
  assert.equal(staleLock('live session: b7e-keep (bc-2pysw)', { pid: 5001, ...fakes }), false, 'no pid');
  assert.equal(staleLock('resolver pid 8001 #12', { pid: 5001, ...fakes }), false, 'resolver is live and legitimately not claude');
  assert.equal(staleLock('claude session x (pid 9999 start y)', { pid: 5001, ...fakes }), true, 'any shape, dead pid');
});

await check('staleLock: a shell-fallback lock is judged by liveness alone (bc-tnd4y.32.1)', () => {
  assert.equal(staleLock('b7e-branch shell pid 7001', { pid: 5001, ...fakes }), false, 'a live hand-run claim is not stolen');
  assert.equal(staleLock('b7e-branch shell pid 8001', { pid: 5001, ...fakes }), false, 'a live daemon node process neither');
  assert.equal(staleLock('b7e-branch shell pid 9999', { pid: 5001, ...fakes }), true, 'a dead one is healed');
  assert.equal(staleLock('b7e-branch shell pid 5001', { pid: 5001, ...fakes }), false, 'ours');
  // the old claude-shaped lock naming a live non-claude pid is still healed, and a resolver's is not
  assert.equal(staleLock('b7e-branch pid 7001', { pid: 5001, ...fakes }), true);
  assert.equal(staleLock('resolver pid 8001 #12', { pid: 5001, ...fakes }), false);
});

await check('reuse relocks a tree whose lock names a dead pid', async () => {
  relock('b7e-branch pid 9999');
  const res = await reuse();
  assert.equal(res.status, 'reused');
  assert.equal(res.relocked, 'b7e-branch pid 9999');
  assert.equal(lockOf(first.path), 'b7e-branch pid 5001');
});

await check('reuse relocks a tree whose b7e-branch lock names a live non-claude pid', async () => {
  relock('b7e-branch pid 7001');
  const res = await reuse();
  assert.equal(res.relocked, 'b7e-branch pid 7001');
  assert.equal(lockOf(first.path), 'b7e-branch pid 5001');
});

await check("reuse leaves a live claude session's lock alone, and a lock with no pid", async () => {
  relock('b7e-branch pid 6001');
  let res = await reuse();
  assert.equal(res.relocked, undefined);
  assert.equal(lockOf(first.path), 'b7e-branch pid 6001');
  relock('live session: b7e-keep (bc-2pysw)');
  res = await reuse();
  assert.equal(res.relocked, undefined);
  assert.equal(lockOf(first.path), 'live session: b7e-keep (bc-2pysw)');
});

await check('reuse leaves a live shell-fallback lock alone', async () => {
  relock('b7e-branch shell pid 7001');
  const res = await reuse();
  assert.equal(res.relocked, undefined);
  assert.equal(res.lock, 'b7e-branch shell pid 7001');
  assert.equal(lockOf(first.path), 'b7e-branch shell pid 7001');
});

await check('a relock that does not take is reported as failed, not relocked, and is not fatal (bc-tnd4y.32.2)', async () => {
  if (process.getuid?.() === 0) return;
  relock('b7e-branch pid 9999');
  // git unlocks by deleting <admin>/locked; a read-only admin dir makes that fail, so the
  // stale lock stays. root ignores the mode, so there the precondition cannot be posed.
  const admin = sh(first.path, 'rev-parse', '--git-dir').trim();
  fs.chmodSync(admin, 0o555);
  try {
    const res = await reuse();
    assert.equal(res.status, 'reused');
    assert.equal(res.relocked, undefined, 'no heal is claimed');
    assert.deepEqual(res.relockFailed, { was: 'b7e-branch pid 9999', now: 'b7e-branch pid 9999' });
    assert.equal(res.locked, true);
    assert.equal(res.lock, 'b7e-branch pid 9999');
  } finally {
    fs.chmodSync(admin, 0o755);
  }
  assert.equal(lockOf(first.path), 'b7e-branch pid 9999');
});

await check('reuse locks an unlocked tree', async () => {
  sh(main, 'worktree', 'unlock', first.path);
  const res = await reuse();
  assert.equal(res.relocked, undefined);
  assert.equal(lockOf(first.path), 'b7e-branch pid 5001');
});

await check("main's status is byte-identical before and after", () => {
  assert.equal(status(), before);
});

await check('a bad bead id and an unresolvable --from are refused', async () => {
  await assert.rejects(ensureBranch({ main, bead: 'bad id', slug: 's' }), Refused);
  await assert.rejects(ensureBranch({ main, bead: 'bc-y.2', slug: 's', from: 'no-such-ref' }), Refused);
});

await check('a path in the way is refused, not overwritten', async () => {
  fs.mkdirSync(path.join(tmp, 'work', 'bc-z.3-wt'));
  await assert.rejects(ensureBranch({ main, bead: 'bc-z.3', slug: 's' }), Refused);
});

await check('the command refuses without -w and -b (exit 2) and prints usage on --help', () => {
  const r = spawnSync(process.execPath, [BIN], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /-w\/--workspace is required/);
  const h = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /exit 0 created, 3 reused, 2 refused/);
});

console.log(`\n${ran - failures}/${ran} checks`);
process.exit(failures ? 1 : 0);
