#!/usr/bin/env node
/**
 * bc-ip8t0.14 — a retry knows why the last attempt failed, and escalates.
 *
 * 1. An ended attempt writes a structured outcome (lib/attemptoutcome.js).
 * 2. The next attempt's brief includes it (`workPromptFor`, lib/session.js).
 * 3. Attempt two runs on a stronger model or a higher effort (`escalateForAttempt`).
 * 4. Beads retired at the cap become one batched card (lib/retiredcard.js).
 *
 * The fifth criterion, the merge queue's fix round, is in test/mergequeue.mjs beside the
 * queue's other hand-over scenarios.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-retryknows-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { escalateForAttempt, modelForBead } = await import(LIB('complexity.js'));
const { claudeArgs, withEffort, withModel } = await import(LIB('foundation.js'));
const O = await import(LIB('attemptoutcome.js'));
const { workPromptFor } = await import(LIB('session.js'));
const R = await import(LIB('retiredcard.js'));
const { redFixPrompt } = await import(LIB('redfix.js'));

let ran = 0;
let failures = 0;
async function check(name, fn) {
  ran++;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n       ${String(err?.stack || err).split('\n').slice(0, 6).join('\n       ')}`);
  }
}

const line = (o) => JSON.stringify(o);
const assistant = (text, extra = {}) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] }, ...extra });
const toolResult = (content, isError = true) =>
  line({ type: 'user', message: { content: [{ type: 'tool_result', content, is_error: isError }] } });

/* ------------------------------------------------------------------ escalation */

await check('attempt one runs on what the tier says, with no effort flag', () => {
  const r = escalateForAttempt(modelForBead({ labels: ['complexity:low'] }), 1);
  assert.equal(r.model, 'sonnet[1m]');
  assert.equal(r.effort, null);
  assert.equal(r.escalated, false);
});

await check('attempt two of a low or medium bead moves to the stronger model and a higher effort', () => {
  for (const tier of ['low', 'medium']) {
    const r = escalateForAttempt(modelForBead({ labels: [`complexity:${tier}`] }), 2);
    assert.equal(r.model, 'opus');
    assert.equal(r.effort, 'xhigh');
    assert.equal(r.from, 'sonnet[1m]');
    assert.equal(r.tier, tier, 'the tier the bead was rated is lost');
  }
});

await check('a bead already on the top model is retried at a higher effort, and max from attempt three', () => {
  const two = escalateForAttempt(modelForBead({ labels: ['complexity:high'] }), 2);
  assert.equal(two.model, 'opus');
  assert.equal(two.effort, 'xhigh');
  assert.equal(escalateForAttempt(modelForBead(null), 3).effort, 'max');
});

await check('effort reaches the command line, even where an amendment pins the model', () => {
  const amended = { model: 'sonnet', amended: ['model'] };
  const f = withEffort(withModel(amended, 'opus'), 'xhigh');
  assert.equal(f.model, 'sonnet');
  const args = claudeArgs(f);
  assert.deepEqual(args.slice(-2), ['--effort', 'xhigh']);
  assert.ok(!claudeArgs(withEffort({}, 'bogus')).includes('--effort'), 'an unknown level reached the command line');
  assert.ok(!claudeArgs(withEffort({}, null)).includes('--effort'));
});

/* ------------------------------------------------------------------ the outcome */

await check('a classifier refusal near the end names the reason and carries its text', () => {
  const t = [
    assistant('Editing the file now.'),
    toolResult('Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive]'),
    assistant('The edit was refused.'),
  ].join('\n');
  const o = O.attemptOutcome({ kind: 'unfinished', why: 'the session exited', transcript: t, model: 'sonnet[1m]' });
  assert.equal(o.reason, 'refused');
  assert.match(o.detail, /auto mode classifier/);
  assert.equal(o.ending, 'unfinished');
  assert.ok(O.REASONS[o.reason], 'the reason is not on the fixed list');
});

await check('an API error and a full context are told apart', () => {
  assert.equal(O.troubleInTranscript(assistant('API Error: 529 overloaded', { isApiErrorMessage: true })).reason, 'api-error');
  assert.equal(O.troubleInTranscript(assistant('Prompt is too long', { isApiErrorMessage: true })).reason, 'context-full');
});

await check('with no trouble in the transcript the ending names the reason, and the last words are kept', () => {
  const t = [toolResult('exit 1: test failed'), assistant('I will look at the failing test next.')].join('\n');
  const o = O.attemptOutcome({ kind: 'timeout', transcript: t });
  assert.equal(o.reason, 'timed-out');
  assert.match(o.detail, /test failed/);
  const quiet = O.attemptOutcome({ kind: 'unfinished', transcript: assistant('Done for now.') });
  assert.equal(quiet.reason, 'exited');
  assert.match(quiet.lastWords, /Done for now/);
  assert.equal(O.attemptOutcome({ kind: 'lapsed' }).reason, 'never-claimed');
  assert.equal(O.attemptOutcome({ kind: 'whatever' }).reason, 'unknown');
});

await check('a refusal far back in a long run does not name the reason', () => {
  const rows = [toolResult('Permission for this action was denied by the Claude Code auto mode classifier.')];
  for (let i = 0; i < O.RECENT + 5; i++) rows.push(assistant(`step ${i}`));
  assert.equal(O.attemptOutcome({ kind: 'unfinished', transcript: rows.join('\n') }).reason, 'exited');
});

await check('only the endings nobody chose record an outcome', () => {
  for (const k of ['unfinished', 'timeout', 'gone', 'lapsed', 'silent', 'never-started']) assert.ok(O.recordsOutcome(k), k);
  for (const k of ['delivered', 'done', 'handback', 'stood-down', 'reclaimed', 'ended']) assert.ok(!O.recordsOutcome(k), k);
});

await check('outcomes are kept per bead, newest last, at most KEEP', () => {
  for (let i = 0; i < O.KEEP + 2; i++) O.recordOutcome('demo', 'zz-1', O.attemptOutcome({ kind: 'unfinished', why: `run ${i}` }));
  const all = O.readOutcomes('demo', 'zz-1');
  assert.equal(all.length, O.KEEP);
  assert.match(O.lastOutcome('demo', 'zz-1').why, new RegExp(`run ${O.KEEP + 1}`));
  assert.equal(O.lastOutcome('demo', 'zz-other'), null);
});

await check('a delivery forgets them', () => {
  O.recordOutcome('demo', 'zz-2', O.attemptOutcome({ kind: 'timeout' }));
  assert.equal(O.readOutcomes('demo', 'zz-2').length, 1);
  O.clearOutcomes('demo', 'zz-2');
  assert.deepEqual(O.readOutcomes('demo', 'zz-2'), []);
});

/* ------------------------------------------------------------------ the brief */

const BEAD = { id: 'zz-1', title: 'A thing', labels: [] };

await check('the retry brief says why the last attempt ended and what this one runs on', () => {
  const last = O.attemptOutcome({
    kind: 'unfinished',
    why: 'the session exited without closing it',
    transcript: toolResult('Permission for this action was denied by the Claude Code auto mode classifier.'),
    model: 'sonnet[1m]',
  });
  const brief = workPromptFor('demo', BEAD, 2, null, 'Adam', { lastOutcome: last, escalation: { model: 'opus', effort: 'xhigh', from: 'sonnet[1m]' } });
  assert.match(brief, /This is attempt 2/);
  assert.match(brief, /Why the last attempt ended: `refused`/);
  assert.match(brief, /auto mode classifier/);
  assert.match(brief, /runs on opus at effort xhigh, where the last ran on sonnet\[1m\]/);
  assert.match(brief, /interactive-only/);
});

await check('a first attempt\'s brief has none of it', () => {
  const brief = workPromptFor('demo', BEAD, 1, null, 'Adam', { lastOutcome: O.attemptOutcome({ kind: 'unfinished' }) });
  assert.doesNotMatch(brief, /Why the last attempt ended/);
  assert.doesNotMatch(brief, /This is attempt/);
});

/* ------------------------------------------------------------------ the card */

function tracker() {
  const calls = { created: [], updates: [], closes: [], rearmed: [] };
  const status = new Map();
  const comments = new Map();
  return {
    calls,
    status,
    comments,
    deps: {
      status: (id) => status.get(id) ?? null,
      outcomeOf: (id) => (id === 'zz-a' ? { reason: 'refused', detail: 'denied by the classifier' } : null),
      file: async (issue) => {
        const id = `zz-card${calls.created.length + 1}`;
        calls.created.push({ id, ...issue });
        status.set(id, 'open');
        return id;
      },
      update: async (id, fields) => calls.updates.push({ id, ...fields }),
      close: async (id, reason) => (calls.closes.push({ id, reason }), status.set(id, 'closed')),
      comments: async (id) => comments.get(id) || [],
      rearm: async (ids) => calls.rearmed.push(...ids),
    },
  };
}
const row = (id, attempts = 2) => ({ id, title: `bead ${id}`, attempts, claimed: false });

await check('beads at the cap become one card, listing each with why it last ended', async () => {
  const t = tracker();
  const res = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a'), row('zz-b')] }, t.deps);
  assert.equal(res.act, 'file');
  assert.equal(t.calls.created.length, 1);
  const card = t.calls.created[0];
  assert.ok(card.labels.includes('human') && card.labels.includes(R.RETIRED_LABEL));
  assert.match(card.title, /^2 beads in demo stopped at the attempt cap/);
  assert.match(card.body, /\*\*zz-a\*\*.*`refused`: denied by the classifier/);
  assert.match(card.body, /\*\*zz-b\*\*/);
  assert.match(card.body, /```decision[\s\S]*recommended: true[\s\S]*```$/);
  assert.deepEqual(res.record.ids, ['zz-a', 'zz-b']);
});

await check('the same list next tick changes nothing; a new bead amends the card in place', async () => {
  const t = tracker();
  const first = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a')] }, t.deps);
  const same = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a')], record: first.record }, t.deps);
  assert.equal(same.act, 'hold');
  const more = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a'), row('zz-c')], record: same.record }, t.deps);
  assert.equal(more.act, 'update');
  assert.equal(t.calls.created.length, 1, 'a second card was filed instead of amending the first');
  assert.match(t.calls.updates[0].description, /zz-c/);
  assert.match(t.calls.updates[0].title, /^2 beads/);
});

await check('the card closes itself when nothing is at the cap', async () => {
  const t = tracker();
  const first = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a')] }, t.deps);
  const res = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [], record: first.record }, t.deps);
  assert.equal(res.act, 'close');
  assert.equal(t.calls.closes.length, 1);
  assert.equal(res.record.id, null);
});

await check('answering re-arm clears the counts on the beads the card listed', async () => {
  const t = tracker();
  const first = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a'), row('zz-b')] }, t.deps);
  t.status.set(first.id, 'closed');
  t.comments.set(first.id, [{ text: `${R.REARM_TOKEN} so the advocate opens a window on each again.` }]);
  const res = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a'), row('zz-b')], record: first.record }, t.deps);
  assert.equal(res.act, 'answered');
  assert.deepEqual(t.calls.rearmed, ['zz-a', 'zz-b']);
  assert.equal(res.record.id, null);
});

await check('answering leave re-arms nothing and does not put the same beads on a new card', async () => {
  const t = tracker();
  const first = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a')] }, t.deps);
  t.status.set(first.id, 'closed');
  t.comments.set(first.id, [{ text: 'Leave these beads retired; I will look at them myself.' }]);
  const answered = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a')], record: first.record }, t.deps);
  assert.deepEqual(t.calls.rearmed, []);
  const next = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a')], record: answered.record }, t.deps);
  assert.equal(next.act, 'none');
  assert.equal(t.calls.created.length, 1, 'a bead the owner chose to leave was carded again');
  // And a bead that leaves the cap and comes back is news again.
  const gone = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [], record: next.record }, t.deps);
  const back = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a')], record: gone.record }, t.deps);
  assert.equal(back.act, 'file');
});

await check('a card whose status cannot be read is left alone', async () => {
  const t = tracker();
  const res = await R.sweepRetired({ workspace: 'demo', cap: 2, retired: [row('zz-a')], record: { id: 'zz-unknown', ids: ['zz-a'], shown: { 'zz-a': 2 } } }, t.deps);
  assert.equal(res.act, 'unknown');
  assert.equal(t.calls.created.length, 0);
});

/* ------------------------------------------------------------------ the fix brief */

await check('the red-fix brief carries the refusal and the failing log, and reads as a worker window', () => {
  const brief = redFixPrompt(
    'demo',
    { id: 'zz-merge' },
    { bead: 'zz-work', number: 42, branch: 'zz-work-x', base: 'main', repo: 'demo' },
    { attempts: 3, refused: 'test is red.', failure: ['not ok 3 - parses'] }
  );
  assert.match(brief, /^You are the worker for \*\*zz-work\*\* in `demo`/);
  assert.match(brief, /test is red\./);
  assert.match(brief, /not ok 3 - parses/);
  assert.match(brief, /Do not re-run the delivery command/);
});

await cleanupTmp(tmp);
console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n${ran} passed\n`);
process.exit(failures ? 1 : 0);
