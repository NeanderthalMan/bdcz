#!/usr/bin/env node
/**
 * bc-apt0c — a failed run gets a verdict on the work before it is retried.
 *
 * lib/runverdict.js gives each charged, non-infrastructure ending one of
 * `approach-wrong` / `execution-broken` / `good`, and lib/advocate.js acts on it:
 *
 *   1. the verdict is recorded beside the `reason` in `<config>/attempts/<ws>/<bead>.json`;
 *   2. `approach-wrong` never re-dispatches the bead — a `human` bead it waits on is filed;
 *   3. only `execution-broken` retries, up to `maxExecutionBrokenRuns`, then a `human` bead
 *      naming every attempt;
 *   4. `good` (a green gate on the branch's tip) leads to a delivery brief, not a re-plan;
 *   5. infrastructure endings get no verdict, keep today's handling, and have their own cap.
 *
 * The end-to-end cases drive a real advocate tick over a worker that has been open past
 * `workerTimeoutMinutes`, so `reconcile` ends it as `timeout`, charges it, and
 * `archiveFinished` judges it. The transcript, the gate-run record and the branch are
 * fixtures: a transcript under a temp `$HOME`, a gate-run file and a real git branch in a
 * temp repo.
 *
 *     node test/runverdict.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp, quiesce, removeTree } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-runverdict-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
// Transcripts are found under `$HOME/.claude/projects`, read once at module load.
const HOME = path.join(tmp, 'home');
process.env.HOME = HOME;
const PROJECTS = path.join(HOME, '.claude', 'projects', 'demo');
const REPO = path.join(tmp, 'projects', 'alpha');
const SESSIONS = path.join(tmp, 'claude-sessions');
for (const d of [process.env.BEADCAUSE_CONFIG_DIR, PROJECTS, REPO, SESSIONS]) fs.mkdirSync(d, { recursive: true });

const V = await import(LIB('runverdict.js'));
const O = await import(LIB('attemptoutcome.js'));
const { createAdvocates } = await import(LIB('advocate.js'));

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

const out = (reason, verdict, extra = {}) => ({ reason, at: new Date().toISOString(), ...(verdict ? { verdict: { kind: verdict, why: 'x' } } : {}), ...extra });

/* ------------------------------------------------------------------ the classifier */

await check('infrastructure endings get no verdict', () => {
  for (const reason of V.INFRA_REASONS) assert.equal(V.classifyRun({ outcome: { reason } }), null, reason);
});

await check('a refusal is approach-wrong', () => {
  assert.equal(V.classifyRun({ outcome: { reason: 'refused' } }).kind, 'approach-wrong');
});

await check('a green gate on the branch tip is good; on an older commit it is not', () => {
  const gate = { status: 'ok', failed: [], sha: 'abc123', branch: 'worktree-x-v1' };
  const good = V.classifyRun({ outcome: { reason: 'exited' }, gate, branch: { branch: 'worktree-x-v1', tip: 'abc123' } });
  assert.equal(good.kind, 'good');
  assert.match(good.why, /worktree-x-v1/);
  const stale = V.classifyRun({ outcome: { reason: 'exited' }, gate, branch: { branch: 'worktree-x-v1', tip: 'def456' } });
  assert.equal(stale.kind, 'execution-broken', 'a commit after the green gate is unproven work');
});

await check('a red gate, a gate that never finished, and no gate at all are execution-broken', () => {
  const red = V.classifyRun({ outcome: { reason: 'exited' }, gate: { status: 'fail', failed: ['test/a.mjs'] } });
  assert.equal(red.kind, 'execution-broken');
  assert.match(red.why, /test\/a\.mjs/);
  assert.equal(V.classifyRun({ outcome: { reason: 'context-full' }, gate: { status: 'running', failed: [] } }).kind, 'execution-broken');
  assert.equal(V.classifyRun({ outcome: { reason: 'timed-out' } }).kind, 'execution-broken');
});

await check('a green gate with an unknown sha or branch tip is execution-broken, not good (bc-xl7n.399.2)', () => {
  const branch = { branch: 'worktree-x-v1', tip: 'abc123' };
  const noSha = V.classifyRun({ outcome: { reason: 'exited' }, gate: { status: 'ok', failed: [], branch: 'worktree-x-v1' }, branch });
  assert.equal(noSha.kind, 'execution-broken', 'a gate with no sha proves nothing about the tip');
  const noTip = V.classifyRun({
    outcome: { reason: 'exited' },
    gate: { status: 'ok', failed: [], sha: 'abc123', branch: 'worktree-x-v1' },
    branch: { branch: 'worktree-x-v1', tip: null },
  });
  assert.equal(noTip.kind, 'execution-broken', 'an unknown tip may be past the green commit');
  const noBranch = V.classifyRun({ outcome: { reason: 'exited' }, gate: { status: 'ok', failed: [], sha: 'abc123', branch: 'worktree-x-v1' } });
  assert.equal(noBranch.kind, 'execution-broken');
});

/* ------------------------------------------------------------------ the next step */

await check('only execution-broken retries, and its cap then asks a person', () => {
  assert.equal(V.nextStep([out('exited', 'execution-broken')]).step, 'retry');
  assert.equal(V.nextStep([out('exited', 'execution-broken'), out('exited', 'execution-broken')]).step, 'retry');
  const three = [1, 2, 3].map(() => out('exited', 'execution-broken'));
  assert.equal(V.nextStep(three).step, 'escalate', 'three runs in all (bc-pl2w0)');
  assert.equal(V.nextStep(three, { executionRuns: 4 }).step, 'retry', 'the cap is a setting');
  assert.equal(V.nextStep([out('refused', 'approach-wrong')]).step, 'replan');
  assert.equal(V.nextStep([out('exited', 'good')]).step, 'deliver');
  assert.equal(V.nextStep([out('exited', 'good'), out('exited', 'good')]).step, 'escalate', 'a delivery that never lands is bounded too');
  assert.equal(V.nextStep([out('api-error')]).step, 'infra');
});

await check('infrastructure endings do not use up the execution-broken budget', () => {
  const mixed = [out('exited', 'execution-broken'), out('api-error'), out('window-gone'), out('exited', 'execution-broken')];
  assert.equal(V.nextStep(mixed).step, 'retry');
  assert.deepEqual(V.verdictCounts(mixed), { 'approach-wrong': 0, 'execution-broken': 2, good: 0, infra: 2 });
  assert.equal(V.retiredByVerdict(mixed, 4), false);
  assert.equal(V.retiredByVerdict([...mixed, out('unresponsive')], 5), true, 'their own cap of 3 retires the bead the old way');
});

await check('a person answering starts a fresh budget', () => {
  const list = [out('exited', 'execution-broken'), out('exited', 'execution-broken'), out('exited', 'execution-broken', { escalated: 'h-1' }), out('exited', 'execution-broken')];
  assert.equal(V.verdictCounts(list)['execution-broken'], 1);
  assert.equal(V.nextStep(list).step, 'retry');
});

await check('the human bead names every attempt since the last escalation', () => {
  const list = [out('exited', 'execution-broken', { model: 'sonnet' }), out('timed-out', 'execution-broken', { model: 'opus', effort: 'xhigh' })];
  const issue = V.verdictIssue({ bead: 'v-1', title: 'Do the thing', step: 'escalate', why: '2 runs broke', outcomes: list });
  assert.match(issue.title, /v-1 used up its retries/);
  assert.match(issue.body, /1\. .*`exited`.*`execution-broken`.*sonnet/);
  assert.match(issue.body, /2\. .*`timed-out`.*opus, effort xhigh/);
  assert.match(V.verdictIssue({ bead: 'v-1', step: 'replan', why: 'w', outcomes: list }).title, /Re-plan v-1/);
});

await check('a good verdict turns the retry brief into a delivery', () => {
  const brief = O.outcomeBrief({ reason: 'exited', verdict: { kind: 'good', why: 'branch `worktree-x-v1` passed its gate' } });
  assert.match(brief, /judged good/);
  assert.match(brief, /Do not re-implement it/);
  assert.match(brief, /deliver it/);
  assert.doesNotMatch(O.outcomeBrief({ reason: 'exited' }), /judged/);
});

/* ------------------------------------------------------------------ end to end */

const OLD = '2020-01-01T00:00:00Z';
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.email', 't@example.invalid');
git('config', 'user.name', 't');
fs.writeFileSync(path.join(REPO, 'a.txt'), 'a\n');
git('add', '.');
git('commit', '-qm', 'base');

/** A branch the bead owns, one commit ahead of main; returns its tip. */
function branchFor(id) {
  const name = `worktree-fix-${id.split('-').slice(1).join('')}`;
  git('checkout', '-qb', name);
  fs.writeFileSync(path.join(REPO, `${id}.txt`), 'work\n');
  git('add', '.');
  git('commit', '-qm', `work on ${id}`);
  const tip = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  return { name, tip };
}

/** A finished gate run for that branch, in the repo's own gate-runs directory. */
function gateRun(branch, sha, status = 'ok') {
  const dir = path.join(REPO, '.claude', 'gate-runs');
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - 60_000).toISOString();
  const lines = [
    { type: 'start', at, total: 1, suites: ['test/a.mjs'], branch, sha, worktree: branch.replace(/^worktree-/, '') },
    { type: 'result', suite: 'test/a.mjs', status: status === 'ok' ? 'pass' : 'fail', at },
    { type: 'end', at, status },
  ];
  fs.writeFileSync(path.join(dir, `${branch.replace(/^worktree-/, '')}-20261217T120000000Z-abc.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** A transcript whose last trouble is `text`, for session `sid`. */
function transcript(sid, text) {
  const rows = [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Editing now.' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: text, is_error: true }] } },
  ];
  fs.writeFileSync(path.join(PROJECTS, `${sid}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/**
 * One tick over one worker that has been open since 2020 — so it times out, is charged and
 * judged. `prior` outcomes are seeded first. Returns what the tracker was asked to file,
 * what the record now says, and the advocate's flat counter.
 */
async function endRun(id, { prior = [], sessionId = null, attempts = 0, worker: extra = {}, show = null, create = null } = {}) {
  const dir = process.env.BEADCAUSE_CONFIG_DIR;
  await quiesce();
  for (const f of fs.readdirSync(dir)) await removeTree(path.join(dir, f));
  for (const o of prior) O.recordOutcome('alpha', id, o);
  const cfg = {
    projectRoot: path.join(tmp, 'projects'),
    fallbackWorkspace: 'other',
    claudeSessionsDir: SESSIONS,
    spaces: [],
    workspaces: [{ name: 'alpha', dir: path.join(HOME, 'beads', 'alpha', '.beads') }],
    sessionDirs: { alpha: REPO },
    advocates: {
      enabled: true,
      workspaces: '*',
      maxWorkers: 3,
      settleSeconds: 0,
      launchCooldownSeconds: 0,
      propose: false,
      sessionLog: false,
      tidyWorktrees: false,
      respectQuietHours: false,
      reconcileLanded: false,
      askSuperseded: false,
      flagInMain: false,
      neverStartedSeconds: 0,
    },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));
  const worker = { id, title: `bead ${id}`, at: OLD, attempt: 1, claimed: true, model: 'sonnet', dir: REPO, ...(sessionId ? { sessionId } : {}), ...extra };
  fs.writeFileSync(path.join(dir, 'advocates.json'), JSON.stringify({ alpha: { workers: [worker], attempts: attempts ? { [id]: attempts } : {} } }));
  const filed = [];
  const bd = {
    ready: async () => [],
    listLabel: async () => [],
    listStatus: async () => [],
    show: async (_ws, bid) => ({ id: bid, status: 'in_progress', labels: [], ...(show || {}) }),
    children: async () => [],
    comments: async () => [],
    create: async (_ws, issue) => {
      if (create) await create(issue);
      filed.push(issue);
      return `h-${filed.length}`;
    },
    addLabel: async () => {},
    reopenAbandoned: async () => {},
    update: async () => {},
    unclaim: async () => {},
    release: async () => {},
  };
  const advocates = createAdvocates(cfg, {
    bd,
    bus: { emit() {} },
    open: async () => ({ dir: REPO, mode: 'test', term: null }),
    prs: async () => ({ ok: true, reason: '', checked: 0, beads: new Map() }),
    psLines: async () => [],
  });
  await advocates.tick();
  const outcomes = O.readOutcomes('alpha', id);
  return { filed, outcomes, last: outcomes.at(-1) };
}

await check('end to end: an execution-broken run records its verdict and is left to retry', async () => {
  const r = await endRun('v-eb');
  assert.equal(r.last?.reason, 'timed-out', JSON.stringify(r.outcomes));
  assert.equal(r.last.verdict?.kind, 'execution-broken');
  assert.equal(r.filed.length, 0, 'under the cap nothing is filed; the bead goes back to the queue');
  assert.ok(!r.last.escalated);
});

await check('end to end: the third execution-broken run files a human bead that blocks the bead', async () => {
  const prior = [O.attemptOutcome({ kind: 'unfinished' }), O.attemptOutcome({ kind: 'unfinished' })].map((o) => ({ ...o, verdict: { kind: 'execution-broken', why: 'red' } }));
  const r = await endRun('v-cap', { prior });
  assert.equal(r.filed.length, 1, JSON.stringify(r.outcomes.map((o) => o.verdict)));
  assert.deepEqual(r.filed[0].deps, ['blocks:v-cap'], 'the work bead waits on the person');
  assert.ok(r.filed[0].labels.includes('human'));
  assert.match(r.filed[0].body, /1\. [\s\S]*2\. [\s\S]*3\. /, 'every attempt is named');
  assert.equal(r.last.escalated, 'h-1', 'the record says a person was asked, which resets the budget');
});

await check('end to end: a refused edit is approach-wrong and is re-planned, never re-dispatched', async () => {
  transcript('sess-refused', 'Permission for this action was denied by the Claude Code auto mode classifier.');
  const r = await endRun('v-aw', { sessionId: 'sess-refused' });
  assert.equal(r.last?.reason, 'refused');
  assert.equal(r.last.verdict?.kind, 'approach-wrong');
  assert.equal(r.filed.length, 1);
  assert.match(r.filed[0].title, /Re-plan v-aw/);
  assert.deepEqual(r.filed[0].deps, ['blocks:v-aw']);
});

await check('end to end: green work on the branch tip is judged good and goes to a delivery', async () => {
  const { name, tip } = branchFor('v-good');
  gateRun(name, tip, 'ok');
  const r = await endRun('v-good');
  assert.equal(r.last?.verdict?.kind, 'good', JSON.stringify(r.last));
  assert.equal(r.last.verdict.branch, name);
  assert.equal(r.filed.length, 0, 'a delivery is a retry with a delivery brief, not a person');
  assert.match(O.outcomeBrief(r.last), /Do not re-implement it/);
});

await check('end to end: an infrastructure ending records no verdict and files nothing', async () => {
  fs.writeFileSync(
    path.join(PROJECTS, 'sess-api.jsonl'),
    JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'API Error: 529 overloaded' }] } }) + '\n'
  );
  const r = await endRun('v-infra', { sessionId: 'sess-api' });
  assert.equal(r.last?.reason, 'api-error');
  assert.equal(r.last.verdict, undefined);
  assert.equal(r.filed.length, 0);
});

await check('end to end: an epic, batch, group or planner window records its verdict and files nothing (bc-xl7n.399.1)', async () => {
  const refusedFor = (sid) => transcript(sid, 'Permission for this action was denied by the Claude Code auto mode classifier.');
  const cases = [
    ['v-epic', { type: 'epic' }, null],
    ['v-batch', { batch: ['v-batch.1', 'v-batch.2'] }, null],
    ['v-group', { group: { epic: 'v-e', name: 'one', beads: ['v-group', 'v-g2'] } }, null],
    ['v-plan', { planning: true, planner: true, batch: ['v-plan.1'] }, null],
    // A record from before workers carried `type` asks the tracker.
    ['v-oldepic', {}, { issue_type: 'epic' }],
  ];
  for (const [id, worker, show] of cases) {
    refusedFor(`sess-${id}`);
    const r = await endRun(id, { sessionId: `sess-${id}`, worker, show });
    assert.equal(r.last?.verdict?.kind, 'approach-wrong', `${id}: the verdict is still recorded`);
    assert.equal(r.filed.length, 0, `${id}: no human bead, so no blocks:${id}`);
    assert.ok(!r.last.escalated, id);
  }
  // And a task window still files — the exemption is the window's shape, nothing else.
  refusedFor('sess-v-task');
  const t = await endRun('v-task', { sessionId: 'sess-v-task', worker: { type: 'task' } });
  assert.equal(t.filed.length, 1);
});

await check('end to end: the escalated marker is on the record before the human bead is filed (bc-xl7n.399.3)', async () => {
  const prior = [O.attemptOutcome({ kind: 'unfinished' }), O.attemptOutcome({ kind: 'unfinished' })].map((o) => ({ ...o, verdict: { kind: 'execution-broken', why: 'red' } }));
  let seen = null;
  const r = await endRun('v-order', {
    prior,
    create: async () => {
      seen = O.readOutcomes('alpha', 'v-order').at(-1);
    },
  });
  assert.equal(r.filed.length, 1);
  assert.equal(seen?.escalated, true, 'recorded with the marker before bd.create ran');
  assert.equal(seen.verdict?.kind, 'execution-broken');
  assert.equal(r.last.escalated, 'h-1', 'and the id is written onto it once the bead exists');
  assert.equal(r.outcomes.length, 3, 'one outcome for the run, amended rather than appended twice');
});

await check('end to end: a filing that fails takes the escalated marker back off', async () => {
  const prior = [O.attemptOutcome({ kind: 'unfinished' }), O.attemptOutcome({ kind: 'unfinished' })].map((o) => ({ ...o, verdict: { kind: 'execution-broken', why: 'red' } }));
  const r = await endRun('v-nofile', {
    prior,
    create: async () => {
      throw new Error('bd is locked');
    },
  });
  assert.equal(r.filed.length, 0);
  assert.equal(r.last?.verdict?.kind, 'execution-broken', 'the run is still recorded');
  assert.ok(!r.last.escalated, 'no marker for an escalation that does not exist');
  assert.equal(r.outcomes.length, 3);
});

await check('amendLastOutcome rewrites the newest outcome and removes keys set to undefined', () => {
  O.recordOutcome('alpha', 'v-amend', out('exited', 'execution-broken'));
  O.recordOutcome('alpha', 'v-amend', out('exited', 'execution-broken', { escalated: true }));
  assert.equal(O.amendLastOutcome('alpha', 'v-amend', { escalated: 'h-9' }), true);
  assert.equal(O.readOutcomes('alpha', 'v-amend').at(-1).escalated, 'h-9');
  O.amendLastOutcome('alpha', 'v-amend', { escalated: undefined });
  const all = O.readOutcomes('alpha', 'v-amend');
  assert.equal(all.length, 2);
  assert.ok(!('escalated' in all.at(-1)));
  assert.equal(O.amendLastOutcome('alpha', 'v-none', { escalated: 1 }), false, 'nothing to amend');
});

/* ------------------------------------------------------------------ the queue */

/** One tick with a ready bead and staged outcomes; returns whether it was opened. */
async function offered(id, { prior = [], attempts = 0 } = {}) {
  const dir = process.env.BEADCAUSE_CONFIG_DIR;
  await quiesce();
  for (const f of fs.readdirSync(dir)) await removeTree(path.join(dir, f));
  for (const o of prior) O.recordOutcome('alpha', id, o);
  const cfg = {
    projectRoot: path.join(tmp, 'projects'),
    fallbackWorkspace: 'other',
    claudeSessionsDir: SESSIONS,
    spaces: [],
    workspaces: [{ name: 'alpha', dir: path.join(HOME, 'beads', 'alpha', '.beads') }],
    sessionDirs: { alpha: REPO },
    advocates: {
      enabled: true,
      workspaces: '*',
      maxWorkers: 3,
      settleSeconds: 0,
      launchCooldownSeconds: 0,
      propose: false,
      sessionLog: false,
      tidyWorktrees: false,
      respectQuietHours: false,
      reconcileLanded: false,
      askSuperseded: false,
      flagInMain: false,
    },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));
  fs.writeFileSync(path.join(dir, 'advocates.json'), JSON.stringify({ alpha: { attempts: { [id]: attempts }, workers: [] } }));
  const opened = [];
  const bd = {
    ready: async () => [{ id, title: id, priority: 2, issue_type: 'task', created_at: OLD }],
    listLabel: async () => [],
    show: async (_ws, bid) => ({ id: bid, status: 'in_progress' }),
    children: async () => [],
    listStatus: async () => [],
    graph: async () => ({ parents: new Map(), adopts: new Map(), edges: new Map(), beads: new Map() }),
  };
  const advocates = createAdvocates(cfg, {
    bd,
    bus: { emit() {} },
    open: async (_c, _w, b) => {
      opened.push(b.id);
      return { dir: REPO, mode: 'test', term: null };
    },
    prs: async () => ({ ok: true, reason: '', checked: 0, beads: new Map() }),
    psLines: async () => [],
  });
  await advocates.tick();
  return opened.includes(id);
}

await check('an execution-broken bead past the old flat cap of 2 still gets its third run', async () => {
  const prior = [out('exited', 'execution-broken'), out('exited', 'execution-broken')];
  assert.equal(await offered('q-eb', { prior, attempts: 2 }), true);
});

await check('a bead with no verdicts keeps the flat cap', async () => {
  assert.equal(await offered('q-old', { prior: [out('exited')], attempts: 2 }), false);
});

await check('three infrastructure endings retire a verdict-governed bead the old way', async () => {
  const prior = [out('exited', 'execution-broken'), out('api-error'), out('window-gone'), out('never-started')];
  assert.equal(await offered('q-infra', { prior, attempts: 4 }), false);
});

await quiesce();
cleanupTmp(tmp);
console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
