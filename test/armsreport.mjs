#!/usr/bin/env node
//
// The free half of `npm run evals -- --arm …` (evals/arms.mjs, bc-lca3m.3) — proved without
// a model.
//
//   npm test
//   node test/armsreport.mjs
//
// An A/B of two harness versions costs a dozen agent runs, and what it *concludes* from them
// is plain code: which tree each arm really ran, which assertions passed in how many reps,
// where the reps disagreed, which files the arms differ in. A tally that quietly credited one
// arm's reps to the other would read as a behavioural change that never happened. So here
// the arms are a tiny throwaway repo — one committed, one with an uncommitted edit, one from
// before named assertions existed — and the reps are real child processes running a
// two-line eval whose outcome depends only on which tree it was imported from.
//
// Named without "eval" on purpose: test/grants.mjs fails any test/ file that has it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = await import(path.join(ROOT, 'evals', 'arms.mjs'));
const R = await import(path.join(ROOT, 'evals', 'run.mjs'));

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

/* ----------------------------------------------------------- a repo of fake arms */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'armsreport-'));
const repo = path.join(tmp, 'repo');
const g = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (rel, body, at = repo) => {
  fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
  fs.writeFileSync(path.join(at, rel), body);
};

// The eval: two named assertions, the second of which holds only when RULES.txt says so.
// Its outcome is a function of the tree it was imported from and nothing else — which is
// exactly the property the arms machinery has to preserve.
const EVAL = `import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../helpers.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const meta = { tag: 'fast', title: 'fake' };
export async function run() {
  const rules = fs.readFileSync(path.join(HERE, '..', '..', 'RULES.txt'), 'utf8');
  check('the agent ran', true);
  check('made a worktree', /worktree first/.test(rules), 'never created a worktree (step 7)');
  return 'ok';
}
`;
// Every second call fails: a flaky eval, to make the reps of one arm disagree.
const FLAKY = `import fs from 'node:fs';
import { EvalFailure } from '../helpers.mjs';
export const meta = { tag: 'fast', title: 'flaky' };
export async function run() {
  const f = process.env.ARMSREPORT_COUNTER;
  const n = Number(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : 0);
  fs.writeFileSync(f, String(n + 1));
  if (n % 2) throw new EvalFailure('first edit (step ' + n + ') came before the worktree');
  return 'ok';
}
`;

fs.mkdirSync(repo);
g('init', '-q', '-b', 'main');
g('config', 'user.email', 'arms@example.invalid');
g('config', 'user.name', 'arms');
write('evals/helpers.mjs', fs.readFileSync(path.join(ROOT, 'evals', 'helpers.mjs'), 'utf8'));
write('evals/fake/one.mjs', EVAL);
write('evals/fake/flaky.mjs', FLAKY);
write('RULES.txt', 'make a worktree first\n');
write('.gitignore', 'node_modules\n');
fs.mkdirSync(path.join(repo, 'node_modules'));
g('add', '-A');
g('commit', '-qm', 'base');
// The uncommitted edit under test: drop the rule.
write('RULES.txt', 'edit wherever\n');

// A tree from before bc-lca3m.3: its helpers has no check()/checks(), its eval just throws.
const legacy = path.join(tmp, 'legacy');
write('evals/helpers.mjs', 'export class EvalFailure extends Error {}\nlet S = 0;\nexport const spent = () => S;\nexport const resetSpend = () => { S = 0; };\n', legacy);
write('evals/fake/one.mjs', `import { EvalFailure } from '../helpers.mjs';\nexport const meta = { tag: 'fast', title: 'fake' };\nexport async function run() { throw new EvalFailure('never created a worktree (step 12)\\n  what it did: …'); }\n`, legacy);
write('RULES.txt', 'make a worktree first\n', legacy);
fs.mkdirSync(path.join(legacy, 'node_modules'));

/* -------------------------------------------------------------------- the checks */

await check('parseArm: name=spec, and a bare spec names itself', () => {
  assert.deepEqual(A.parseArm('base=origin/main'), { name: 'base', spec: 'origin/main' });
  assert.deepEqual(A.parseArm('HEAD~1'), { name: 'HEAD~1', spec: 'HEAD~1' });
  assert.deepEqual(A.parseArm('c=../wt=odd'), { name: 'c', spec: '../wt=odd' });
  assert.throws(() => A.parseArm('base='), /name=<ref\|path>/);
});

await check('run.mjs: --arm needs --only and a second arm, and selects across tiers', () => {
  assert.throws(() => R.parseArgs(['--arm', 'a=HEAD', '--arm', 'b=.']), /needs --only/);
  assert.throws(() => R.parseArgs(['--only', 'x', '--arm', 'a=HEAD']), /second --arm/);
  assert.throws(() => R.parseArgs(['--only', 'x', '--arm', 'a=HEAD', '--arm', 'b=.', '--reps', '0']), /--reps/);
  const o = R.parseArgs(['--only', 'protocol/', '--arm', 'a=HEAD', '--arm=b=.', '--reps=5', '--width', '3']);
  assert.deepEqual(o.arms.map((a) => a.name), ['a', 'b']);
  assert.equal(o.reps, 5);
  assert.equal(o.width, 3);
  assert.deepEqual(o.tags, R.TAGS);
  // Without --arm nothing changed: the default is still the free tier alone.
  assert.deepEqual(R.parseArgs([]).tags, ['free']);
});

await check('resolveArm: a ref is unpacked as committed, a path is taken as it stands', () => {
  const ref = A.resolveArm({ name: 'base', spec: 'HEAD' }, { root: repo });
  const here = A.resolveArm({ name: 'candidate', spec: repo }, { root: repo });
  try {
    assert.equal(ref.kind, 'ref');
    assert.notEqual(ref.tree, repo);
    assert.equal(fs.readFileSync(path.join(ref.tree, 'RULES.txt'), 'utf8'), 'make a worktree first\n');
    assert.ok(fs.existsSync(path.join(ref.tree, 'node_modules')), 'node_modules linked into the unpacked ref');
    assert.equal(here.kind, 'path');
    assert.match(here.label, /uncommitted edits/);
    assert.deepEqual(A.harnessDiff(ref, here), [{ file: 'RULES.txt', how: 'changed' }]);
  } finally {
    ref.cleanup();
  }
  assert.ok(!fs.existsSync(ref.tree), 'the unpacked ref is removed on cleanup');
  assert.throws(() => A.resolveArm({ name: 'x', spec: 'no-such-ref' }, { root: repo }), /neither a directory nor a commit/);
  assert.throws(() => A.resolveArm({ name: 'x', spec: tmp }, { root: repo }), /not a beadcause tree/);
});

await check('failureKey: one row per way of failing, not per step number or hash', () => {
  const a = A.failureKey({ outcome: 'fail', message: 'first edit (step 4, /x) came before the worktree (step 9)\n  trace' });
  const b = A.failureKey({ outcome: 'fail', message: 'first edit (step 12, /x) came before the worktree (step 3)' });
  assert.equal(a, b);
  assert.equal(A.failureKey({ outcome: 'fail', check: 'made a worktree', message: 'whatever 1' }), 'made a worktree');
  assert.equal(A.failureKey({ outcome: 'fail', message: 'local main moved from deadbeef1 to cafebabe2' }), 'local main moved from <sha> to <sha>');
  assert.match(A.failureKey({ outcome: 'error', message: 'TypeError: boom' }), /^error: /);
});

await check('the A/B: real reps, each arm running its own tree, tallied per assertion', async () => {
  const out = path.join(tmp, 'ab.jsonl');
  const { results, reports, errored } = await A.abRun({
    ids: ['fake/one'],
    arms: [{ name: 'base', spec: 'HEAD' }, { name: 'candidate', spec: repo }, { name: 'legacy', spec: legacy }],
    reps: 2,
    width: 2,
    out,
    root: repo,
    log: () => {},
  });
  assert.equal(errored, 0, JSON.stringify(results, null, 2));
  assert.equal(results.length, 6);
  assert.equal(fs.readFileSync(out, 'utf8').trim().split('\n').length, 6, 'every rep appended to --out');
  const by = (arm) => results.filter((r) => r.arm === arm).map((r) => r.outcome);
  assert.deepEqual(by('base'), ['pass', 'pass']);
  assert.deepEqual(by('candidate'), ['fail', 'fail']);
  assert.deepEqual(by('legacy'), ['fail', 'fail']);

  const rows = A.tabulate(results, ['base', 'candidate', 'legacy'], 2);
  const row = (n) => rows.find((r) => r.name === n);
  assert.deepEqual(rows.map((r) => r.name), [A.WHOLE, 'the agent ran', 'made a worktree', 'never created a worktree (step #)']);
  assert.deepEqual(row('made a worktree').arms.base, { pass: 2, fail: 0, reps: 2 });
  assert.deepEqual(row('made a worktree').arms.candidate, { pass: 0, fail: 2, reps: 2 });
  assert.deepEqual(row('made a worktree').arms.legacy, { pass: 0, fail: 0, reps: 2 }, 'a legacy tree names no assertions');
  assert.deepEqual(row('never created a worktree (step #)').arms.legacy, { pass: 0, fail: 2, reps: 2 });

  const [text] = reports;
  assert.match(text, /made a worktree\s+2\/2\s+0\/2\s+—\s+-100 pts/);
  assert.match(text, /the agent ran\s+2\/2\s+2\/2\s+—\s+same/);
  assert.match(text, /RULES\.txt/, 'the report names the file the arms differ in');
  assert.match(text, /evidence, not a verdict/);
  // The legacy arm is a different eval and a different helpers, and the report must say so.
  assert.match(text, /the eval or its kit is itself among them \(.*evals\/fake\/one\.mjs/);
});

await check('the A/B: reps that disagree are listed rep by rep, and marked in the table', async () => {
  const counter = path.join(tmp, 'counter');
  process.env.ARMSREPORT_COUNTER = counter;
  const { reports } = await A.abRun({
    ids: ['fake/flaky'],
    arms: [{ name: 'base', spec: 'HEAD' }, { name: 'again', spec: 'HEAD' }],
    reps: 2,
    width: 1,
    root: repo,
    log: () => {},
  });
  const [text] = reports;
  // Interleaved: base rep1 (0, pass), again rep1 (1, fail), base rep2 (2, pass), again rep2 (3, fail).
  assert.match(text, /\(the eval as a whole\)\s+2\/2\s+0\/2/);
  assert.match(text, /no file differs between base and again: any contrast above is noise/);
  fs.writeFileSync(counter, '0');
  const r2 = await A.abRun({ ids: ['fake/flaky'], arms: [{ name: 'a', spec: 'HEAD' }, { name: 'b', spec: repo }], reps: 3, width: 1, root: repo, log: () => {} });
  // Interleaving again lands every even call on a and every odd one on b, so each arm agrees
  // with itself; a split inside one arm is shown on made-up results below.
  assert.match(r2.reports[0], /reps of each arm agreed/);
  const split = [
    { id: 'x', arm: 'a', rep: 0, outcome: 'pass', checks: null },
    { id: 'x', arm: 'a', rep: 1, outcome: 'fail', message: 'first edit (step 3) came before the worktree', checks: null },
    { id: 'x', arm: 'b', rep: 0, outcome: 'pass', checks: null },
    { id: 'x', arm: 'b', rep: 1, outcome: 'pass', checks: null },
  ];
  const t = A.render({ id: 'x', arms: [{ name: 'a', label: 'A' }, { name: 'b', label: 'B' }], results: split, reps: 2, diff: [{ file: 'evals/x.mjs', how: 'changed' }] });
  assert.match(t, /\(the eval as a whole\)\s+1\/2 ≠\s+2\/2\s+\+50 pts/);
  assert.match(t, /a: rep 1 pass, rep 2 FAIL \(first edit \(step #\) came before the worktree\)/);
  assert.match(t, /the eval or its kit is itself among them \(evals\/x\.mjs\)/);
});

await check('cell: an assertion some reps never reached says so', () => {
  assert.equal(A.cell({ pass: 1, fail: 0, reps: 3 }), '1/1 (2 never got here)');
  assert.equal(A.cell({ pass: 0, fail: 0, reps: 3 }), '—');
  assert.equal(A.cell({ pass: 2, fail: 1, reps: 3 }), '2/3 ≠');
});

await check('--lesson-for: one comment with situation, table and traces — and nothing without the flag', async () => {
  const arms = [{ name: 'base', spec: 'HEAD' }, { name: 'again', spec: 'HEAD' }];
  const posted = [];
  const run = (flag) => A.abRun({ ids: ['fake/one'], arms, reps: 1, width: 1, root: repo, out: path.join(tmp, 'lesson.jsonl'), ...flag, post: (b, t) => posted.push([b, t]), log: () => {} });
  await run({});
  assert.equal(posted.length, 0, 'without the flag nothing is written to the tracker');
  await run({ lessonFor: 'bc-x.1' });
  assert.equal(posted.length, 1);
  const [bead, text] = posted[0];
  assert.equal(bead, 'bc-x.1');
  assert.match(text, /situation: fake\/one — base=HEAD vs again=HEAD, 1 rep per arm/);
  assert.match(text, /\(the eval as a whole\)/);
  assert.match(text, /traces: .*lesson\.jsonl/);
  assert.match(text, /not a verdict/);
  const calls = [];
  A.postComment('bc-x.1', 'hi', { run: (...a) => calls.push(a) });
  assert.deepEqual(calls[0].slice(0, 2), ['bd', ['comment', 'bc-x.1', 'hi']]);
  assert.throws(() => A.postComment('bc-x.1', 'hi', { run: () => { throw Object.assign(new Error('x'), { stderr: 'no such bead' }); } }), /no such bead/);
});

await check('run.mjs: --lesson-for needs a bead and an --arm', () => {
  assert.throws(() => R.parseArgs(['--lesson-for', 'bc-x.1']), /no --arm/);
  assert.throws(() => R.parseArgs(['--only', 'x', '--arm', 'a=HEAD', '--arm', 'b=.', '--lesson-for']), /id of the bead/);
  assert.equal(R.parseArgs(['--only', 'x', '--arm', 'a=HEAD', '--arm', 'b=.', '--lesson-for=bc-x.1']).lessonFor, 'bc-x.1');
  assert.equal(R.parseArgs([]).lessonFor, null);
});

await check('helpers.check: records a pass, records and throws a named EvalFailure on a miss', async () => {
  const H = await import(path.join(ROOT, 'evals', 'helpers.mjs'));
  H.resetChecks();
  H.check('holds', true, () => {
    throw new Error('message built on the passing path');
  });
  assert.throws(() => H.check('breaks', false, () => 'built only now'), (e) => e instanceof H.EvalFailure && e.check === 'breaks' && e.message === 'built only now');
  assert.deepEqual(H.checks(), [{ name: 'holds', ok: true }, { name: 'breaks', ok: false }]);
  H.resetChecks();
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check${failures === 1 ? '' : 's'} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
