#!/usr/bin/env node
//
// b7e-lanes — the PATH wrapper over a checkout's scripts/b7e_lanes.py (dv-5i2.185).
//
//   npm test
//   node test/b7elanes.mjs
//
// The script is delmar's, so this builds a throwaway git repo carrying a stub
// scripts/b7e_lanes.py and proves the wrapper finds it (in the checkout, and from a linked
// worktree via the main checkout), passes argv through verbatim, and returns its exit status.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-lanes');

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${err.message}`);
  }
};
const run = (args, cwd) => spawnSync('node', [BIN, ...args], { cwd, encoding: 'utf8' });

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-lanes-test-'));
process.on('exit', () => removeTreeSync(tmp));
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'pipe' });

const repo = path.join(tmp, 'repo');
fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
fs.writeFileSync(
  path.join(repo, 'scripts', 'b7e_lanes.py'),
  'import os, sys\nprint("ARGS=" + "|".join(sys.argv[1:]))\nprint("CWD=" + os.path.basename(os.getcwd()))\nsys.exit(3 if "--fail" in sys.argv else 0)\n',
);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'add', '.');
git(repo, 'commit', '-q', '-m', 'stub');
const wt = path.join(tmp, 'wt');
git(repo, 'worktree', 'add', '-q', '-b', 'side', wt);
fs.rmSync(path.join(wt, 'scripts'), { recursive: true }); // the worktree's own copy is gone: must fall back
const bare = path.join(tmp, 'bare');
fs.mkdirSync(bare);
git(bare, 'init', '-q', '-b', 'main');

check('passes argv through verbatim and runs from the checkout root', () => {
  const r = run(['dv-1', 'a/b.md', '--label', 'x', '--json'], repo);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ARGS=dv-1\|a\/b\.md\|--label\|x\|--json/);
  assert.match(r.stdout, /CWD=repo/);
});
check('returns the script’s exit status', () => assert.equal(run(['dv-1', '--fail'], repo).status, 3));
check('from a linked worktree without the script, falls back to the main checkout', () => {
  const r = run(['dv-1'], wt);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ARGS=dv-1/);
});
check('--dir names another checkout and is not passed on', () => {
  const r = run(['--dir', repo, 'dv-2'], bare);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ARGS=dv-2\n/);
});
check('no script anywhere: exit 4, says where it looked', () => {
  const r = run(['dv-1'], bare);
  assert.equal(r.status, 4);
  assert.match(r.stderr, /no scripts\/b7e_lanes\.py/);
});
check('no arguments: usage and exit 2; --help exit 0', () => {
  assert.equal(run([], repo).status, 2);
  const h = run(['--help'], repo);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /usage: b7e-lanes/);
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nb7e-lanes: all passed');
