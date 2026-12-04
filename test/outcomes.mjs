#!/usr/bin/env node
/**
 * The weekly outcome rollup (bc-ip8t0.3) — lib/outcomes.js.
 *
 *     npm test
 *     node test/outcomes.mjs
 *
 * What it has to get right, in the order it would mislead:
 *
 * 1. **A gap is a gap.** A week a source did not cover reads `null` and names the source
 *    as missing; it is never a zero, because a zero is a claim that nothing happened.
 * 2. **Every metric means what DEFINITIONS says**, computed from hand-built history.
 * 3. **The split by model and by tier** attributes a pull request to the session that
 *    delivered it, and folds `opus[1m]` and `claude-opus-5-5` into one column.
 * 4. **It is kept**: stored as a commit on `refs/beadcause/outcomes/<workspace>` in a
 *    real git repo, read back intact, and a second store chains onto the first.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const O = await import(path.join(ROOT, 'lib', 'outcomes.js'));

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${String(err?.stack || err).split('\n').slice(0, 6).join('\n      ')}`);
  }
};

const NOW = Date.parse('2026-11-25T12:00:00Z'); // a Wednesday; week of 2026-11-23

const session = (bead, startedAt, outcome, extra = {}) => ({
  bead,
  workspace: 'beadcause',
  sessionId: `${bead}-${startedAt}`,
  startedAt,
  endedAt: startedAt,
  outcome,
  model: 'opus[1m]',
  tier: 'high',
  ran: ['claude-opus-5-5'],
  tokens: { input: 10, cacheCreation: 20, cacheRead: 60, output: 10 },
  ...extra,
});

const sessions = [
  // bc-a: two runs, the second delivers, merged in week 11-23.
  session('bc-a', '2026-11-17T10:00:00Z', 'unfinished'),
  session('bc-a', '2026-11-23T10:00:00Z', 'delivered'),
  // bc-b: one sonnet run, delivered.
  session('bc-b', '2026-11-24T09:00:00Z', 'delivered', { model: 'sonnet[1m]', tier: 'low', ran: ['claude-sonnet-5-5'] }),
  // bc-c: handed back twice — retired at the cap of 2.
  session('bc-c', '2026-11-23T11:00:00Z', 'handback'),
  session('bc-c', '2026-11-24T11:00:00Z', 'unfinished'),
];

const prs = [
  { number: 1, state: 'MERGED', createdAt: '2026-11-23T12:00:00Z', mergedAt: '2026-11-23T14:00:00Z', closedAt: '2026-11-23T14:00:00Z', headRefName: 'bc-a-thing' },
  { number: 2, state: 'MERGED', createdAt: '2026-11-24T10:00:00Z', mergedAt: '2026-11-24T20:00:00Z', closedAt: '2026-11-24T20:00:00Z', headRefName: 'bc-b-other' },
  { number: 3, state: 'CLOSED', createdAt: '2026-11-24T10:00:00Z', mergedAt: null, closedAt: '2026-11-25T10:00:00Z', headRefName: 'bc-z-dead' },
  // An old one, weeks before the session archive starts.
  { number: 0, state: 'MERGED', createdAt: '2026-10-26T10:00:00Z', mergedAt: '2026-10-27T10:00:00Z', closedAt: '2026-10-27T10:00:00Z', headRefName: 'bc-old' },
];

const mergeBead = (id, pr, bead, attempts, closedAt) => ({
  id,
  title: `Merge #${pr} — ${bead}: something`,
  labels: ['merge-queue'],
  status: 'closed',
  close_reason: `Merged #${pr} as abc123.`,
  closed_at: closedAt,
  created_at: closedAt,
  notes: `<!-- beadcause:merge -->\nattempts: ${attempts}\n<!-- /beadcause:merge -->`,
});

const beads = [
  { id: 'bc-a', title: 'a', labels: [], status: 'closed', created_at: '2026-10-20T00:00:00Z' },
  mergeBead('bc-m1', 1, 'bc-a', 0, '2026-11-23T14:00:00Z'),
  mergeBead('bc-m2', 2, 'bc-b', 1, '2026-11-24T20:00:00Z'),
  // A question, blocking bc-c.
  { id: 'bc-q', title: 'which way?', labels: ['human'], status: 'open', created_at: '2026-11-23T11:30:00Z', issue_type: 'task' },
  { id: 'bc-c', title: 'c', labels: [], status: 'open', created_at: '2026-11-20T00:00:00Z', dependencies: [{ issue_id: 'bc-c', depends_on_id: 'bc-q', type: 'blocks' }] },
];

console.log('\nweeks and names');

await check('weekOf is Monday UTC, and weeksBetween walks inclusive', () => {
  assert.equal(O.weekOf('2026-11-29T23:59:00Z'), '2026-11-23');
  assert.equal(O.weekOf('2026-11-23T00:00:00Z'), '2026-11-23');
  assert.equal(O.weekOf('nonsense'), null);
  assert.deepEqual(O.weeksBetween('2026-11-09', '2026-11-23'), ['2026-11-09', '2026-11-16', '2026-11-23']);
});

await check('a model alias and the id it ran fold into one family', () => {
  assert.equal(O.modelName('opus[1m]'), 'opus');
  assert.equal(O.modelName('claude-opus-5-5'), 'opus');
  assert.equal(O.modelName('claude-sonnet-5-5'), 'sonnet');
  assert.equal(O.modelName(null), 'unknown');
});

await check('a branch names its bead, dots and all, and a foreign prefix is refused', () => {
  assert.equal(O.beadOfBranch('bc-ip8t0.10-one-word'), 'bc-ip8t0.10');
  assert.equal(O.beadOfBranch('bc-xl7n.262-error-fallback'), 'bc-xl7n.262');
  assert.equal(O.beadOfBranch('worktree-repo-view', ['bc']), null);
  assert.deepEqual(O.mergeBeadSubject('Merge #503 — bc-ip8t0.32: An update'), { pr: 503, bead: 'bc-ip8t0.32' });
});

await check('percentile is nearest-rank', () => {
  assert.equal(O.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5);
  assert.equal(O.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(O.percentile([], 50), null);
});

const r = O.rollup({ sessions, prs, beads, now: NOW, prefixes: ['bc'] });
const week = (w) => r.weeks.find((x) => x.week === w);

console.log('\ngaps are gaps');

await check('weeks run from the earliest source to now, with none skipped', () => {
  assert.equal(r.weeks[0].week, '2026-10-19'); // bc-a created 10-20
  assert.equal(r.weeks[r.weeks.length - 1].week, '2026-11-23');
  assert.equal(r.weeks.length, 6);
});

await check('a week before the session archive begins reads null for every session metric, and says so', () => {
  const w = week('2026-10-26');
  assert.ok(w.missing.includes('sessions'));
  assert.equal(w.total.deliveries, null);
  assert.equal(w.total.handbackRate, null);
  assert.equal(w.total.attemptsPerMergedBead, null);
  // …while the pull request it does cover is counted.
  assert.equal(w.total.merged, 1);
  assert.equal(w.total.readyToMerge.medianHours, 24);
});

await check('a source that could not be read is missing everywhere, never zero', () => {
  const blind = O.rollup({ sessions, prs: [], beads, now: NOW, available: { prs: false } });
  for (const w of blind.weeks) {
    assert.ok(w.missing.includes('prs'));
    assert.equal(w.total.merged, null);
  }
  assert.equal(blind.sources.prs, null);
});

console.log('\nthe metrics');

await check('deliveries, handbacks and the handback rate come from session outcomes', () => {
  const t = week('2026-11-23').total;
  assert.equal(t.sessions, 4);
  assert.equal(t.deliveries, 2);
  assert.equal(t.handbacks, 1);
  assert.equal(t.handbackRate, 0.25);
});

await check('decline rate is closed-unmerged over merged plus closed', () => {
  const t = week('2026-11-23').total;
  assert.equal(t.merged, 2);
  assert.equal(t.declined, 1);
  assert.equal(t.declineRate, 0.333);
});

await check('attempts and tokens per merged bead count the runs up to the merge', () => {
  const t = week('2026-11-23').total;
  // bc-a had 2 runs, bc-b 1 → 1.5; 100 tokens a run → 150.
  assert.equal(t.mergedWithRuns, 2);
  assert.equal(t.attemptsPerMergedBead, 1.5);
  assert.equal(t.tokensPerMergedBead, 150);
});

await check('first pass is a queue merge with no attempt spent', () => {
  const t = week('2026-11-23').total;
  assert.equal(t.queueMerges, 2);
  assert.equal(t.firstPassRate, 0.5);
});

await check('ready-to-merge is median and p90 hours by merge week', () => {
  const t = week('2026-11-23').total.readyToMerge;
  assert.equal(t.n, 2);
  assert.equal(t.medianHours, 2);
  assert.equal(t.p90Hours, 10);
});

await check('questions per bead, and a bead retired at the cap', () => {
  const t = week('2026-11-23').total;
  assert.equal(t.questions, 1);
  assert.equal(t.beadsWorked, 3);
  assert.equal(t.questionsPerBead, 0.33);
  assert.equal(t.retiredAtCap, 1);
  // A higher cap retires nothing.
  const lax = O.rollup({ sessions, prs, beads, now: NOW, attemptCap: 3 });
  assert.equal(lax.weeks.at(-1).total.retiredAtCap, 0);
});

console.log('\nsplit by model and tier');

await check('a pull request lands in the column of the session that delivered it', () => {
  const w = week('2026-11-23');
  assert.deepEqual(Object.keys(w.byModel).sort(), ['opus', 'sonnet', 'unknown']);
  assert.equal(w.byModel.sonnet.merged, 1);
  assert.equal(w.byModel.sonnet.deliveries, 1);
  assert.equal(w.byModel.opus.merged, 1);
  assert.equal(w.byModel.unknown.declined, 1); // bc-z never had a session
  assert.equal(w.byTier.low.merged, 1);
  assert.equal(w.byTier.high.retiredAtCap, 1);
});

console.log('\nkept as a ref');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-outcomes-'));
const gitIn = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: tmp, encoding: 'utf8' });
gitIn(['init', '-q']);
gitIn(['commit', '-q', '--allow-empty', '-m', 'root']);

await check('the session archive is read off every commit of every chain', async () => {
  const tree = (meta) => {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: tmp, input: JSON.stringify(meta) }).toString().trim();
    return execFileSync('git', ['mktree'], { cwd: tmp, input: `100644 blob ${blob}\tmeta.json\n` }).toString().trim();
  };
  let parent = null;
  for (const s of sessions.filter((x) => x.bead === 'bc-a')) {
    const c = gitIn(['commit-tree', tree(s), ...(parent ? ['-p', parent] : []), '-m', 's']).trim();
    parent = c;
  }
  gitIn(['update-ref', 'refs/beadcause/sessions/bc-a', parent]);
  const got = await O.readSessions(tmp);
  assert.equal(got.length, 2);
  assert.deepEqual(got.map((m) => m.outcome).sort(), ['delivered', 'unfinished']);
});

await check('a stored rollup reads back intact, and the next one chains onto it', async () => {
  assert.equal(await O.readRollup(tmp, 'beadcause'), null);
  await O.storeRollup(tmp, 'beadcause', r);
  const back = await O.readRollup(tmp, 'beadcause');
  assert.deepEqual(back, JSON.parse(JSON.stringify(r)));
  await O.storeRollup(tmp, 'beadcause', { ...r, computedAt: new Date(NOW + 1000).toISOString() });
  assert.equal(gitIn(['rev-list', '--count', O.outcomesRef('beadcause')]).trim(), '2');
  // Invisible to the working tree, like every other learning store.
  assert.equal(gitIn(['status', '--porcelain']).trim(), '');
});

await check('computeWorkspace gathers the sources and the sweep skips a fresh rollup', async () => {
  let listed = 0;
  const bd = { listAll: async () => (listed++, beads) };
  const gh = async () => JSON.stringify(prs);
  const ws = { name: 'beadcause' };
  const out = await O.computeWorkspace({ bd, ws, checkouts: [{ dir: tmp }], gh, now: NOW });
  assert.equal(out.data.workspace, 'beadcause');
  assert.equal(out.data.weeks.at(-1).total.merged, 2);
  const outcomes = O.createOutcomes({ cfg: { workspaces: [ws] }, bd, checkoutsOf: () => [{ dir: tmp }], log: { error() {} } });
  await outcomes.sweep(NOW + 60_000);
  assert.equal(listed, 1, 'a rollup an hour old must not be recomputed');
  const observing = O.createOutcomes({ cfg: { workspaces: [ws] }, bd, checkoutsOf: () => [{ dir: tmp }], observing: true });
  assert.equal(observing.sweep(NOW + O.RECOMPUTE_MS * 2), null);
});

cleanupTmp(tmp);

console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m\n` : '\n\x1b[32mall good\x1b[0m\n');
process.exit(failures ? 1 : 0);
