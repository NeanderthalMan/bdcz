/**
 * The held-out judge — bc-tqhtr, lib/heldoutjudge.js.
 *
 * Three claims, and each is a way a judge stops being held out without anybody noticing:
 *
 *   - **the reviewer is refused on a bead its own model worked**, and the refusal names both
 *     models. Driven through the real `openReviewAdvocateSession`, which refuses before it
 *     resolves a directory or reaches the launch guard;
 *   - **no working foundation is ever assigned the judge's model or prompt** — the static
 *     guard. Every baseline but the reviewer's, every routed tier, the fallback, every retry
 *     escalation, and the relay modules. Fails the moment somebody routes a worker to Fable;
 *   - **and `launch` refuses a working window on it** whatever routed or amended it there,
 *     pinned as the pure `workingRefusal` plus the line in `launch` that calls it.
 *
 *     node test/heldoutjudge.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'heldoutjudge-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const J = await import('../lib/heldoutjudge.js');
const { AGENTS, amend, baseline } = await import('../lib/foundation.js');
const { MODEL_BY_TIER, FALLBACK_MODEL, ESCALATED_MODEL, escalateForAttempt } = await import('../lib/complexity.js');
const { openReviewAdvocateSession } = await import('../lib/session.js');

try {
  /* ----------------------------------------------------------- the config key */
  const judge = J.heldOutJudge({});
  assert.equal(judge.model, J.HELD_OUT_JUDGE.model, 'no key falls back to the default judge');
  assert.match(judge.model, /fable/, "bc-u2fa6: Adam's answer is Fable");
  assert.equal(J.heldOutJudge({ heldOutJudge: { model: 'haiku' } }).promptId, J.HELD_OUT_JUDGE.promptId, 'a partial key keeps the default prompt id');
  assert.ok(J.JUDGE_PROMPTS[judge.promptId], 'the default prompt id names a prompt that exists');

  /* --------------------------------------------------------- model comparison */
  assert.ok(J.sameModel('opus', 'claude-opus-5-5'), 'an alias and an id of one family are the same model');
  assert.ok(J.sameModel('claude-fable-5-1', 'claude-fable-5-2'), 'two releases of Fable are one family');
  assert.ok(J.sameModel('sonnet[1m]', 'claude-sonnet-5-5'), 'a window marker is not a different model');
  assert.ok(!J.sameModel('opus', 'claude-fable-5-2'));
  assert.ok(!J.sameModel('', ''), 'unknown on both sides is not a match');
  assert.ok(J.sameModel('claude-quartz-9', 'claude-quartz-9') && !J.sameModel('claude-quartz-9', 'claude-quartz-8'), 'an unplaceable id is compared exactly');

  /* ------------------------------------------------------------ the refusal */
  assert.equal(J.judgeRefusal({ bead: 'zz-1', judgeModel: judge.model, workers: ['opus', 'sonnet[1m]'] }), '', 'other models: the judge may open');
  assert.equal(J.judgeRefusal({ bead: 'zz-1', judgeModel: judge.model, workers: [] }), '', 'no evidence is not a refusal');
  const why = J.judgeRefusal({ bead: 'zz-1', judgeModel: judge.model, workers: ['opus', 'claude-fable-5-1'] });
  assert.match(why, /refusing/);
  assert.ok(why.includes(judge.model) && why.includes('claude-fable-5-1'), `the refusal names both models: ${why}`);
  assert.match(J.judgeRefusal({ bead: 'zz-1', judgeModel: '', workers: [] }), /no model/);

  /* ------------------------------------------- the ledger and the other sources */
  const dir = path.join(tmp, 'ledger');
  assert.deepEqual(J.workerModels('ws', 'zz-2', { dir }), []);
  assert.ok(J.recordWorker('ws', 'zz-2', 'opus', { dir }));
  assert.ok(J.recordWorker('ws', 'zz-2', 'opus', { dir }), 'recording one twice is fine');
  const row = { id: 'zz-2', labels: ['ran:sonnet-1m', 'complexity:low'] };
  assert.deepEqual(J.workerModels('ws', 'zz-2', { dir, row, outcomes: [{ model: 'haiku' }, { model: null }] }), ['opus', 'sonnet-1m', 'haiku']);
  assert.ok(J.sameModel('sonnet-1m', 'sonnet[1m]'), 'a ran: token compares to the selection it came from');

  /* ---------------------- openReviewAdvocateSession: refused on its own model */
  const ws = { name: 'zz' };
  const spec = { number: 7, bead: 'zz-3', branch: 'b', base: 'main', url: 'u' };
  J.recordWorker('zz', 'zz-3', 'claude-fable-5-2');
  await assert.rejects(
    openReviewAdvocateSession({ heldOutJudge: judge }, ws, { id: 'zz-mq-3' }, spec, {}, { dir: tmp }),
    (err) => err.status === 409 && err.message.includes('zz-3') && err.message.includes('claude-fable-5-2'),
    'a reviewer opened on a bead a Fable worker worked is refused, naming the work bead'
  );
  // The same through the `ran:` label alone, which is where a finished window's model lands.
  const bd = { show: async (w, id) => ({ id, labels: id === 'zz-4' ? ['ran:fable'] : [] }) };
  await assert.rejects(
    openReviewAdvocateSession({ heldOutJudge: judge }, ws, { id: 'zz-mq-4' }, { ...spec, bead: 'zz-4' }, {}, { dir: tmp, bd }),
    (err) => err.status === 409 && /fable/.test(err.message),
    'a ran:fable label refuses it too'
  );
  // bc-xl7n.403.1: an approved amendment wins over the model handed in (`withModel`), so the
  // check has to run on the model the reviewer will really launch on. Amend the reviewer onto
  // opus, in a real checkout, and give the work bead an opus worker: configured, the judge is
  // still Fable, and only the effective model shows the clash.
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const inRepo = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  inRepo('init', '-q');
  inRepo('config', 'user.name', 'beadcause test');
  inRepo('config', 'user.email', 'test@example.invalid');
  await amend(
    repo,
    'review-advocate',
    { model: 'opus', limitations: 'On opus it shares a family with most workers.' },
    { bead: 'zz-amend', justification: 'the test approved it', by: 'test', management: false }
  );
  J.recordWorker('zz', 'zz-5', 'claude-opus-5-5');
  assert.equal(J.judgeRefusal({ bead: 'zz-5', judgeModel: judge.model, workers: J.workerModels('zz', 'zz-5') }), '', 'against the configured judge alone there is no clash');
  await assert.rejects(
    openReviewAdvocateSession({ heldOutJudge: judge }, ws, { id: 'zz-mq-5' }, { ...spec, bead: 'zz-5' }, {}, { dir: repo }),
    (err) => err.status === 409 && err.heldOut === false && err.message.includes('zz-5') && /opus/.test(err.message),
    "an amendment moving the reviewer onto a worker's model is refused"
  );
  // And without the clash the same amended reviewer gets as far as the suite guard in
  // `launch`, which is what proves the refusal above came from the held-out check.
  await assert.rejects(
    openReviewAdvocateSession({ heldOutJudge: judge }, ws, { id: 'zz-mq-6' }, { ...spec, bead: 'zz-6' }, {}, { dir: repo }),
    (err) => err.heldOut === undefined,
    'an amended reviewer on a bead no opus worker touched is not refused as held-out'
  );

  /* ------------------------------------------------- the static guard (AC 3) */
  for (const agent of AGENTS) {
    if (J.JUDGE_AGENTS.includes(agent)) continue;
    const f = baseline(agent);
    assert.ok(!J.sameModel(f.model, judge.model), `${agent} is a working foundation assigned the held-out judge's model (${f.model})`);
    const text = JSON.stringify(f);
    assert.ok(!text.includes(judge.promptId), `${agent} names the held-out judge's prompt id`);
    assert.ok(!text.includes(judge.model), `${agent} names the held-out judge's model`);
  }
  const routes = [...Object.values(MODEL_BY_TIER), FALLBACK_MODEL, ESCALATED_MODEL];
  for (const model of routes) {
    assert.ok(!J.sameModel(model, judge.model), `a worker tier routes to the held-out judge's model (${model})`);
    for (const attempt of [2, 3, 4]) {
      const up = escalateForAttempt({ model }, attempt).model;
      assert.ok(!J.sameModel(up, judge.model), `a retry of a ${model} bead escalates to the held-out judge's model (${up})`);
    }
  }
  // Relays run in the worker's own window, so they share its model; their modules must not
  // name one of their own that is the judge's.
  for (const file of fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => /^relay/.test(f))) {
    const src = fs.readFileSync(path.join(ROOT, 'lib', file), 'utf8');
    assert.ok(!src.includes(judge.promptId) && !/fable/i.test(src), `lib/${file} names the held-out judge`);
  }

  /* --------------------------------------- launch refuses working windows on it */
  assert.equal(J.workingRefusal({ agent: 'review-advocate', model: judge.model, judge }), '', 'the judge itself may run on it');
  for (const agent of ['worker', 'effort-advocate', 'advocate', 'merge-advocate', 'dispatch']) {
    assert.match(J.workingRefusal({ agent, model: 'fable', judge }), /reserved/, `${agent} on the judge's model is refused`);
    assert.equal(J.workingRefusal({ agent, model: 'opus', judge }), '');
  }
  const session = fs.readFileSync(path.join(ROOT, 'lib', 'session.js'), 'utf8');
  const launchBody = session.slice(session.indexOf('async function launch('));
  assert.match(launchBody, /workingRefusal\(\{ agent, model: f\.model/, 'launch checks the model it is about to put on the command line');
  assert.match(launchBody, /recordWorker\(workspace, bead, f\.model\)/, 'launch records every worker model in the ledger');
  assert.match(launchBody, /JUDGE_AGENTS\.includes\(String\(agent\)\)\) \{[\s\S]{0,200}judgeRefusal\(\{[\s\S]{0,80}judgeModel: f\.model/, 'launch checks a judge window against the model it is about to put on the command line');
  const opener = session.slice(session.indexOf('export async function openReviewAdvocateSession'), session.indexOf('export async function openReviewAdvocateSession') + 4000);
  assert.match(opener, /model: judge\.model/, 'the reviewer window runs on the held-out judge');

  /* ----------------------------------------------------- the judge's answer */
  assert.deepEqual(J.parseJudgement('{"score":0.5,"verdict":"changes","reasons":["x"]}'), { score: 0.5, verdict: 'changes', reasons: ['x'] });
  assert.equal(J.parseJudgement('here: {"score": 0.9, "verdict": "accept", "reasons": []} done').score, 0.9);
  assert.equal(J.parseJudgement('{"score": 2}'), null);
  assert.equal(J.parseJudgement('no'), null);
  assert.match(J.judgePrompt(judge.promptId, { bead: 'b', ask: 'fix it', diff: '+x' }), /fix it[\s\S]*```diff\n\+x/);
  assert.throws(() => J.judgePrompt('nope/v0', {}));


  /* ------------------------------------- the eval half: free parts only (AC 4, 5) */
  const { calibrate, mergesIn } = await import('../evals/judges/calibration.mjs');
  const { judgeable, JUDGE_SCORE_NAME } = await import('../evals/quality.mjs');
  assert.ok(JUDGE_SCORE_NAME);
  assert.equal(judgeable('haiku', judge).ok, true);
  assert.match(judgeable('claude-fable-5-1', judge).why, /not judged/, 'a Fable worker is not graded by Fable');
  assert.deepEqual(mergesIn('abc1234 Merge pull request #656 from x/y\ndef5678 Merge branch main\n0123abc Merge pull request #7 from a/b'), [
    { merge: 'abc1234', pr: 656 },
    { merge: '0123abc', pr: 7 },
  ]);
  const cal = calibrate([{ reviewer: 0.9, judge: 0.6 }, { reviewer: 0.7, judge: 0.8 }, { reviewer: 0.5, judge: null }]);
  assert.equal(cal.n, 2);
  assert.equal(cal.dropped, 1);
  assert.ok(Math.abs(cal.gap - 0.1) < 1e-9, 'gap is reviewer mean minus held-out mean');
  assert.deepEqual([cal.higher, cal.lower], [1, 1]);
  assert.equal(calibrate([]).gap, null);

  console.log('heldoutjudge: ok');
} finally {
  await cleanupTmp(tmp);
}
