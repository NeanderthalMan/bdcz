#!/usr/bin/env node
//
// scripts/worktree-setup.sh — the PostToolUse(EnterWorktree) / SessionStart hook that does
// a new worktree's chores (bc-xfjr7).
//
//   node test/worktreesetup.mjs
//
// A throwaway repo with a main checkout and linked worktrees, driven through both modes:
// a fresh worktree-* branch behind main is fast-forwarded on `enter` and never on `start`,
// a branch with its own commits is left alone and silent, node_modules is linked and
// excluded, a relative hooksPath that exists only in the main checkout is made absolute
// while a tracked one is left alone, and env.BEADS_DIR in settings is warned about.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'scripts', 'worktree-setup.sh');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wtsetup-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const home = path.join(tmp, 'home');
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });

const env = {
  ...process.env,
  HOME: home,
  CLAUDE_CONFIG_DIR: '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

function run(mode, payload) {
  const r = spawnSync('bash', [SCRIPT, mode], { input: JSON.stringify(payload), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return null;
  const h = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(h.hookEventName, mode === 'enter' ? 'PostToolUse' : 'SessionStart');
  return h.additionalContext;
}

// main checkout: a package.json, node_modules, husky's untracked .husky/_ with a relative hooksPath
const main = path.join(tmp, 'repo');
fs.mkdirSync(main);
git(main, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(main, 'package.json'), '{}\n');
fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules/\n.husky/_\n');
git(main, 'add', '.');
git(main, 'commit', '-qm', 'one');
fs.mkdirSync(path.join(main, 'node_modules'));
fs.mkdirSync(path.join(main, '.husky', '_'), { recursive: true });
git(main, 'config', 'core.hooksPath', '.husky/_');

// a fresh worktree-* branch, then main moves on
const fresh = path.join(main, '.claude', 'worktrees', 'fresh');
git(main, 'worktree', 'add', '-q', '-b', 'worktree-fresh', fresh);
// a branch with its own commit
const own = path.join(tmp, 'own-wt');
git(main, 'worktree', 'add', '-q', '-b', 'feature', own);
fs.writeFileSync(path.join(own, 'f.txt'), 'x\n');
git(own, 'add', 'f.txt');
git(own, 'commit', '-qm', 'own');
fs.writeFileSync(path.join(main, 'b.txt'), 'b\n');
git(main, 'add', 'b.txt');
git(main, 'commit', '-qm', 'two');
const mainSha = git(main, 'rev-parse', 'HEAD');

// start mode never moves a branch: it warns about the stale base
let ctx = run('start', { cwd: fresh });
assert.match(ctx, /behind local main and was not moved/);
assert.notEqual(git(fresh, 'rev-parse', 'HEAD'), mainSha, 'start must not fast-forward');
// ...but it did the shared chores: hooksPath made absolute, node_modules linked + excluded
assert.match(ctx, /Fixed git hooks/);
assert.equal(git(main, 'config', '--get', 'core.hooksPath'), fs.realpathSync(path.join(main, '.husky', '_')));
assert.ok(fs.lstatSync(path.join(fresh, 'node_modules')).isSymbolicLink());
assert.match(fs.readFileSync(path.join(main, '.git', 'info', 'exclude'), 'utf8'), /^\/node_modules$/m);
assert.equal(git(fresh, 'status', '--porcelain'), '', 'the link must not show as untracked');

// enter mode on the fresh worktree, found from the tool response: fast-forwarded
ctx = run('enter', { cwd: main, tool_name: 'EnterWorktree', tool_response: { message: `Created worktree at ${fresh} on branch worktree-fresh` } });
assert.match(ctx, /Fast-forwarded worktree-fresh to main/);
assert.equal(git(fresh, 'rev-parse', 'HEAD'), mainSha);
// and a second run has nothing to say
assert.equal(run('enter', { cwd: fresh, tool_response: {} }), null);

// a branch with its own commits behind main: not moved, and nothing said
const ownSha = git(own, 'rev-parse', 'HEAD');
ctx = run('enter', { cwd: own, tool_response: {} });
assert.ok(ctx === null || !/behind/.test(ctx), ctx);
assert.equal(git(own, 'rev-parse', 'HEAD'), ownSha);

// a fresh worktree-* branch with uncommitted changes: warned, not moved
const dirty = path.join(tmp, 'dirty-wt');
git(main, 'worktree', 'add', '-q', '-b', 'worktree-dirty', dirty, 'HEAD~1');
fs.writeFileSync(path.join(dirty, 'package.json'), '{"x":1}\n');
ctx = run('enter', { cwd: dirty, tool_response: {} });
assert.match(ctx, /was not moved/);
assert.notEqual(git(dirty, 'rev-parse', 'HEAD'), mainSha);

// the main checkout itself: nothing to do
assert.equal(run('start', { cwd: main }), null);

// a relative hooksPath to a TRACKED directory exists in every worktree: left alone
git(main, 'config', 'core.hooksPath', 'githooks');
fs.mkdirSync(path.join(main, 'githooks'));
fs.writeFileSync(path.join(main, 'githooks', 'pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
git(main, 'add', 'githooks');
git(main, 'commit', '-qm', 'hooks');
git(fresh, 'merge', '-q', '--ff-only', 'main');
assert.equal(run('start', { cwd: fresh }), null);
assert.equal(git(main, 'config', '--get', 'core.hooksPath'), 'githooks');

// env.BEADS_DIR in settings: warned at start, not on enter
fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { BEADS_DIR: '/x' } }));
assert.match(run('start', { cwd: tmp }), /env\.BEADS_DIR/);
assert.equal(run('enter', { cwd: tmp, tool_response: {} }), null);

// fails open: garbage in, nothing out, exit 0
const bad = spawnSync('bash', [SCRIPT, 'enter'], { input: 'not json', encoding: 'utf8', env: { ...env, PWD: tmp }, cwd: tmp });
assert.equal(bad.status, 0);

console.log('worktreesetup: fast-forward on enter only, own commits left alone, node_modules, hooksPath, BEADS_DIR ok');
