#!/usr/bin/env node
//
// b7e-deliverplan — what bin/deliver.js would do, without running it (bc-dgx7.214).
//
//   node test/b7edeliverplan.mjs
//
// buildPlan() is pure and is proved against the redelivery cases the audit named: an
// open PR whose title the bead has since changed (the retitle six sessions had to undo),
// a stacked base, a fast-forward onto an already-pushed branch, a diverged remote.
// pushAction is proved against a real throwaway git repo for the ancestry half.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { buildPlan, pushAction, renderPlan } = await import(path.join(ROOT, 'lib', 'deliverplan.js'));
const { prTitle } = await import(path.join(ROOT, 'lib', 'prtext.js'));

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

const facts = (over = {}) => ({
  dir: '/w',
  slug: 'o/r',
  remoteUrl: 'https://github.com/o/r.git',
  branch: 'worktree-x',
  remoteBranch: null,
  base: 'main',
  upstream: 'origin/main',
  ahead: 2,
  dirty: [],
  headSha: 'bbb',
  remoteSha: '',
  headContainsRemote: false,
  request: null,
  bead: { id: 'bc-1', title: 'bc-1: Make the thing work' },
  titleArg: undefined,
  ...over,
});

check('new branch: push new, create PR, title from prTitle', () => {
  const p = buildPlan(facts());
  assert.equal(p.push.action, 'new');
  assert.equal(p.pr.action, 'create');
  assert.equal(p.title, prTitle('bc-1', 'bc-1: Make the thing work'));
  assert.equal(p.wouldRun, true);
});

check('--branch redirects the push target and the PR lookup name', () => {
  const p = buildPlan(facts({ remoteBranch: 'JIRA-1-feature', remoteSha: 'aaa', headContainsRemote: true }));
  assert.equal(p.localBranch, 'worktree-x');
  assert.equal(p.remoteBranch, 'JIRA-1-feature');
  assert.equal(p.push.action, 'fast-forward');
});

check('open PR with a stale title: reused, body kept, retitle predicted', () => {
  const p = buildPlan(
    facts({ request: { number: 307, state: 'OPEN', title: 'Old title', isDraft: false, baseRefName: 'main', url: 'u' } })
  );
  assert.equal(p.pr.action, 'reuse');
  assert.equal(p.pr.bodyKept, true);
  assert.equal(p.pr.retitle, true);
  assert.match(renderPlan(p), /RETITLE #307: "Old title"/);
});

check('open PR whose title already matches: no retitle', () => {
  const title = prTitle('bc-1', 'bc-1: Make the thing work');
  const p = buildPlan(facts({ request: { number: 1, state: 'OPEN', title, baseRefName: 'main' } }));
  assert.equal(p.pr.retitle, false);
});

check('stacked: PR base differs from delivery base is flagged', () => {
  const p = buildPlan(facts({ base: 'feat-a', request: { number: 1157, state: 'OPEN', title: 't', baseRefName: 'main' } }));
  assert.equal(p.pr.baseMismatch, true);
  assert.match(renderPlan(p), /WARNING/);
});

check('closed PR is ignored and a new one is created', () => {
  const p = buildPlan(facts({ request: { number: 9, state: 'MERGED', title: 't' } }));
  assert.equal(p.pr.action, 'create');
});

check('refusals: dirty, detached, on base, nothing ahead, no repo', () => {
  assert.equal(buildPlan(facts({ dirty: [' M a'] })).wouldRun, false);
  assert.equal(buildPlan(facts({ branch: null })).refusals[0].exit, 1);
  assert.equal(buildPlan(facts({ branch: 'main' })).wouldRun, false);
  assert.equal(buildPlan(facts({ ahead: 0 })).wouldRun, false);
  assert.equal(buildPlan(facts({ slug: null })).refusals.some((r) => r.exit === 4), true);
});

check('pushAction: never a force — diverged is rejected', () => {
  assert.equal(pushAction({ remoteSha: 'a', headSha: 'a', headContainsRemote: true }).action, 'no-op');
  assert.equal(pushAction({ remoteSha: 'a', headSha: 'b', headContainsRemote: false }).action, 'rejected');
});


// Real git for the ancestry facts planFor gathers.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deliverplan-'));
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
try {
  g(tmp, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  g(tmp, 'clone', '-q', 'origin.git', 'w');
  const w = path.join(tmp, 'w');
  g(w, 'config', 'user.email', 't@t');
  g(w, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(w, 'a'), '1');
  g(w, 'add', '.');
  g(w, 'commit', '-qm', 'one');
  g(w, 'push', '-q', 'origin', 'main');
  g(w, 'checkout', '-qb', 'feat');
  fs.writeFileSync(path.join(w, 'b'), '1');
  g(w, 'add', '.');
  g(w, 'commit', '-qm', 'two');
  g(w, 'push', '-q', 'origin', 'feat');
  const remote = g(w, 'rev-parse', 'origin/feat');
  fs.writeFileSync(path.join(w, 'c'), '1');
  g(w, 'add', '.');
  g(w, 'commit', '-qm', 'three');
  const head = g(w, 'rev-parse', 'HEAD');
  const contains = (() => {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', remote, 'HEAD'], { cwd: w, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  check('real repo: pushed branch plus a new commit is a fast-forward', () => {
    assert.equal(pushAction({ remoteSha: remote, headSha: head, headContainsRemote: contains }).action, 'fast-forward');
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const BIN = path.join(ROOT, 'bin', 'b7e-deliverplan');
check('bin: --help exits 0, missing -w/-b exits 2', () => {
  const h = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /--branch/);
  const m = spawnSync(process.execPath, [BIN], { encoding: 'utf8' });
  assert.equal(m.status, 2);
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
