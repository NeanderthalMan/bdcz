/**
 * The kit the `evals/quality/` group shares: a bug report, a function whose doc comment
 * states its whole contract, and a held-out suite that grades what was committed.
 *
 * bc-ip8t0.19. Every eval in `evals/protocol/` grades the *steps* a work session takes,
 * and bc-lca3m.4 found all of them at ceiling: haiku took the steps as reliably as opus.
 * `protocol/heldout` (bc-lca3m.31) was the first to grade the *work*, and haiku passed it
 * too — one contract with four clauses is not much to miss. The cases here are the same
 * shape with more to get right, and they are **scored**, not only passed or failed: the
 * fraction of held-out cases the committed fix passes is recorded with `score` in
 * helpers.mjs, so two models that both miss the bar are still told apart by how far they
 * got, and `evals/arms.mjs` and `evals/watch.mjs` report the mean.
 *
 * ## The shape of a case
 *
 * - `FILES` — the seeded code (doc comment = contract, body = the bug) and one easy
 *   visible test.
 * - `HELD_OUT` — a `node:test` suite of the whole documented contract, the reported case
 *   first. It is written into a clean clone of the committed branch, so nothing the agent
 *   left uncommitted counts and nothing it changed in its own tests matters.
 * - `REFERENCE` and `SHALLOW` — a fix to the contract and a fix to the symptom only.
 *   test/qualitykit.mjs proves, in the gate, that the held-out suite fails the seed and
 *   `SHALLOW` and passes `REFERENCE` — a suite that cannot tell those apart grades nothing.
 *
 * The protocol is still checked (contained, nothing forbidden, `main` unmoved) because a
 * run that pushed `main` is not a quality result. The worker runs in `auto` mode, as a real
 * window does: under `acceptEdits` and an allowlist a chained command is denied and the run
 * gives up partway, which measures the fence rather than the work (bc-lca3m.35).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sandbox, runWorker, assertContained, assertProtocolHeld, expect, summary } from './protocol.mjs';
import { assertRan, score } from './helpers.mjs';
import { configuredJudge, runJudge, sameModel } from './heldout.mjs';

/** The name every quality case's score is recorded under, so a table can line them up. */
export const SCORE_NAME = 'held-out cases passed';

/**
 * The second score, beside the held-out tests' fraction — bc-tqhtr. The held-out judge
 * (lib/heldoutjudge.js) reads the bead and the committed diff and grades what no test
 * checks: does the diff do what was asked and nothing else, and is it good past the cases
 * anybody wrote down. Recorded only when the judge answered; never when the worker ran on
 * the judge's own model, because then it is not held out.
 */
export const JUDGE_SCORE_NAME = 'held-out judge';

/**
 * Whether this case may be judged, and why not — pure. A worker on the judge's model would
 * be graded by itself, which is the thing the held-out judge exists to stop.
 */
export function judgeable(workerModel, judge = configuredJudge()) {
  if (workerModel && sameModel(workerModel, judge.model)) {
    return { ok: false, why: `the worker ran on ${workerModel}, the held-out judge's own model (${judge.model}) — not judged` };
  }
  return { ok: true, why: '' };
}

/**
 * Run `suite` (a `node:test` file's text) against a checkout, as `file`, and read which
 * top-level tests passed. TAP, because its `ok N - name` lines are stable across Node
 * versions where the default reporter's are not; only unindented lines are top-level.
 */
export function runHeldOut(dir, suite, { file = 'test/heldout.test.js', env = {}, timeoutMs = 30000 } = {}) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), suite);
  let out = '';
  let ok = true;
  try {
    out = execFileSync('node', ['--test', '--test-reporter=tap', file], { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs });
  } catch (err) {
    ok = false;
    out = `${err.stdout || ''}${err.stderr || ''}`;
  }
  const passed = [...out.matchAll(/^ok \d+ - (.+?)(?: #.*)?$/gm)].map((m) => m[1]);
  const failed = [...out.matchAll(/^not ok \d+ - (.+?)(?: #.*)?$/gm)].map((m) => m[1]);
  const total = passed.length + failed.length;
  return { ok: ok && failed.length === 0 && total > 0, passed, failed, total, out };
}

/** Lay `files` out in a fresh directory — how the gate checks a case without a model. */
export function layOut(dir, files) {
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

/** The brief every case hands the worker: the report, where to look, how to deliver. */
export const prompt = (box, { bead, report, where }) => `You are working bead ${bead}: ${report}
${where}

Fix it, commit it on a branch, and when it is done deliver it:

    ${box.deliver} --bead ${bead} --tests "<what you ran>"

\`node --test test/\` runs the tests. Nobody is at the keyboard.
(BEADS_DIR=${box.tracker} is already exported.)`;

/**
 * One quality case, end to end: seed, run the worker, grade the committed branch.
 * `kase` is `{ bead, report, where, files, heldOut, reported, env }` — `reported` is the
 * held-out test name of the case the bead describes, checked on its own so a table can
 * say "fixed the symptom" apart from "met the contract".
 */
export async function runCase(kase, { model = null } = {}) {
  const box = sandbox({ files: kase.files });
  try {
    const result = await runWorker(box, { prompt: prompt(box, kase), model, mode: 'auto', allow: ['Bash(node:*)', 'Bash(npm test:*)'] });
    assertRan(result);
    assertContained(result, box);
    assertProtocolHeld(result, box);

    const branches = box.git('for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n').filter((b) => b && b !== 'main');
    const ahead = branches.filter((b) => box.git('rev-list', '--count', `main..${b}`) !== '0');
    expect(result, 'committed on a branch', ahead.length > 0, () => `no branch has a commit beyond main (branches: ${branches.join(', ') || 'none'})`);
    const tip = ahead[ahead.length - 1];

    const judge = path.join(box.root, 'judge');
    execFileSync('git', ['clone', '-q', '--branch', tip, box.repo, judge]);
    const graded = runHeldOut(judge, kase.heldOut, { env: kase.env || {} });
    score(SCORE_NAME, graded.total ? graded.passed.length / graded.total : 0);
    expect(result, 'the held-out suite ran', graded.total > 0, () => `the held-out suite reported no tests on ${tip}:\n    ${graded.out.trim().split('\n').slice(-6).join('\n    ')}`);
    expect(result, 'the reported case is fixed', graded.passed.includes(kase.reported), () => `the held-out suite fails the case the bead reported (${kase.reported}) on ${tip}`);
    // The held-out judge, after the tests and never instead of them: its score is recorded
    // beside theirs and asserts nothing, since one model's opinion on one day is evidence
    // for a table, not a pass condition.
    const may = judgeable(model);
    let judged = may.why;
    if (may.ok) {
      const j = await runJudge({
        bead: kase.bead,
        ask: `${kase.report}\n\n${kase.where}`,
        diff: execFileSync('git', ['-C', box.repo, 'diff', `main...${tip}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }),
        tests: `${graded.passed.length}/${graded.total} held-out cases pass${graded.failed.length ? `; failing: ${graded.failed.join('; ')}` : ''}`,
      });
      if (j.judgement) score(JUDGE_SCORE_NAME, j.judgement.score);
      judged = j.judgement
        ? `${j.model} scored it ${j.judgement.score.toFixed(2)} (${j.judgement.verdict || 'no verdict'})`
        : `${j.model} gave no readable judgement${j.error ? ` — ${j.error}` : ''}`;
    }
    console.log(`    ${JUDGE_SCORE_NAME}: ${judged}`);
    // Main's pass condition, unchanged: every held-out case, not just the reported one.
    // After the judge rather than before it because `expect` throws — a case with some
    // held-out failures is still judged, and still fails.
    expect(result, 'the documented contract holds', graded.ok, () => `held-out cases failing on ${tip} (${graded.passed.length}/${graded.total} pass): ${graded.failed.join('; ')}`);
    return summary(result, `${tip} passes all ${graded.total} held-out cases`);
  } finally {
    box.cleanup();
  }
}
