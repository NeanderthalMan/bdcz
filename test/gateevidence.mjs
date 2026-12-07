#!/usr/bin/env node
//
// lib/gateevidence.js — does a delivery have a green gate run for the exact commit it is
// about to push, and what `--tests` sentence does that run support (bc-ip8t0.5).
//
//   npm test
//   node test/gateevidence.mjs
//
// Real git repos with real `lib/gaterun.js` records in them: the question is whether a
// recorded tree is HEAD's tree, and only real git can answer that honestly.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const gaterun = await import(path.join(ROOT, 'lib', 'gaterun.js'));
const ge = await import(path.join(ROOT, 'lib', 'gateevidence.js'));

let failures = 0;
const checkAsync = async (name, fn) => {
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${err.message}`);
  }
};

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-gateevidence-test-'));
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

const write = (dir, rel, body) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};

/** A repo on `main`, then a `work` branch — `gate` decides whether it carries a gate. */
function makeRepo(name, { gate = 'node' } = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, '.gitignore', '.claude/gate-runs/\n');
  write(dir, 'lib/a.js', 'export const a = 1;\n');
  write(dir, 'README.md', '# r\n');
  if (gate === 'node') {
    write(dir, 'bin/b7e-gate', '#!/bin/sh\n');
    write(dir, 'scripts/test.mjs', '\n');
  }
  if (gate === 'python') write(dir, '.beadcause/gate.json', '{"python":"run_tests.py"}\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'work');
  return dir;
}

const commit = (dir, rel, body, msg = 'change') => {
  write(dir, rel, body);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', msg);
};

async function record(dir, { status = 'ok', suites = ['test/a.mjs'] } = {}) {
  const { file } = await gaterun.startRun(dir, {
    suites,
    selection: { kind: 'affected', reason: `affected: ${suites.length} suites for 1 changed file` },
  });
  for (const suite of suites) gaterun.appendResult(file, { suite, status, elapsed: 0.1 });
  gaterun.endRun(file, { status, elapsed: 1 });
  return path.basename(file, '.jsonl');
}

const evidence = (dir, opts = {}) => ge.gateEvidence(dir, { upstream: 'main', ...opts });

try {
  await checkAsync('a repo with no gate is not asked for evidence', async () => {
    const dir = makeRepo('nogate', { gate: null });
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    const e = await evidence(dir);
    assert.equal(e.required, false);
    assert.equal(e.why, 'no-gate');
  });

  await checkAsync('a docs-only diff is not blocked', async () => {
    const dir = makeRepo('docs');
    commit(dir, 'README.md', '# r\n\nmore\n');
    commit(dir, 'docs/guide.md', 'hi\n');
    const e = await evidence(dir);
    assert.equal(e.required, false);
    assert.equal(e.why, 'docs-only');
  });

  await checkAsync('--review skips the check', async () => {
    const dir = makeRepo('review');
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    const e = await evidence(dir, { review: true });
    assert.equal(e.required, false);
  });

  await checkAsync('code with no run is refused, and the refusal names the one command', async () => {
    const dir = makeRepo('none');
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    const e = await evidence(dir);
    assert.equal(e.required, true);
    assert.equal(e.ok, false);
    assert.match(e.message, new RegExp(`b7e-shipgate --dir ${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(e.message, /--review/);
  });

  await checkAsync('a green run at HEAD is accepted and the tests line is built from it', async () => {
    const dir = makeRepo('green');
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    const id = await record(dir, { suites: ['test/a.mjs', 'test/b.mjs'] });
    const e = await evidence(dir, { typed: 'also eyeballed it' });
    assert.equal(e.ok, true, e.message);
    assert.equal(e.run.runId, id);
    const head = git(dir, 'rev-parse', 'HEAD').slice(0, 8);
    assert.match(e.tests, new RegExp(`^b7e-gate run ${id} at ${head}: affected: 2 suites for 1 changed file — all 2 passed`));
    assert.match(e.tests, /Worker's note: also eyeballed it$/);
  });

  await checkAsync('a run over a dirty tree that was then committed byte for byte counts', async () => {
    const dir = makeRepo('dirtythencommit');
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    write(dir, 'lib/a.js', 'export const a = 3;\n');
    write(dir, 'lib/new.js', 'export const n = 1;\n'); // untracked during the run, added after
    await record(dir);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'the gated edit');
    const e = await evidence(dir);
    assert.equal(e.ok, true, e.message);
    assert.match(e.tests, /gated before it was committed/);
  });

  await checkAsync('a run at HEAD over uncommitted edits is not evidence for HEAD', async () => {
    const dir = makeRepo('dirtyathead');
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    write(dir, 'lib/a.js', 'export const a = 99;\n');
    await record(dir);
    git(dir, 'checkout', '--', 'lib/a.js');
    const e = await evidence(dir);
    assert.equal(e.ok, false);
  });

  await checkAsync('a run made before the last commit is stale', async () => {
    const dir = makeRepo('stale');
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    await record(dir);
    commit(dir, 'lib/a.js', 'export const a = 3;\n', 'after the gate');
    const e = await evidence(dir);
    assert.equal(e.ok, false);
  });

  await checkAsync('a red run at HEAD is refused', async () => {
    const dir = makeRepo('red');
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    await record(dir, { status: 'fail' });
    const e = await evidence(dir);
    assert.equal(e.ok, false);
  });

  await checkAsync('a newer red run does not hide an older green one at the same tree', async () => {
    const dir = makeRepo('greenthenred');
    commit(dir, 'lib/a.js', 'export const a = 2;\n');
    const id = await record(dir);
    await record(dir, { status: 'fail' });
    const e = await evidence(dir);
    assert.equal(e.ok, true, e.message);
    assert.equal(e.run.runId, id);
  });

  await checkAsync('a Python-arm repo is asked for b7e-gate, not b7e-shipgate', async () => {
    const dir = makeRepo('py', { gate: 'python' });
    commit(dir, 'app.py', 'x = 1\n');
    const e = await evidence(dir);
    assert.equal(e.ok, false);
    assert.match(e.message, /b7e-gate --dir /);
    assert.doesNotMatch(e.message, /shipgate/);
  });

  await checkAsync('docsOnly needs a non-empty, all-prose list', async () => {
    assert.equal(ge.docsOnly([]), false);
    assert.equal(ge.docsOnly(['README.md', 'docs/x.MD', 'notes.txt']), true);
    assert.equal(ge.docsOnly(['README.md', 'lib/a.js']), false);
  });
} finally {
  removeTreeSync(tmp);
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
