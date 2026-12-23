#!/usr/bin/env node
/**
 * lib/seedattrs.js — bc-wxdro. A branch carrying a stale `.gitattributes` into a downmerge
 * applies `union` to a file main took off that list, and silently keeps the block main
 * deleted. Reproduced here with real git: first the damage, then the seed that prevents it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { seedAttributes, SEED_MESSAGE } = await import(path.join(HERE, '..', 'lib', 'seedattrs.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-seedattrs-'));
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
const put = (dir, file, text) => fs.writeFileSync(path.join(dir, file), text);
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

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

/**
 * The bc-wxdro shape: `grants.js` was on the union list with a block in it; the branch
 * forks; main takes the file off the list and deletes the block; the branch appends a line
 * inside the block. Returns the repo with `feature` checked out and `main` as the base.
 */
function scenario(name, { branchEditsAttrs = false } = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  put(dir, '.gitattributes', 'grants.js merge=union\nlog.md merge=union\n');
  put(dir, 'grants.js', 'head\nBLOCK-1\nBLOCK-2\ntail\n');
  put(dir, 'log.md', 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feature');
  // Inside the block, as a branch registering one more entry does — the overlap is what
  // makes union matter.
  put(dir, 'grants.js', 'head\nBLOCK-1\nBLOCK-2\nBLOCK-3\ntail\n');
  if (branchEditsAttrs) put(dir, '.gitattributes', 'grants.js merge=union\nlog.md merge=union\nother.md merge=union\n');
  git(dir, 'commit', '-q', '-am', 'branch work');
  git(dir, 'checkout', '-q', 'main');
  put(dir, '.gitattributes', 'log.md merge=union\n');
  put(dir, 'grants.js', 'head\ntail\n');
  git(dir, 'commit', '-q', '-am', 'main takes grants.js off union and deletes the block');
  git(dir, 'checkout', '-q', 'feature');
  return dir;
}

console.log('seeding .gitattributes before a downmerge (bc-wxdro)');

check('without the seed, the stale union keeps what main deleted — and git calls it clean', () => {
  const dir = scenario('unseeded');
  git(dir, 'merge', '-q', '--no-edit', 'main'); // throws on a conflict; it does not conflict
  assert.match(read(dir, 'grants.js'), /BLOCK-1/, 'this is the bug the seed exists for: the block came back');
});

check('with the seed, the same merge conflicts instead of restoring the block', () => {
  const dir = scenario('seeded');
  const r = seedAttributes(dir, 'main');
  assert.equal(r.seeded, true, r.reason);
  assert.equal(git(dir, 'log', '-1', '--format=%s').trim(), SEED_MESSAGE('main'));
  assert.equal(read(dir, '.gitattributes'), 'log.md merge=union\n');
  assert.throws(() => git(dir, 'merge', '-q', '--no-edit', 'main'), 'a conflict is the right answer here');
  assert.match(git(dir, 'diff', '--name-only', '--diff-filter=U'), /grants\.js/);
});

check('a second run is a no-op', () => {
  const dir = scenario('twice');
  seedAttributes(dir, 'main');
  const head = git(dir, 'rev-parse', 'HEAD');
  const r = seedAttributes(dir, 'main');
  assert.equal(r.seeded, false);
  assert.match(r.reason, /already matches/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'no empty commit');
});

check('a branch that edited .gitattributes itself keeps its own copy', () => {
  const dir = scenario('own-edit', { branchEditsAttrs: true });
  const head = git(dir, 'rev-parse', 'HEAD');
  const r = seedAttributes(dir, 'main');
  assert.equal(r.seeded, false);
  assert.match(r.reason, /edits .gitattributes itself/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
});

check('a branch forked before .gitattributes existed is given it', () => {
  const dir = path.join(tmp, 'pre-attrs');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  put(dir, 'a.txt', 'a\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feature');
  put(dir, 'b.txt', 'b\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'branch');
  git(dir, 'checkout', '-q', 'main');
  put(dir, '.gitattributes', 'a.txt merge=union\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'attrs');
  git(dir, 'checkout', '-q', 'feature');
  const r = seedAttributes(dir, 'main');
  assert.equal(r.seeded, true, r.reason);
  assert.equal(read(dir, '.gitattributes'), 'a.txt merge=union\n');
});

check('a base with no .gitattributes leaves the branch alone', () => {
  const dir = path.join(tmp, 'none');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  put(dir, 'a.txt', 'a\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const r = seedAttributes(dir, 'main');
  assert.equal(r.seeded, false);
  assert.match(r.reason, /has no .gitattributes/);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} of ${ran} failed` : `\n${ran} passed`);
process.exit(failures ? 1 : 0);
