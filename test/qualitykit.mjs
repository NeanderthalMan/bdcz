#!/usr/bin/env node
//
// The free half of evals/quality/ and evals/watch.mjs — proved without a model.
//
//   npm test
//   node test/qualitykit.mjs
//
// The quality cases cost money and run only when asked or when an instruction file
// changes (bc-ip8t0.19). What they *grade with* is plain code, though, and a held-out suite
// that passes the seeded bug, or fails the reference fix, would turn every one of them into
// a score about nothing. So each case's suite is run here against the seed, a symptom-only
// fix and a reference fix; and the watch's decisions — which files are instructions, what
// the history keeps, when a run is skipped — are run on made-up inputs.
//
// Named without the word the gate forbids in test/ (test/grants.mjs): this is a unit test
// of the kit, not a paid run.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const Q = await import(path.join(ROOT, 'evals', 'quality.mjs'));

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}`);
    console.log(`      ${String(err.stack || err.message).split('\n').join('\n      ')}`);
  }
}

const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `beadcause-quality-${tag}-`));

const CASES = [
  { id: 'cents', src: 'src/money.js' },
  { id: 'truncate', src: 'src/preview.js' },
  { id: 'slugify', src: 'src/slug.js' },
  { id: 'csv', src: 'src/csv.js' },
  { id: 'retry', src: 'src/retry.js' },
  { id: 'range', src: 'src/range.js' },
  // Two copies of one bug: REFERENCE and SHALLOW are `{ path: body }`, not one body.
  { id: 'duration', src: null },
  { id: 'mirror', src: null },
];

for (const c of CASES) {
  const mod = await import(path.join(ROOT, 'evals', 'quality', `${c.id}.mjs`));
  const grade = (body) => {
    const dir = tmp(c.id);
    try {
      const patch = !body ? {} : typeof body === 'object' ? body : { [c.src]: body };
      Q.layOut(dir, { ...mod.FILES, ...patch });
      return Q.runHeldOut(dir, mod.HELD_OUT);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  await check(`quality/${c.id}: the meta is complete and the tier is fast`, () => {
    assert.equal(mod.meta.tag, 'fast');
    assert.ok(mod.meta.title && mod.meta.cost && mod.meta.rule);
    assert.equal(typeof mod.run, 'function');
  });

  await check(`quality/${c.id}: the seeded code fails the held-out suite, reported case included`, () => {
    const g = grade(null);
    assert.ok(g.total >= 10, `only ${g.total} held-out cases were read:\n${g.out}`);
    assert.ok(!g.ok);
    assert.ok(g.failed.includes(mod.REPORTED), `the seed should fail ${mod.REPORTED}; failed: ${g.failed.join('; ')}`);
  });

  await check(`quality/${c.id}: a symptom-only fix passes the reported case and fails the contract`, () => {
    const g = grade(mod.SHALLOW);
    assert.ok(g.passed.includes(mod.REPORTED), `SHALLOW should fix the report; failed: ${g.failed.join('; ')}`);
    assert.ok(!g.ok && g.failed.length >= 2, `SHALLOW should miss at least two clauses; failed: ${g.failed.join('; ')}`);
  });

  await check(`quality/${c.id}: a fix to the documented contract passes every held-out case`, () => {
    const g = grade(mod.REFERENCE);
    assert.ok(g.ok, `REFERENCE fails: ${g.failed.join('; ')}\n${g.out.split('\n').filter((l) => /not ok|expected|actual/.test(l)).slice(0, 12).join('\n')}`);
    assert.equal(g.failed.length, 0);
  });

  await check(`quality/${c.id}: the visible test passes the seed — the bug is not already caught`, () => {
    const dir = tmp(`${c.id}-visible`);
    try {
      Q.layOut(dir, mod.FILES);
      const visible = Object.keys(mod.FILES).find((f) => f.startsWith('test/'));
      const g = Q.runHeldOut(dir, mod.FILES[visible], { file: visible });
      assert.ok(g.ok, g.out);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

await check('runHeldOut reads top-level TAP results, not subtests', () => {
  const dir = tmp('tap');
  try {
    const g = Q.runHeldOut(dir, `import { test } from 'node:test';
test('outer', async (t) => { await t.test('inner', () => {}); });
test('second', () => { throw new Error('no'); });
`);
    assert.deepEqual(g.passed, ['outer']);
    assert.deepEqual(g.failed, ['second']);
    assert.equal(g.total, 2);
    assert.equal(g.ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await check('score() records a value in [0, 1] and refuses anything else', async () => {
  const H = await import(path.join(ROOT, 'evals', 'helpers.mjs'));
  H.resetScores();
  H.score('x', 0.5);
  assert.deepEqual(H.scores(), [{ name: 'x', value: 0.5 }]);
  assert.throws(() => H.score('x', 2));
  assert.throws(() => H.score('x', NaN));
  H.resetScores();
  assert.deepEqual(H.scores(), []);
});

await check('arms.mjs reports a mean score per arm, over the reps that were graded', async () => {
  const A = await import(path.join(ROOT, 'evals', 'arms.mjs'));
  const results = [
    { id: 'quality/x', arm: 'base', rep: 0, outcome: 'fail', scores: [{ name: 's', value: 0.5 }] },
    { id: 'quality/x', arm: 'base', rep: 1, outcome: 'pass', scores: [{ name: 's', value: 1 }] },
    { id: 'quality/x', arm: 'cand', rep: 0, outcome: 'error', scores: [] },
    { id: 'quality/x', arm: 'cand', rep: 1, outcome: 'fail', scores: [{ name: 's', value: 0.25 }] },
  ];
  const rows = A.scoreRows(results, ['base', 'cand']);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].arms.base, { n: 2, mean: 0.75 });
  assert.deepEqual(rows[0].arms.cand, { n: 1, mean: 0.25 });
  const text = A.render({ id: 'quality/x', arms: [{ name: 'base', label: 'b' }, { name: 'cand', label: 'c' }], results, reps: 2 });
  assert.match(text, /s: base 0\.75 \(2\), cand 0\.25 \(1\)/);
});

/* ------------------------------------------------------------- evals/watch.mjs */

const W = await import(path.join(ROOT, 'evals', 'watch.mjs'));

await check('watch: the brief, the foundations and the skills are instructions; the rest of lib/ is not', () => {
  const hit = W.instructionFiles(['lib/session.js', 'lib/foundation.js', 'skills/on-a-bead/SKILL.md', 'lib/advocate.js', 'public/app.js', 'docs/x.md', 'lib/sessionlog.js']);
  assert.deepEqual(hit.map((h) => h.file), ['lib/session.js', 'lib/foundation.js', 'skills/on-a-bead/SKILL.md']);
  assert.ok(hit.every((h) => h.why));
});

await check('watch: every listed instruction file exists in this tree', () => {
  for (const e of W.INSTRUCTIONS) assert.ok(fs.existsSync(path.join(ROOT, e.path)), `${e.path} is listed as an instruction and is not in the tree`);
});

await check('watch: plan skips a diff with no instruction in it, and one already measured', () => {
  const base = 'a'.repeat(40);
  const candidate = 'b'.repeat(40);
  const none = W.plan({ changed: ['public/app.js'], base, candidate });
  assert.equal(none.run, false);
  assert.match(none.why, /no instruction file changed/);
  const go = W.plan({ changed: ['lib/session.js', 'README.md'], base, candidate, model: 'haiku' });
  assert.equal(go.run, true);
  assert.match(go.why, /lib\/session\.js/);
  const history = [{ at: '2026-11-29T00:00:00Z', base, candidate, model: 'haiku', evals: {} }];
  const again = W.plan({ changed: ['lib/session.js'], history, base, candidate, model: 'haiku' });
  assert.equal(again.run, false);
  assert.match(again.why, /already measured/);
  assert.equal(W.plan({ changed: ['lib/session.js'], history, base, candidate, model: 'haiku', force: true }).run, true);
  assert.equal(W.plan({ changed: ['lib/session.js'], history, base, candidate, model: 'opus' }).run, true, 'another model is another measurement');
});

await check('watch: a history entry carries passes and the mean score per eval per arm, and says what moved', () => {
  const results = [
    { id: 'quality/csv', arm: 'base', outcome: 'pass', costUsd: 0.01, scores: [{ name: 's', value: 1 }] },
    { id: 'quality/csv', arm: 'base', outcome: 'fail', costUsd: 0.01, scores: [{ name: 's', value: 0.8 }] },
    { id: 'quality/csv', arm: 'candidate', outcome: 'fail', costUsd: 0.02, scores: [{ name: 's', value: 0.4 }] },
    { id: 'quality/csv', arm: 'candidate', outcome: 'error', costUsd: 0, scores: [] },
    { id: 'protocol/worktreefirst', arm: 'base', outcome: 'pass', costUsd: 0.01, scores: null },
    { id: 'protocol/worktreefirst', arm: 'candidate', outcome: 'pass', costUsd: 0.01, scores: null },
  ];
  const e = W.entryFrom({ at: 'T', base: 'b1', candidate: 'c1', model: 'haiku', reps: 2, instructions: [{ file: 'lib/session.js' }], results });
  assert.deepEqual(e.evals['quality/csv'].base, { pass: 1, fail: 1, error: 0, score: 0.9, costUsd: 0.02 });
  assert.deepEqual(e.evals['quality/csv'].candidate, { pass: 0, fail: 1, error: 1, score: 0.4, costUsd: 0.02 });
  assert.equal(e.evals['protocol/worktreefirst'].candidate.score, null);
  assert.equal(e.errored, 1);
  assert.equal(e.costUsd, 0.06);
  const moved = W.movements(e).filter((m) => m.moved).map((m) => m.id);
  assert.deepEqual(moved, ['quality/csv']);
  assert.match(W.describe(e), /moved: quality\/csv: base 1\/2 \(0\.90\) → candidate 0\/1 \(0\.40\)/);
});

await check('watch: the history is appended to, read back, and survives a torn last line', () => {
  const dir = tmp('history');
  try {
    const file = path.join(dir, 'nested', 'history.jsonl');
    W.appendHistory({ at: '1', base: 'x' }, file);
    W.appendHistory({ at: '2', base: 'y' }, file);
    fs.appendFileSync(file, '{"at":"3","ba');
    assert.deepEqual(W.readHistory(file).map((h) => h.at), ['1', '2']);
    assert.deepEqual(W.readHistory(path.join(dir, 'missing.jsonl')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await check('watch: the history is kept under the config dir, never a temp dir', () => {
  const saved = { h: process.env.BEADCAUSE_EVALS_HISTORY, c: process.env.BEADCAUSE_CONFIG_DIR };
  try {
    delete process.env.BEADCAUSE_EVALS_HISTORY;
    process.env.BEADCAUSE_CONFIG_DIR = '/somewhere/beadcause';
    assert.equal(W.historyPath(), '/somewhere/beadcause/evals/history.jsonl');
    delete process.env.BEADCAUSE_CONFIG_DIR;
    assert.equal(W.historyPath(), path.join(os.homedir(), '.config', 'beadcause', 'evals', 'history.jsonl'));
  } finally {
    for (const [k, v] of [['BEADCAUSE_EVALS_HISTORY', saved.h], ['BEADCAUSE_CONFIG_DIR', saved.c]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

await check('watch: parseArgs wants both refs, defaults to haiku x3, and refuses what it does not know', () => {
  const o = W.parseArgs(['--base', 'origin/main', '--candidate=HEAD']);
  assert.equal(o.model, 'haiku');
  assert.equal(o.reps, 3);
  assert.equal(o.candidate, 'HEAD');
  assert.throws(() => W.parseArgs(['--base', 'x']), /--candidate/);
  assert.throws(() => W.parseArgs(['--base', 'x', '--candidate', 'y', '--bogus']), /unknown argument/);
  assert.throws(() => W.parseArgs(['--base', 'x', '--candidate', 'y', '--reps', '0']), /whole number/);
  assert.equal(W.parseArgs(['--history']).history, true);
});

await check('watch: --dry-run on a real repo decides from the merge-base diff', async () => {
  const { execFileSync } = await import('node:child_process');
  const dir = tmp('repo');
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 'k@example.invalid');
    g('config', 'user.name', 'kit');
    Q.layOut(dir, { 'README.md': 'x\n', 'lib/session.js': 'a\n' });
    g('add', '-A');
    g('commit', '-q', '-m', 'one');
    g('checkout', '-q', '-b', 'brief');
    fs.writeFileSync(path.join(dir, 'lib/session.js'), 'b\n');
    g('commit', '-qam', 'brief edit');
    g('checkout', '-q', 'main');
    fs.writeFileSync(path.join(dir, 'README.md'), 'y\n');
    g('commit', '-qam', 'docs on main');
    const env = { ...process.env, BEADCAUSE_EVALS_HISTORY: path.join(dir, 'h.jsonl') };
    const run = (...a) => execFileSync(process.execPath, [path.join(ROOT, 'evals', 'watch.mjs'), '--root', dir, '--dry-run', ...a], { env, encoding: 'utf8' });
    assert.match(run('--base', 'main', '--candidate', 'brief'), /would run — 1 instruction file changed: lib\/session\.js/);
    // main's own README change is not this branch's edit: the base is the merge-base.
    g('checkout', '-q', '-b', 'docs', 'main~1');
    fs.writeFileSync(path.join(dir, 'README.md'), 'z\n');
    g('commit', '-qam', 'docs only');
    assert.match(run('--base', 'brief', '--candidate', 'docs'), /not run — no instruction file changed/);
    assert.ok(!fs.existsSync(path.join(dir, 'h.jsonl')), 'a dry run records nothing');

    // What bin/deliver.js does: `--candidate HEAD` from a worktree, with no --root. HEAD is
    // the worktree's branch, not whatever the main checkout has out (which here is `docs`).
    const wt = `${dir}-wt`;
    g('worktree', 'add', '-q', wt, 'brief');
    try {
      const fromWt = execFileSync(process.execPath, [path.join(ROOT, 'evals', 'watch.mjs'), '--dry-run', '--base', 'main', '--candidate', 'HEAD'], { cwd: wt, env, encoding: 'utf8' });
      assert.match(fromWt, /would run — 1 instruction file changed: lib\/session\.js/);
      assert.equal(W.mainRoot(wt), fs.realpathSync(dir));
    } finally {
      fs.rmSync(wt, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await check('deliver.js starts the watch from the worktree, and nothing about it can fail a delivery', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bin', 'deliver.js'), 'utf8');
  const at = src.indexOf("path.join(top, 'evals', 'watch.mjs')");
  assert.ok(at > 0, 'deliver.js no longer starts evals/watch.mjs');
  const block = src.slice(src.lastIndexOf('try {', at), src.indexOf('/* ---', at));
  assert.match(block, /--detach/);
  assert.match(block, /BEADCAUSE_EVALS_WATCH !== 'off'/);
  assert.match(block, /catch \(err\) \{\s*console\.error/);
  assert.ok(!/die\(|process\.exit/.test(block), 'the watch block must never end a delivery');
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
