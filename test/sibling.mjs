#!/usr/bin/env node
//
// b7e-sibling — a fresh, locked worktree in a sibling repo, one spelling (cl-rg87.4).
//
//   node test/sibling.mjs
//
// Real git against a temp origin + clone; nothing is mocked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSibling } from '../lib/sibling.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'b7e-sibling.js');
let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`  PASS  ${name}`); } catch (e) { failures += 1; console.log(`  FAIL  ${name}: ${e.message}`); }
}
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'b7e-sibling-'));
const origin = path.join(tmp, 'origin.git');
const root = path.join(tmp, 'northwind.dev');
fs.mkdirSync(root);
git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
const svc = path.join(root, 'svc');
git(tmp, 'clone', '-q', origin, svc);
for (const [k, v] of [['user.name', 't'], ['user.email', 't@t']]) git(svc, 'config', k, v);
fs.writeFileSync(path.join(svc, 'a'), '1');
git(svc, 'add', '.'); git(svc, 'commit', '-qm', 'one'); git(svc, 'push', '-q', 'origin', 'HEAD:main');
git(svc, 'checkout', '-qb', 'JIRA-1-pr');
fs.writeFileSync(path.join(svc, 'a'), '2');
git(svc, 'commit', '-qam', 'pr work'); git(svc, 'push', '-q', 'origin', 'JIRA-1-pr');
const prSha = git(svc, 'rev-parse', '--short', 'HEAD');
git(svc, 'checkout', '-q', 'main');
// a dead worktree holds the PR branch (the cl-7339.6 case)
git(svc, 'worktree', 'add', '-q', path.join(tmp, 'dead'), 'JIRA-1-pr');
// origin main moves ahead of the PR branch
fs.writeFileSync(path.join(svc, 'b'), 'x'); git(svc, 'add', '.'); git(svc, 'commit', '-qm', 'two');
git(svc, 'push', '-q', 'origin', 'HEAD:main');

const at = createSibling({ root, repo: 'svc', slug: 'audit-step', at: 'JIRA-1-pr', bead: 'cl-2yae' });
check('--at PR branch succeeds while a dead worktree holds it, no -f', () => assert.ok(at.ok, at.error));
check('starts at the PR branch head', () => assert.equal(at.head, prSha));
check('branch is worktree-<slug>-<tag>, never the PR branch', () => {
  assert.match(at.branch, /^worktree-audit-step-[0-9a-f]{3}$/);
  assert.throws(() => git(svc, 'rev-parse', '--verify', 'refs/heads/JIRA-1-pr^{x}'));
});
check('push target is the PR branch and upstream is configured', () => {
  assert.equal(at.pushTarget, 'HEAD:JIRA-1-pr');
  assert.equal(git(at.path, 'config', `branch.${at.branch}.merge`), 'refs/heads/JIRA-1-pr');
});
check('locked with the bead in the reason', () => {
  assert.ok(at.locked);
  assert.match(git(svc, 'worktree', 'list', '--porcelain'), /locked cl-2yae \/ session/);
});
check('reports behind origin/main', () => assert.equal(at.behindMain, 1));

const main = createSibling({ root, repo: 'svc', slug: 'plain' });
check('default starts at origin/main, no push target, untracked', () => {
  assert.ok(main.ok); assert.equal(main.start, 'origin/main'); assert.equal(main.pushTarget, null);
  assert.equal(main.behindMain, 0);
  const r = spawnSync('git', ['-C', main.path, 'config', `branch.${main.branch}.merge`], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
});
check('two runs with the same slug get distinct worktrees', () => {
  const b = createSibling({ root, repo: 'svc', slug: 'plain' });
  assert.ok(b.ok); assert.notEqual(b.path, main.path);
});
check('unknown --at is refused with code 2 and creates nothing', () => {
  const n = git(svc, 'worktree', 'list').split('\n').length;
  const r = createSibling({ root, repo: 'svc', slug: 'x', at: 'nope-branch' });
  assert.equal(r.ok, false); assert.equal(r.code, 2);
  assert.equal(git(svc, 'worktree', 'list').split('\n').length, n);
});
check('non-repo and bad slug are refused', () => {
  assert.equal(createSibling({ root, repo: 'missing', slug: 'x' }).code, 2);
  assert.equal(createSibling({ root, repo: 'svc', slug: '../x' }).code, 2);
});
check('CLI: exit 0 and prints the path; --json parses', () => {
  const r = spawnSync('node', [BIN, 'svc', 'cli', '--root', root, '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(JSON.parse(r.stdout).path));
  const bad = spawnSync('node', [BIN, 'svc'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
});

fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
