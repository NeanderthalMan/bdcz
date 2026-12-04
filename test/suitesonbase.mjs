#!/usr/bin/env node
/**
 * A red check judged per suite against the base's tip — bc-ip8t0.69.
 *
 *     npm test
 *     node test/suitesonbase.mjs
 *
 * `main`'s `test` check runs only the suites its push touched, so it can be green while a
 * suite is red on its tree. A pull request that runs the whole roster is then red on that
 * suite, and the queue used to refuse it: "The base is green on it, so this failure came
 * in with this branch" — #519, four times, for test/foreignnouns.mjs and
 * test/swreport.mjs, both red on a clean `main`.
 *
 * Pinned here:
 *
 * 1. **A narrowed-green base and a whole-roster red branch merge** when every red suite is
 *    red on the base's tip too, and the merge-bead names those suites as the base's.
 * 2. **A suite green on the base is still refused**, in the words of that suite.
 * 3. **A suite red on both for different reasons is the branch's** — the named `FAIL`
 *    lines are compared, so red on the base for A and here for A and B is not a pass.
 * 4. **Anything the queue could not ask leaves the strict rule** — no reader, a log with
 *    no tally, a check whose log was not read.
 * 5. **The log is parsed the shape it arrives in**: `gh`'s job/step/timestamp prefix, ANSI,
 *    retries, and the tally as the authority on which suites.
 * 6. **Asked once per run**, not once per tick.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-suitesonbase-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { gateVerdict, suitesOnBase, baselineNote } = await import(LIB('mergeadvocate.js'));
const { suitesFromCheckLog, suitesOnBaseTip } = await import(LIB('pr.js'));
const { MERGE_LABEL, MERGE_ASSIGNEE, mergeBeadBody, queueState } = await import(LIB('mergebead.js'));
const { sweepMergeQueue, suiteJudgement } = await import(LIB('mergequeue.js'));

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

console.log('\na red check judged per suite against the base\n');

// The branch ran the whole roster and is red; the base's own check ran a narrowed set and
// is green — which is all `baseChecks` can say about it.
const RED = { failed: ['test'], failedUrls: ['https://github.com/acme/widgets/actions/runs/99/job/1'], failing: 1, pending: 0, total: 1, state: 'failing', at: '2026-11-30T16:21:00Z' };
const NARROWED_GREEN = { failed: [], state: 'passing' };

const FN = 'lib/ bin/ name no other project';
const branchSuites = [
  { suite: 'test/foreignnouns.mjs', fail: [FN] },
  { suite: 'test/swreport.mjs', fail: [] },
];
const bothRed = [
  { suite: 'test/foreignnouns.mjs', red: true, fail: [FN] },
  { suite: 'test/swreport.mjs', red: true, fail: [] },
];

/* -------------------------------------------------------------- 1-3. the verdict */

await check('a whole-roster red branch on a narrowed-green base merges when every red suite is red on the base too', async () => {
  const v = gateVerdict({
    checks: RED,
    baseline: NARROWED_GREEN.failed,
    baseHasChecks: true,
    suites: { checks: ['test'], branch: branchSuites, base: bothRed, at: 'main@81e164a1' },
  });
  assert.equal(v.merge, true, v.refused);
  assert.deepEqual(v.broke, []);
  const note = baselineNote(v.baseline);
  assert.match(note, /test\/foreignnouns\.mjs \(red on the base at main@81e164a1 too\)/, note);
  assert.match(note, /test\/swreport\.mjs/, note);
});

await check('and without the per-suite reading the same branch is refused, as it was for #519', async () => {
  const v = gateVerdict({ checks: RED, baseline: [], baseHasChecks: true });
  assert.equal(v.merge, false);
  assert.match(v.refused, /The base is green on it/);
});

await check('a suite green on the base is still refused, named, with the base\'s suite named as not counted', async () => {
  const base = [bothRed[0], { suite: 'test/swreport.mjs', red: false, fail: [] }];
  const v = gateVerdict({ checks: RED, baseline: [], baseHasChecks: true, suites: { checks: ['test'], branch: branchSuites, base, at: 'main@81e164a1' } });
  assert.equal(v.merge, false);
  assert.deepEqual(v.broke, ['test'], 'broke is what the queue reads to go and fetch the log');
  assert.deepEqual(v.suites, ['test/swreport.mjs']);
  assert.match(v.refused, /test\/swreport\.mjs fails here in a way it does not on the base at main@81e164a1/, v.refused);
  assert.match(v.refused, /test\/foreignnouns\.mjs is red on the base at main@81e164a1 too and is not counted/, v.refused);
});

await check('red on both sides for different named checks is the branch\'s', async () => {
  const branch = [{ suite: 'test/foreignnouns.mjs', fail: [FN, 'a check the branch broke'] }];
  const out = suitesOnBase(branch, [bothRed[0]]);
  assert.deepEqual(out, { base: [], branch: ['test/foreignnouns.mjs'] });
});

await check('a suite the base never ran, or that only timed out there, is the branch\'s', async () => {
  const out = suitesOnBase(branchSuites, [{ suite: 'test/foreignnouns.mjs', red: false, status: 'TIMEOUT', fail: [] }]);
  assert.deepEqual(out.branch, ['test/foreignnouns.mjs', 'test/swreport.mjs']);
});

await check('a second red check the suites do not account for keeps the strict rule', async () => {
  const checks = { ...RED, failed: ['test', 'lint'], failing: 2, total: 2 };
  const v = gateVerdict({ checks, baseline: [], baseHasChecks: true, suites: { checks: ['test'], branch: branchSuites, base: bothRed } });
  assert.equal(v.merge, false);
  assert.deepEqual(v.broke, ['test', 'lint']);
});

await check('a check the base is already failing by name is still merged over as before', async () => {
  const v = gateVerdict({ checks: RED, baseline: ['test'], baseHasChecks: true, suites: null });
  assert.equal(v.merge, true);
  assert.deepEqual(v.baseline, ['test']);
});

/* ---------------------------------------------------------------- 5. the log */

const ESC = '\u001b';
const line = (job, text) => `${job}\tRun the suite, no-bail\t2026-11-30T16:17:59.1009670Z ${text}`;
const LOG = [
  line('test', `${ESC}[2m[217/468]${ESC}[0m ${ESC}[32mok${ESC}[0m test/fine.mjs ${ESC}[2m0.4s${ESC}[0m`),
  line('test', `${ESC}[2m[218/468]${ESC}[0m ${ESC}[31mFAIL${ESC}[0m test/foreignnouns.mjs ${ESC}[2m0.6s${ESC}[0m`),
  line('test', `${ESC}[2m        FAIL ${FN}${ESC}[0m`),
  line('test', `${ESC}[2m      foreignnouns: 1 failed${ESC}[0m`),
  line('test', `${ESC}[2m[423/468]${ESC}[0m ${ESC}[31mFAIL${ESC}[0m test/swreport.mjs ${ESC}[2m0.2s${ESC}[0m`),
  line('test', `${ESC}[2m      40/42 checks passed${ESC}[0m`),
  line('test', `${ESC}[2m[retry]${ESC}[0m ${ESC}[31mFAIL${ESC}[0m test/foreignnouns.mjs ${ESC}[2m0.6s${ESC}[0m`),
  line('test', `${ESC}[2m        FAIL ${FN}${ESC}[0m`),
  line('test', `${ESC}[31m466/468 passed, 2 failed: test/foreignnouns.mjs, test/swreport.mjs${ESC}[0m`),
  line('test', '##[error]Process completed with exit code 1.'),
].join('\n');

await check('the log is read the shape gh hands it over: per job, the tally naming the suites, FAIL lines under each', async () => {
  assert.deepEqual(suitesFromCheckLog(LOG), { test: branchSuites });
});

await check('a job that never printed a tally names no suites, so its check keeps the strict rule', async () => {
  const cut = LOG.split('\n').slice(0, 6).join('\n');
  assert.deepEqual(suitesFromCheckLog(cut), {});
});

await check('the base-tip runner asks nothing it cannot answer: no suites, or more than it will run', async () => {
  assert.equal(await suitesOnBaseTip('/nowhere', 'main', []), null);
  assert.equal(await suitesOnBaseTip('/nowhere', 'main', ['a', 'b', 'c'], { max: 2 }), null);
});

/* ------------------------------------------------------------- 4 and 6. the queue */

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
  const calls = { updates: [], comments: [], closes: [] };
  return {
    calls,
    listAgent: async () => rows,
    show: async () => null,
    close: async (ws, id, reason) => calls.closes.push({ id, reason }),
    comment: async (ws, id, text) => calls.comments.push({ id, text }),
    update: async (ws, id, patch) => calls.updates.push({ id, ...patch }),
    comments: async () => [],
  };
};

const fakePr = ({ base = bothRed, log = LOG } = {}) => {
  const calls = { logs: 0, runs: [], merged: 0 };
  return {
    calls,
    view: async () => ({ state: 'OPEN', mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: RED, reviewDecision: null, mergedAt: null, headSha: 'aaaa1' }),
    baseChecks: async () => NARROWED_GREEN,
    updateBranch: async () => ({ updated: true, reason: '' }),
    merge: async () => {
      calls.merged += 1;
      return { mergeCommit: 'abc12345' };
    },
    checkFailure: async () => ['466/468 passed, 2 failed: test/foreignnouns.mjs, test/swreport.mjs'],
    failedSuites: async () => {
      calls.logs += 1;
      return suitesFromCheckLog(log);
    },
    suitesOnBaseTip: async (dir, ref, suites) => {
      calls.runs.push({ ref, suites });
      return { sha: '81e164a1deadbeef', results: base.filter((r) => suites.includes(r.suite)) };
    },
  };
};

const resolve = async () => ({ unit: { key: 'demo/widgets' }, dir: '/tmp/widgets', reason: '' });
const sweep = (bd, prApi, cache = new Map()) =>
  sweepMergeQueue(bd, { name: 'demo' }, {
    resolve,
    prApi,
    suiteCache: cache,
    behind: async () => 0,
    arrivedSince: async () => 0,
    refresh: null,
    log: () => {},
  });

await check('the queue merges a whole-roster red branch whose red suites are all red on the base, and the merge-bead says whose they are', async () => {
  const bd = fakeBd([bead()]);
  const prApi = fakePr();
  const out = await sweep(bd, prApi);
  assert.deepEqual(out.merged, ['zz-merge'], JSON.stringify(out));
  assert.equal(prApi.calls.merged, 1);
  assert.deepEqual(prApi.calls.runs, [{ ref: 'main', suites: ['test/foreignnouns.mjs', 'test/swreport.mjs'] }]);
  const closed = bd.calls.closes.find((c) => c.id === 'zz-merge');
  assert.ok(closed, 'the merge-bead was not closed');
  assert.match(closed.reason, /already failing: test\/foreignnouns\.mjs \(red on the base at main@81e164a1 too\), test\/swreport\.mjs/, closed.reason);
});

await check('the queue still refuses when one red suite is green on the base, naming that suite', async () => {
  const bd = fakeBd([bead()]);
  const prApi = fakePr({ base: [bothRed[0], { suite: 'test/swreport.mjs', red: false, fail: [] }] });
  const out = await sweep(bd, prApi);
  assert.deepEqual(out.refused, ['zz-merge']);
  assert.equal(prApi.calls.merged, 0);
  const state = queueState({ notes: bd.calls.updates.at(-1).notes });
  assert.match(state.refused, /test\/swreport\.mjs fails here in a way it does not on the base/, state.refused);
});

await check('a log with no tally is not judged at all, and the branch is refused as before', async () => {
  const bd = fakeBd([bead()]);
  const prApi = fakePr({ log: LOG.split('\n').slice(0, 6).join('\n') });
  const out = await sweep(bd, prApi);
  assert.deepEqual(out.refused, ['zz-merge']);
  assert.equal(prApi.calls.runs.length, 0, 'it ran suites it could not have named completely');
  assert.match(queueState({ notes: bd.calls.updates.at(-1).notes }).refused, /The base is green on it/);
});

await check('a pr module without the readers keeps the strict rule', async () => {
  const prApi = fakePr();
  delete prApi.failedSuites;
  delete prApi.suitesOnBaseTip;
  assert.equal(await suiteJudgement(prApi, '/tmp', 'main', { checks: RED }, ['test']), null);
  const out = await sweep(fakeBd([bead()]), prApi);
  assert.deepEqual(out.refused, ['zz-merge']);
});

await check('the same run is judged once, not once a tick', async () => {
  const cache = new Map();
  const prApi = fakePr({ base: [bothRed[0], { suite: 'test/swreport.mjs', red: false, fail: [] }] });
  await sweep(fakeBd([bead()]), prApi, cache);
  await sweep(fakeBd([bead()]), prApi, cache);
  assert.equal(prApi.calls.logs, 1);
  assert.equal(prApi.calls.runs.length, 1);
});

await check('a branch behind its base with downmerges left is brought up to date rather than judged', async () => {
  const prApi = fakePr();
  const bd = fakeBd([bead()]);
  const out = await sweepMergeQueue(bd, { name: 'demo' }, {
    resolve,
    prApi,
    suiteCache: new Map(),
    behind: async () => 4,
    arrivedSince: async () => 0,
    refresh: null,
    log: () => {},
  });
  assert.equal(prApi.calls.runs.length, 0);
  assert.equal(prApi.calls.merged, 0);
  assert.deepEqual(out.updated, ['zz-merge']);
});

await cleanupTmp(tmp);
console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n${ran} passed\n`);
process.exit(failures ? 1 : 0);
