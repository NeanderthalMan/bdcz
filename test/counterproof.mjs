#!/usr/bin/env node
//
// b7e-counterproof — prove a new check is red without the fix, and put the tree back
// (bc-68ou.14).
//
//   npm test
//   node test/counterproof.mjs
//
// lib/counterproof.js does the mutate/run/restore and the by-name comparison; this
// drives it directly against fabricated git repos (real git history is needed here,
// unlike test/triage.mjs's plain filesystem trees, because `--at <ref>` and
// `git show <ref>:<path>` are the whole mechanism under test) plus a handful of calls
// through the real bin/b7e-counterproof.js binary for argv parsing, --json and the exit
// codes, and one real SIGTERM-mid-run drive — the exact failure mode the bead is named
// for (bc-gdub lost uncommitted work to a hand-rolled restore that a crash could skip).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-counterproof.js');

const cp = await import(path.join(ROOT, 'lib', 'counterproof.js'));
const gate = await import(path.join(ROOT, 'lib', 'gate.js'));

let failures = 0;
let ran = 0;
const ok = (name) => {
  ran += 1;
  console.log(`  \x1b[32m✓\x1b[0m ${name}`);
};
const bad = (name, detail) => {
  ran += 1;
  failures += 1;
  console.log(`  \x1b[31m✗\x1b[0m ${name}`);
  if (detail) console.log(`      ${detail}`);
};
const check = (name, fn) => {
  try {
    fn();
    ok(name);
  } catch (err) {
    bad(name, err.message);
  }
};
const checkAsync = async (name, fn) => {
  try {
    await fn();
    ok(name);
  } catch (err) {
    bad(name, err.message);
  }
};

/* ================================================================== 1. extractChecks */

console.log("\nextractChecks reads this repo's own ok/FAIL convention, plus the failure text\n");

check('ok and FAIL, plain spacing, in order', () => {
  const rows = cp.extractChecks('  ok   one\n  FAIL two\n');
  assert.deepEqual(
    rows.map((r) => [r.kind, r.name]),
    [
      ['ok', 'one'],
      ['fail', 'two'],
    ],
  );
});

check('the systemcard.mjs shape — no lead, two spaces after FAIL', () => {
  const rows = cp.extractChecks('FAIL  another check\n');
  assert.deepEqual(rows, [{ kind: 'fail', name: 'another check', detail: '' }]);
});

check('the dash shape, on one line, for both ok and FAIL', () => {
  const rows = cp.extractChecks('ok - passed fine\nFAIL - broke: it threw\n');
  assert.deepEqual(
    rows.map((r) => r.name),
    ['passed fine', 'broke: it threw'],
  );
});

check('a FAIL is followed by its indented detail, joined and trimmed', () => {
  const out = '  FAIL a check\n       Expected 1\n       to equal 2\n  ok   next\n';
  const rows = cp.extractChecks(out);
  assert.equal(rows[0].kind, 'fail');
  assert.equal(rows[0].detail, 'Expected 1\nto equal 2');
  assert.equal(rows[1].kind, 'ok');
});

check('detail stops at a blank line even with no next check', () => {
  const rows = cp.extractChecks('  FAIL x\n       the reason\n\nsome unrelated trailing prose\n');
  assert.equal(rows[0].detail, 'the reason');
});

check('a suite with no named line at all returns []', () => {
  assert.deepEqual(cp.extractChecks('something crashed\nEXIT 1\n'), []);
});

check('empty/undefined output returns []', () => {
  assert.deepEqual(cp.extractChecks(''), []);
  assert.deepEqual(cp.extractChecks(undefined), []);
});

check('a word merely containing ok or FAIL is not a check line', () => {
  assert.deepEqual(cp.extractChecks('broken tokens do not count\nlooks okay to me\n'), []);
});

/* ================================================================ fixtures for the rest */

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-counterproof-test-'));

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  });

/** A plain repo (no remote) with `files` as its first commit. Returns `{ dir, sha }`. */
function makeRepo(name, files) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return { dir, sha: git(dir, 'rev-parse', 'HEAD').trim() };
}

/**
 * `lib/thing.js` exporting `BUGGY` — `true` at the "at" commit, `false` once "fixed" —
 * and a `test/thing.mjs` with four named checks: one that only fails while `BUGGY` is
 * true (the one a revert should flip), one that fails unconditionally (already red
 * either way — proves nothing about the revert), and one that passes unconditionally
 * (still proves nothing, the other direction). Four checks total is enough to exercise
 * `X of Y flipped` without a real suite's runtime.
 */
function libBody(buggy) {
  return `export const BUGGY = ${buggy};\n`;
}
const testBody = () =>
  [
    "import assert from 'node:assert/strict';",
    "import { BUGGY } from '../lib/thing.js';",
    'let failures = 0, ran = 0;',
    'function check(name, fn) {',
    '  ran += 1;',
    '  try { fn(); console.log(`  ok   ${name}`); }',
    '  catch (err) { failures += 1; console.log(`  FAIL ${name}`); console.log(`       ${err.message}`); }',
    '}',
    "check('depends on the fix', () => assert.equal(BUGGY, false));",
    "check('already broken either way', () => assert.equal(1, 2));",
    "check('passes either way', () => assert.equal(1, 1));",
    'console.log(failures ? `${failures} of ${ran} failed` : `${ran} passed`);',
    'process.exit(failures ? 1 : 0);',
  ].join('\n');

/** A repo whose "at" commit is buggy and whose working tree is already fixed — committed. */
function makeFixedRepo(name) {
  const { dir, sha } = makeRepo(name, { 'lib/thing.js': libBody(true), 'test/thing.mjs': testBody() });
  fs.writeFileSync(path.join(dir, 'lib/thing.js'), libBody(false));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fix it');
  return { dir, atSha: sha };
}

/**
 * Same shape, but the fix lands on a `feature` branch checked out *off* the buggy
 * commit — `main` itself never moves past it. `resolveDefaultAt`'s merge-base with
 * `main` only lands on the buggy commit when `main` and `HEAD` have actually diverged;
 * two commits straight on `main` (what `makeFixedRepo` builds) makes `main` the tip
 * itself, which is exactly the case this fixture exists to avoid confusing it with.
 */
function makeBranchedRepo(name) {
  const { dir, sha: atSha } = makeRepo(name, { 'lib/thing.js': libBody(true), 'test/thing.mjs': testBody() });
  git(dir, 'checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(dir, 'lib/thing.js'), libBody(false));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fix it');
  return { dir, atSha };
}

/* =============================================================== 2. resolveWork */

console.log('\nresolveWork resolves a bare stem, with or without an extension\n');

check('an exact suite path resolves as-is', () => {
  const all = ['test/thing.mjs', 'scripts/shade-check.mjs'];
  assert.equal(cp.resolveWork('test/thing.mjs', all).suite, 'test/thing.mjs');
});

check('a bare basename with no extension resolves against the .mjs file', () => {
  const all = ['test/thing.mjs'];
  assert.equal(cp.resolveWork('thing', all).suite, 'test/thing.mjs');
});

check('a browser check basename resolves too — scripts/*-check.mjs is in scope', () => {
  const all = ['scripts/shade-check.mjs'];
  assert.equal(cp.resolveWork('shade-check', all).suite, 'scripts/shade-check.mjs');
});

check('nothing matching anywhere is unresolved, with a reason', () => {
  const { suite, reason } = cp.resolveWork('nope', ['test/thing.mjs']);
  assert.equal(suite, null);
  assert.match(reason, /no suite named/);
});

/* =============================================================== 3. resolveDefaultAt */

console.log('\nresolveDefaultAt falls back through origin/main, then main\n');

check('a plain single-commit repo resolves --at to its own HEAD via the main fallback', () => {
  const { dir, sha } = makeRepo('defaultat', { 'a.txt': 'x\n' });
  assert.equal(cp.resolveDefaultAt(dir), sha);
});

check('a directory with no git history at all resolves to null', () => {
  const dir = path.join(tmp, 'nogit');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(cp.resolveDefaultAt(dir), null);
});

/* =============================================================== 4. counterprove() */

console.log('\ncounterprove reverts, runs each suite twice, and says what flipped\n');

await checkAsync('the one check tied to the bug flips; the other two are reported, not counted', async () => {
  const { dir, atSha } = makeFixedRepo('flip');
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/thing.js'], suites: ['thing'] });
  assert.equal(result.ok, true);
  assert.equal(result.suites.length, 1);
  const s = result.suites[0];
  assert.equal(s.total, 3);
  assert.deepEqual(
    s.flipped.map((c) => c.name),
    ['depends on the fix'],
  );
  assert.deepEqual(
    s.alreadyRed.map((c) => c.name),
    ['already broken either way'],
  );
  assert.match(s.flipped[0].detail, /Expected values to be strictly equal/);
  assert.equal(result.totalFlipped, 1);
  assert.equal(result.totalChecked, 3);
  assert.equal(result.proven, true);
  assert.equal(cp.exitCodeFor(result), 0);
});

await checkAsync('the tree is put back exactly, uncommitted fix included', async () => {
  const { dir, atSha } = makeFixedRepo('restore');
  const before = fs.readFileSync(path.join(dir, 'lib/thing.js'), 'utf8');
  const statusBefore = git(dir, 'status', '--porcelain');
  await cp.counterprove(dir, { at: atSha, paths: ['lib/thing.js'], suites: ['thing'] });
  assert.equal(fs.readFileSync(path.join(dir, 'lib/thing.js'), 'utf8'), before);
  assert.equal(git(dir, 'status', '--porcelain'), statusBefore);
});

await checkAsync('a path that did not exist at --at is removed, then restored', async () => {
  const { dir, atSha } = makeFixedRepo('newfile');
  fs.writeFileSync(path.join(dir, 'lib/extra.js'), 'export const NEW = true;\n');
  const before = fs.readFileSync(path.join(dir, 'lib/extra.js'), 'utf8');
  await cp.counterprove(dir, { at: atSha, paths: ['lib/extra.js', 'lib/thing.js'], suites: ['thing'] });
  assert.equal(fs.readFileSync(path.join(dir, 'lib/extra.js'), 'utf8'), before, 'restored even though `at` never had it');
});

await checkAsync('a check that passes both ways is not proven, and the exit code says so', async () => {
  const { dir, atSha } = makeFixedRepo('noflip');
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/thing.js'], suites: ['thing'] });
  // Revert only a file the suite never reads, so nothing about the suite's own outcome changes.
  fs.writeFileSync(path.join(dir, 'unrelated.txt'), 'x\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'unrelated');
  const r2 = await cp.counterprove(dir, { at: atSha, paths: ['unrelated.txt'], suites: ['thing'] });
  assert.equal(r2.suites[0].flipped.length, 0);
  assert.match(cp.reportLines(r2).join('\n'), /passes both ways, proves nothing/);
  assert.equal(cp.exitCodeFor(r2), 1);
  void result;
});

await checkAsync('an unresolved suite name refuses outright, and nothing is mutated', async () => {
  const { dir, atSha } = makeFixedRepo('badname');
  const before = fs.readFileSync(path.join(dir, 'lib/thing.js'), 'utf8');
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/thing.js'], suites: ['thing', 'nope'] });
  assert.equal(result.ok, false);
  assert.match(result.refusal, /nope/);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/thing.js'), 'utf8'), before);
  assert.equal(cp.exitCodeFor(result), 2);
});

await checkAsync('--keep-going skips an unresolved suite and still runs the rest', async () => {
  const { dir, atSha } = makeFixedRepo('keepgoing');
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/thing.js'], suites: ['nope', 'thing'], keepGoing: true });
  assert.equal(result.ok, true);
  assert.equal(result.suites.length, 1);
  assert.equal(result.unresolved.length, 1);
  assert.equal(result.unresolved[0].input, 'nope');
  assert.equal(result.suites[0].flipped.length, 1, 'the resolvable suite still ran and still proved its check');
  assert.equal(cp.exitCodeFor(result), 1, 'an unresolved name still costs the exit code, even under --keep-going');
});

await checkAsync('a bad --at refuses cleanly', async () => {
  const { dir } = makeFixedRepo('badat');
  const result = await cp.counterprove(dir, { at: 'not-a-real-ref', paths: ['lib/thing.js'], suites: ['thing'] });
  assert.equal(result.ok, false);
  assert.match(result.refusal, /does not resolve/);
});

await checkAsync('no paths given is a refusal', async () => {
  const result = await cp.counterprove('/nonexistent', { at: 'HEAD', paths: [], suites: ['thing'] });
  assert.equal(result.ok, false);
  assert.match(result.refusal, /no paths/);
});
await checkAsync('no suites given is a refusal', async () => {
  const result = await cp.counterprove('/nonexistent', { at: 'HEAD', paths: ['a'], suites: [] });
  assert.equal(result.ok, false);
  assert.match(result.refusal, /no suites/);
});

await checkAsync('the tree-wide gate lock is respected — a held lock refuses rather than doubling the load', async () => {
  const { dir, atSha } = makeFixedRepo('lockheld');
  const lock = gate.acquireLock(dir);
  assert.equal(lock.ok, true, 'the fixture itself must be able to take the lock first');
  try {
    const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/thing.js'], suites: ['thing'] });
    assert.equal(result.ok, false);
    assert.match(result.refusal, /already running/);
  } finally {
    lock.release();
  }
});

/* ========================================================= 5. SIGTERM mid-run */

console.log('\na SIGTERM mid-run leaves the tree exactly as it was, uncommitted edit included\n');

/** `lib/slow.js` exporting a `MARK`, and a suite that sleeps long enough to be killed mid-run. */
function makeSlowRepo(name) {
  const { dir, sha } = makeRepo(name, { 'lib/slow.js': "export const MARK = 'old';\n" });
  const slowSuite = ["setTimeout(() => { console.log('  ok   slept'); process.exit(0); }, 4000);"].join('\n');
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'test/slow.mjs'), slowSuite);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'slow suite');
  fs.writeFileSync(path.join(dir, 'lib/slow.js'), "export const MARK = 'UNCOMMITTED-FIX';\n");
  return { dir, atSha: sha };
}

await checkAsync('SIGTERM while the reverted run is up restores the file and leaves git status unchanged', async () => {
  const { dir, atSha } = makeSlowRepo('sigterm');
  const foo = path.join(dir, 'lib/slow.js');
  const statusBefore = git(dir, 'status', '--porcelain');
  const contentBefore = fs.readFileSync(foo, 'utf8');

  const child = spawn(process.execPath, [BIN, '--dir', dir, '--at', atSha, 'lib/slow.js', '--', 'slow'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exitPromise = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));

  // Poll until the mutation has actually landed — the baseline pass runs first (also a
  // ~4s sleep), so this only flips once that has finished and the revert has happened.
  const deadline = Date.now() + 15000;
  let mutated = false;
  while (Date.now() < deadline) {
    if (fs.readFileSync(foo, 'utf8').includes("MARK = 'old'")) {
      mutated = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(mutated, 'the revert never landed within 15s — cannot test the kill window');

  await new Promise((r) => setTimeout(r, 300));
  child.kill('SIGTERM');
  const { signal } = await exitPromise;
  assert.equal(signal, 'SIGTERM', 'died of the signal it was sent, not a process.exit()');

  assert.equal(fs.readFileSync(foo, 'utf8'), contentBefore, 'the uncommitted fix is back, byte for byte');
  assert.equal(git(dir, 'status', '--porcelain'), statusBefore, 'git status is exactly what it was before the call');
});

/* ================================================= 5b. one fix among two in a file */

console.log('\n<path>:<a>-<b> reverts one fix among two in the same file, and only that one\n');

check('parseTarget reads a range, a single line, and a bare path', () => {
  assert.deepEqual(cp.parseTarget('lib/a.js:10-12'), { path: 'lib/a.js', range: [10, 12] });
  assert.deepEqual(cp.parseTarget('lib/a.js:7'), { path: 'lib/a.js', range: [7, 7] });
  assert.deepEqual(cp.parseTarget('lib/a.js:12-10'), { path: 'lib/a.js', range: [10, 12] });
  assert.deepEqual(cp.parseTarget('lib/a.js'), { path: 'lib/a.js', range: null });
});

/**
 * `lib/pair.js` with two independent fixes: fix A on lines 2-3 (two lines, one block),
 * fix B on line 9, filler between so `-U0` keeps them apart. The fixes are left
 * uncommitted on top of the buggy commit, so the restore is also tested against
 * working-tree bytes git does not hold. `test/pair.mjs` has one check per fix.
 */
function pairBody(a, b) {
  return [
    '// pair',
    `export const FIX_A = ${a};`,
    `export const FIX_A_TOO = ${a};`,
    '// filler 4',
    '// filler 5',
    '// filler 6',
    '// filler 7',
    '// filler 8',
    `export const FIX_B = ${b};`,
    '',
  ].join('\n');
}
const pairSuite = (sleepMs = 0) =>
  [
    "import assert from 'node:assert/strict';",
    "import { FIX_A, FIX_A_TOO, FIX_B } from '../lib/pair.js';",
    'let failures = 0;',
    'function check(name, fn) {',
    '  try { fn(); console.log(`  ok   ${name}`); }',
    '  catch (err) { failures += 1; console.log(`  FAIL ${name}`); console.log(`       ${err.message}`); }',
    '}',
    "check('catches fix A', () => assert.equal(FIX_A && FIX_A_TOO, true));",
    "check('catches fix B', () => assert.equal(FIX_B, true));",
    `setTimeout(() => process.exit(failures ? 1 : 0), ${sleepMs});`,
  ].join('\n');
function makePairRepo(name, sleepMs = 0) {
  const { dir, sha } = makeRepo(name, { 'lib/pair.js': pairBody(false, false), 'test/pair.mjs': pairSuite(sleepMs) });
  fs.writeFileSync(path.join(dir, 'lib/pair.js'), pairBody(true, true));
  return { dir, atSha: sha };
}

await checkAsync('reverting only fix A flips check A and leaves check B green, and the file comes back byte for byte', async () => {
  const { dir, atSha } = makePairRepo('pair-a');
  const file = path.join(dir, 'lib/pair.js');
  const before = fs.readFileSync(file);
  const statusBefore = git(dir, 'status', '--porcelain');
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/pair.js:3'], suites: ['pair'] });
  assert.equal(result.ok, true, result.refusal);
  assert.deepEqual(
    result.suites[0].flipped.map((c) => c.name),
    ['catches fix A'],
  );
  assert.equal(result.suites[0].total, 2, 'check B ran and stayed green');
  assert.deepEqual(result.reverted, [{ path: 'lib/pair.js', blocks: [[2, 3]], of: 2 }], 'a range inside a block reverts the whole block');
  assert.match(cp.reportLines(result).join('\n'), /lib\/pair\.js: only lines 2-3 \(1 of 2 changed blocks\)/);
  assert.ok(fs.readFileSync(file).equals(before));
  assert.equal(git(dir, 'status', '--porcelain'), statusBefore);
});

await checkAsync('the other way round: reverting only fix B flips only check B', async () => {
  const { dir, atSha } = makePairRepo('pair-b');
  const result = await cp.counterprove(dir, { at: atSha, paths: [{ path: 'lib/pair.js', range: [9, 9] }], suites: ['pair'] });
  assert.deepEqual(
    result.suites[0].flipped.map((c) => c.name),
    ['catches fix B'],
  );
});

await checkAsync('a whole-path revert of the same file flips both — the thing a range exists to tell apart', async () => {
  const { dir, atSha } = makePairRepo('pair-whole');
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/pair.js'], suites: ['pair'] });
  assert.deepEqual(result.suites[0].flipped.map((c) => c.name).sort(), ['catches fix A', 'catches fix B']);
});

/*
 * bc-s39xy c1: the pair above swaps one line for one, so no block moves the line count.
 * Here an unselected block above changes it, and the selected block is a pure deletion or
 * adds a line whose text occurs elsewhere — the two shapes `git apply -R --unidiff-zero`
 * misplaced with exit 0. The suite copies the file it sees to `seen`, outside the repo,
 * so the bytes the revert actually wrote can be compared, not only which checks flipped.
 */
const seenSuite = (rel) =>
  [
    "import fs from 'node:fs';",
    `fs.copyFileSync(new URL('../${rel}', import.meta.url), new URL('../../' + process.env.SEEN_NAME, import.meta.url));`,
    "console.log('  ok   saw the file');",
  ].join('\n');
async function revertSeen(name, at, now, range) {
  const { dir, sha } = makeRepo(name, { 'lib/shift.js': at, 'test/shift.mjs': seenSuite('lib/shift.js') });
  fs.writeFileSync(path.join(dir, 'lib/shift.js'), now);
  process.env.SEEN_NAME = `${name}.seen`;
  try {
    const result = await cp.counterprove(dir, { at: sha, paths: [{ path: 'lib/shift.js', range }], suites: ['shift'] });
    assert.equal(result.ok, true, result.refusal);
    assert.ok(fs.readFileSync(path.join(dir, 'lib/shift.js'), 'utf8') === now, 'the file came back as it was');
    return { result, seen: fs.readFileSync(path.join(tmp, `${name}.seen`), 'utf8') };
  } finally {
    delete process.env.SEEN_NAME;
  }
}
const numbered = (n, from = 1) => Array.from({ length: n }, (_, i) => `line ${from + i}\n`);

await checkAsync('fix A adds 3 lines, fix B deletes 2 further down: reverting only B puts its lines back where they were', async () => {
  const at = numbered(12).join('');
  const nowLines = numbered(12);
  nowLines.splice(9, 2); // fix B: drop "line 10" and "line 11"
  nowLines.splice(2, 0, 'added a\n', 'added b\n', 'added c\n'); // fix A: three lines after "line 2"
  const now = nowLines.join('');
  const { result, seen } = await revertSeen('shift-delete', at, now, [12, 13]);
  assert.deepEqual(result.reverted, [{ path: 'lib/shift.js', blocks: [[12, 13]], of: 2 }]);
  const want = numbered(12);
  want.splice(2, 0, 'added a\n', 'added b\n', 'added c\n');
  assert.equal(seen, want.join(''), 'fix A stays in, and only fix B is undone');
});

await checkAsync('6 lines added at the top, a lone } added at line 13: reverting only line 13 removes that }, not an earlier one', async () => {
  const at = ['function f() {\n', '  return 1;\n', '}\n', 'x\n', 'y\n', 'z\n'].join('');
  const nowLines = ['function f() {\n', '  return 1;\n', '}\n', 'x\n', 'y\n', 'z\n', '}\n'];
  nowLines.unshift('// 1\n', '// 2\n', '// 3\n', '// 4\n', '// 5\n', '// 6\n');
  const now = nowLines.join('');
  assert.equal(now.split('\n')[12], '}', 'the added } is on line 13');
  const { result, seen } = await revertSeen('shift-repeat', at, now, [13, 13]);
  assert.deepEqual(result.reverted, [{ path: 'lib/shift.js', blocks: [[13, 13]], of: 2 }]);
  assert.equal(seen, nowLines.slice(0, 12).join(''), 'the } at line 9 stays and the one at 13 goes');
});

await checkAsync('a ranged revert leaves the file mode alone, and diff.interHunkContext does not fuse the two fixes', async () => {
  const { dir, atSha } = makePairRepo('pair-mode');
  const file = path.join(dir, 'lib/pair.js');
  git(dir, 'config', 'diff.interHunkContext', '20');
  fs.chmodSync(file, 0o755);
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/pair.js:9'], suites: ['pair'] });
  assert.equal(result.ok, true, result.refusal);
  assert.deepEqual(result.reverted, [{ path: 'lib/pair.js', blocks: [[9, 9]], of: 2 }]);
  assert.deepEqual(result.suites[0].flipped.map((c) => c.name), ['catches fix B']);
  assert.equal(fs.statSync(file).mode & 0o777, 0o755);
});

check('revertHunks refuses a block whose lines are not what the diff says, rather than guess', () => {
  const hunk = { span: [2, 2], start: 2, count: 1, old: ['b\n'], now: ['B\n'] };
  assert.deepEqual(cp.revertHunks('a\nB\nc\n', [hunk]), { text: 'a\nb\nc\n' });
  assert.match(cp.revertHunks('a\nX\nc\n', [hunk]).refusal, /lines 2 no longer hold/);
});

check('revertHunks keeps a missing final newline on whichever side had it', () => {
  // at: "a\nb" (no newline), now: "a\nB\n"
  const hunk = { span: [2, 2], start: 2, count: 1, old: ['b'], now: ['B\n'] };
  assert.equal(cp.revertHunks('a\nB\n', [hunk]).text, 'a\nb');
});

await checkAsync('a range that touches no change refuses, names the changed lines, and mutates nothing', async () => {
  const { dir, atSha } = makePairRepo('pair-miss');
  const before = fs.readFileSync(path.join(dir, 'lib/pair.js'));
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/pair.js:5-6'], suites: ['pair'] });
  assert.equal(result.ok, false);
  assert.match(result.refusal, /touch no change.*changed lines are 2-3, 9/);
  assert.ok(fs.readFileSync(path.join(dir, 'lib/pair.js')).equals(before));
});

await checkAsync('one path named both whole and as a range refuses', async () => {
  const { dir, atSha } = makePairRepo('pair-both');
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/pair.js', 'lib/pair.js:2'], suites: ['pair'] });
  assert.equal(result.ok, false);
  assert.match(result.refusal, /both whole and as a line range/);
});

await checkAsync('a range of a file that did not exist at --at refuses — the range would be the whole file', async () => {
  const { dir, atSha } = makePairRepo('pair-new');
  fs.writeFileSync(path.join(dir, 'lib/fresh.js'), 'export const X = 1;\n');
  git(dir, 'add', 'lib/fresh.js');
  const result = await cp.counterprove(dir, { at: atSha, paths: ['lib/fresh.js:1'], suites: ['pair'] });
  assert.equal(result.ok, false);
  assert.match(result.refusal, /new or deleted/);
});

await checkAsync('SIGTERM while a ranged revert is up puts the file back byte for byte', async () => {
  const { dir, atSha } = makePairRepo('pair-sigterm', 4000);
  const file = path.join(dir, 'lib/pair.js');
  const before = fs.readFileSync(file);
  const statusBefore = git(dir, 'status', '--porcelain');
  const child = spawn(process.execPath, [BIN, '--dir', dir, '--at', atSha, 'lib/pair.js:2-3', '--', 'pair'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exitPromise = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const deadline = Date.now() + 15000;
  let mutated = false;
  while (Date.now() < deadline) {
    if (fs.readFileSync(file, 'utf8').includes('FIX_A = false')) {
      mutated = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(mutated, 'the ranged revert never landed within 15s');
  assert.match(fs.readFileSync(file, 'utf8'), /FIX_B = true/, 'only fix A was reverted');
  await new Promise((r) => setTimeout(r, 300));
  child.kill('SIGTERM');
  const { signal } = await exitPromise;
  assert.equal(signal, 'SIGTERM');
  assert.ok(fs.readFileSync(file).equals(before));
  assert.equal(git(dir, 'status', '--porcelain'), statusBefore);
});

check('the CLI takes <path>:<a>-<b>, relative to --dir, and says which lines it reverted', () => {
  const { dir, atSha } = makePairRepo('pair-cli');
  const r = spawnSync(process.execPath, [BIN, '--dir', dir, '--at', atSha, 'lib/pair.js:9-9', '--', 'pair'], { encoding: 'utf8', cwd: ROOT });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /only lines 9 \(1 of 2 changed blocks\)/);
  assert.match(r.stdout, /1 of 2 flipped/);
  assert.match(r.stdout, /FAIL catches fix B/);
});

/* ==================================================================== 6. the CLI */

console.log('\nbin/b7e-counterproof.js — argv, exit codes, --json\n');

check('--help exits 0 and prints usage', () => {
  const r = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /b7e-counterproof/);
});

check('no -- separator at all exits 2', () => {
  const r = spawnSync(process.execPath, [BIN, 'lib/thing.js', 'thing'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /then --, then/);
});

check('-- with nothing before it exits 2 — no paths', () => {
  const r = spawnSync(process.execPath, [BIN, '--', 'thing'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no paths/);
});

check('-- with nothing after it exits 2 — no suites', () => {
  const r = spawnSync(process.execPath, [BIN, 'lib/thing.js', '--'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no suites/);
});

check('a proven revert exits 0 via --dir and --at, bare suite name and all', () => {
  const { dir, atSha } = makeFixedRepo('cli-proven');
  const r = spawnSync(process.execPath, [BIN, '--dir', dir, '--at', atSha, 'lib/thing.js', '--', 'thing'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /1 of 3 flipped/);
  assert.match(r.stdout, /depends on the fix/);
});

check('--at defaults to the merge-base with main when not given', () => {
  const { dir, atSha } = makeBranchedRepo('cli-default-at');
  const r = spawnSync(process.execPath, [BIN, '--dir', dir, 'lib/thing.js', '--', 'thing'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`reverted against ${atSha}`));
  assert.match(r.stdout, /1 of 3 flipped/);
});

check('a path given relative to --dir resolves against that tree, not the real cwd', () => {
  const { dir, atSha } = makeFixedRepo('cli-cwd-base');
  // Run from this repo's own root (ROOT), nowhere near `dir` — the whole point of the
  // b7e-affected CWD_BASE convention this reuses.
  const r = spawnSync(process.execPath, [BIN, '--dir', dir, '--at', atSha, 'lib/thing.js', '--', 'thing'], {
    encoding: 'utf8',
    cwd: ROOT,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

check('--json prints one parseable object', () => {
  const { dir, atSha } = makeFixedRepo('cli-json');
  const r = spawnSync(process.execPath, [BIN, '--dir', dir, '--at', atSha, '--json', 'lib/thing.js', '--', 'thing'], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const obj = JSON.parse(r.stdout.trim());
  assert.equal(obj.ok, true);
  assert.equal(obj.totalFlipped, 1);
  assert.equal(obj.suites[0].suite, 'test/thing.mjs');
});

check('an unresolved suite exits 2 and names the bad one', () => {
  const { dir, atSha } = makeFixedRepo('cli-unresolved');
  const r = spawnSync(process.execPath, [BIN, '--dir', dir, '--at', atSha, 'lib/thing.js', '--', 'nope'], { encoding: 'utf8' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /nope/);
});

/* -------------------------------------------------------------- 7. this repo's own files */

console.log("\nagainst this repo's own real files\n");

check('bin/b7e-counterproof.js is registered in package.json and is on PATH-shaped', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.bin['b7e-counterproof'], 'bin/b7e-counterproof.js');
  assert.ok(fs.existsSync(BIN));
});

/* ---------------------------------------------------------------------- verdict */

removeTreeSync(tmp);
console.log(failures ? `\n${failures} of ${ran} failed` : `\n${ran} checks passed`);
process.exit(failures ? 1 : 0);
