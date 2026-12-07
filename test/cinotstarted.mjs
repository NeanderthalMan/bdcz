#!/usr/bin/env node
/**
 * A branch that is red only because GitHub never started its jobs — bc-lca3m.10.
 *
 *     npm test
 *     node test/cinotstarted.mjs
 *
 * When Actions refuses to start jobs (billing, a spending limit) every pull request goes
 * red in seconds with no steps and no log. Read as a red check, that spends attempts and
 * ejects every open branch to a card. Pinned here:
 *
 * 1. The annotation is classified: billing wording reads `billing`, anything else that
 *    never ran reads `not started`.
 * 2. `notStarted` answers null for anything that is not an Actions run, so a caller that
 *    could not ask refuses exactly as before.
 * 3. The sweep waits on it — no attempt, no downmerge, no refusal comment — and the queue's
 *    card says "CI not started: billing".
 * 4. It asks GitHub once per set of runs, not once a tick.
 * 5. A red branch whose jobs did run is still refused.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-cinotstarted-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { notStartedReason, notStarted } = await import(LIB('pr.js'));
const { MERGE_LABEL, MERGE_ASSIGNEE, mergeBeadBody, queueState, withQueueBlock } = await import(LIB('mergebead.js'));
const { sweepMergeQueue, describeMergeQueue } = await import(LIB('mergequeue.js'));

let failures = 0;
let ran = 0;
const check = async (name, fn) => {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

console.log('\na branch red only because CI never started\n');

/* ------------------------------------------------------------ 1. the annotation */

await check('the spending-limit annotation reads as billing', async () => {
  assert.equal(
    notStartedReason(
      'The job was not started because recent account payments have failed or your spending limit needs to be increased. ' +
        "Please check the 'Billing & plans' section in your settings"
    ),
    'billing'
  );
});

await check('so does a locked account', async () => {
  assert.equal(notStartedReason('The job was not started because your account is locked due to a billing issue.'), 'billing');
});

await check('anything else that never ran is "not started", not a guess', async () => {
  assert.equal(notStartedReason(''), 'not started');
  assert.equal(notStartedReason('Runner group was not found'), 'not started');
});

/* ------------------------------------------------------------- 2. nothing to ask */

await check('no Actions URL is null, without asking GitHub', async () => {
  assert.equal(await notStarted('/nowhere', ['https://ci.example.com/build/7']), null);
  assert.equal(await notStarted('/nowhere', []), null);
});

/* ------------------------------------------------------------------- 3. the sweep */

const SPEC = {
  workspace: 'demo',
  bead: 'zz-work',
  repo: 'acme/widgets',
  number: 42,
  url: 'https://github.com/acme/widgets/pull/42',
  branch: 'work-a',
  base: 'main',
  method: 'merge',
};

const RED = {
  total: 1,
  passing: 0,
  failing: 1,
  pending: 0,
  cancelled: 0,
  failed: ['test'],
  failedUrls: ['https://github.com/acme/widgets/actions/runs/111/job/222'],
  state: 'failing',
  at: '2026-11-24T20:00:05Z',
  fired: '2026-11-24T20:00:00Z',
};

const bead = (notes = '') => ({
  id: 'zz-merge',
  title: 'Merge #42 — zz-work',
  status: 'open',
  labels: [MERGE_LABEL],
  assignee: MERGE_ASSIGNEE,
  description: mergeBeadBody(SPEC),
  notes,
});

const fakeBd = (rows) => {
  const calls = { updates: [], comments: [] };
  return {
    calls,
    listAgent: async () => rows,
    show: async () => null,
    close: async () => {},
    comment: async (ws, id, text) => calls.comments.push({ id, text }),
    update: async (ws, id, patch) => {
      calls.updates.push({ id, ...patch });
      for (const r of rows) if (r.id === id && patch.notes !== undefined) r.notes = patch.notes;
    },
    comments: async () => [],
  };
};

const fakePr = (answer) => {
  const calls = { asked: 0, logs: 0, updates: 0 };
  return {
    calls,
    view: async () => ({ state: 'OPEN', mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: RED, reviewDecision: null, mergedAt: null, headSha: 'aaaa1' }),
    baseChecks: async () => ({ failed: [], state: 'passing' }),
    updateBranch: async () => {
      calls.updates += 1;
      return { updated: true, reason: '' };
    },
    merge: async () => ({ mergeCommit: 'abc' }),
    checkFailure: async () => {
      calls.logs += 1;
      return ['boom'];
    },
    notStarted: async () => {
      calls.asked += 1;
      return answer;
    },
  };
};

const resolve = async () => ({ unit: { key: 'demo/widgets' }, dir: '/tmp/widgets', reason: '' });
const sweep = (bd, prApi) => sweepMergeQueue(bd, { name: 'demo' }, { resolve, prApi });
const BILLING = { reason: 'billing', message: 'The job was not started because your account is locked due to a billing issue.' };

await check('a billing-refused branch waits: no refusal, no attempt, no comment', async () => {
  const bd = fakeBd([bead()]);
  const prApi = fakePr(BILLING);
  const out = await sweep(bd, prApi);
  assert.deepEqual(out.refused, [], 'it counted an account problem as a branch failure');
  assert.deepEqual(out.notStarted, [42]);
  assert.equal(bd.calls.comments.length, 0, bd.calls.comments.map((c) => c.text).join('\n'));
  assert.equal(prApi.calls.logs, 0, 'it downloaded a log for a job that never ran');
  const state = queueState({ notes: bd.calls.updates.at(-1).notes });
  assert.equal(state.attempts, 0);
  assert.match(state.notStarted, /^CI not started: billing — The job was not started/);
  assert.equal(state.notStartedAt, RED.at);
});

await check('and the queue card says "CI not started: billing", not "refused"', async () => {
  const out = await sweep(fakeBd([bead()]), fakePr(BILLING));
  const line = describeMergeQueue(out);
  assert.match(line, /1 red only because CI not started: billing \(#42\)/, line);
  assert.doesNotMatch(line, /refused/, line);
});

await check('it does not bring the base in to re-run a job GitHub will refuse again', async () => {
  const prApi = fakePr(BILLING);
  await sweep(fakeBd([bead()]), prApi);
  assert.equal(prApi.calls.updates, 0);
});

/* ------------------------------------------------------------ 4. asked once */

await check('the next tick on the same runs reuses the answer instead of asking GitHub', async () => {
  const notes = withQueueBlock('', { attempts: 0, notStarted: 'CI not started: billing', notStartedAt: RED.at });
  const prApi = fakePr(null);
  const out = await sweep(fakeBd([bead(notes)]), prApi);
  assert.equal(prApi.calls.asked, 0);
  assert.deepEqual(out.notStarted, [42]);
});

await check('a new run is asked about afresh', async () => {
  const notes = withQueueBlock('', { attempts: 0, notStarted: 'CI not started: billing', notStartedAt: '2026-11-23T00:00:00Z' });
  const prApi = fakePr(null);
  const out = await sweep(fakeBd([bead(notes)]), prApi);
  assert.equal(prApi.calls.asked, 1);
  assert.deepEqual(out.notStarted, []);
  assert.deepEqual(out.refused, ['zz-merge'], 'a run that did start and failed is a real refusal');
});

/* ------------------------------------------------------------ 5. a real red */

await check('jobs that ran and failed are still refused, with an attempt spent', async () => {
  const bd = fakeBd([bead()]);
  const out = await sweep(bd, fakePr(null));
  assert.deepEqual(out.refused, ['zz-merge']);
  assert.equal(queueState({ notes: bd.calls.updates.at(-1).notes }).attempts, 1);
});

await check('a pr module without the probe refuses as it always did', async () => {
  const prApi = fakePr(BILLING);
  delete prApi.notStarted;
  const out = await sweep(fakeBd([bead()]), prApi);
  assert.deepEqual(out.refused, ['zz-merge']);
});

await cleanupTmp(tmp);
console.log(failures ? `\n${failures} of ${ran} failed\n` : `\n${ran} passed\n`);
process.exit(failures ? 1 : 0);
