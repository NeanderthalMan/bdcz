#!/usr/bin/env node
/**
 * lib/deadlocks.js — bc-i6wmp. A resolver must not stand down on a worktree lock whose
 * holder is dead: the daemon releases such a lock before the window opens, and leaves a
 * live holder's lock, or one it cannot attribute, exactly where it is.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { releaseDeadLocks } = await import(path.join(HERE, '..', 'lib', 'deadlocks.js'));
const { conflictPromptFor } = await import(path.join(HERE, '..', 'lib', 'session.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-deadlocks-')));
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });

let failures = 0;
let ran = 0;
function check(name, fn) {
  ran += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 6).join('\n       ')}`);
  }
}

// A pid that existed and is now gone: a child that has already exited and been reaped.
const deadPid = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout.trim();

const main = path.join(tmp, 'main');
fs.mkdirSync(main);
git(main, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(main, 'a.txt'), 'a\n');
git(main, 'add', '-A');
git(main, 'commit', '-q', '-m', 'base');
const tree = (name, branch, reason) => {
  const p = path.join(tmp, name);
  git(main, 'worktree', 'add', '-q', '-b', branch, p);
  if (reason !== undefined) git(main, 'worktree', 'lock', '--reason', reason, p);
  return p;
};
const locked = (p) => {
  const block = git(main, 'worktree', 'list', '--porcelain').split('\n\n').find((b) => b.startsWith(`worktree ${p}\n`)) || '';
  return /\nlocked/.test(block);
};

console.log("a resolver's worktree lock whose holder is dead (bc-i6wmp)");

const dead = tree('dead', 'feat-dead', `resolver pid ${deadPid} #622`);
const live = tree('live', 'feat-live', `resolver pid ${process.pid} #629`);
const nopid = tree('nopid', 'feat-nopid', 'somebody, no pid');
const other = tree('other', 'feat-other', `resolver pid ${deadPid} #633`);

check('a lock naming a dead pid is released', () => {
  const r = releaseDeadLocks(main, 'feat-dead');
  assert.deepEqual(r.released.map((x) => x.path), [dead]);
  assert.equal(locked(dead), false, 'the tree has to be unlocked on disk');
});

check('a lock naming a live pid is kept', () => {
  const r = releaseDeadLocks(main, 'feat-live');
  assert.deepEqual(r.released, []);
  assert.deepEqual(r.kept.map((x) => x.path), [live]);
  assert.equal(locked(live), true);
});

check('a lock with no pid in it is kept — nothing says its holder is gone', () => {
  const r = releaseDeadLocks(main, 'feat-nopid');
  assert.deepEqual(r.released, []);
  assert.equal(locked(nopid), true);
});

check("only the pull request's own branch is touched", () => {
  assert.equal(locked(other), true, 'a dead lock on another branch is the tidy sweep’s, not this');
});

check('nothing to do and nowhere to do it are both quiet', () => {
  assert.deepEqual(releaseDeadLocks(main, 'no-such-branch'), { released: [], kept: [] });
  assert.deepEqual(releaseDeadLocks(path.join(tmp, 'not-a-repo'), 'x'), { released: [], kept: [] });
  assert.deepEqual(releaseDeadLocks(main, ''), { released: [], kept: [] });
});

check('the brief says which lock was released, and says nothing when none was', () => {
  const row = { number: 622, branch: 'feat-dead', base: 'main', title: 't', repo: 'demo' };
  const plain = conflictPromptFor('demo', row, 'Adam');
  assert.doesNotMatch(plain, /beadcause released the lock/);
  const told = conflictPromptFor('demo', row, 'Adam', { released: [{ path: dead, reason: `resolver pid ${deadPid} #622` }] });
  assert.match(told, /beadcause released the lock on `[^`]*dead`/);
  assert.match(told, new RegExp(`resolver pid ${deadPid} #622`));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} of ${ran} failed` : `\n${ran} passed`);
process.exit(failures ? 1 : 0);
