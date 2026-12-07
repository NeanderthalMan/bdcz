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
const { ensureBranch, slugify, branchName, treePath, Refused } = await import(path.join(ROOT, 'lib', 'branch.js'));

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

await check('a second call returns the same tree, reused, creating nothing', async () => {
  const again = await ensureBranch({ main, bead: 'bc-x.1', slug: 'other', pid: 4243 });
  assert.equal(again.status, 'reused');
  assert.equal(again.path, first.path);
  assert.equal(again.branch, first.branch);
  assert.equal(again.live, false);
  assert.equal(sh(main, 'worktree', 'list').trim().split('\n').length, 2);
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
