#!/usr/bin/env node
/**
 * The flake sweep (bc-ip8t0.21) — lib/flakerate.js, and its place on the outcome rollup.
 *
 *     npm test
 *     node test/flakerate.mjs
 *
 * What it has to get right, in the order it would mislead:
 *
 * 1. **A false red is a failure its solo retry passed** — read the same way from a gate
 *    record's `retry: true` line and from CI's `[retry] ok` log line. A failure whose retry
 *    also failed is a real red, and one never retried is neither.
 * 2. **One bead per suite.** Over the line with no bead: filed. With an open bead: a
 *    comment when there are more false reds than last reported, and nothing when there are
 *    not. After a close: only false reds since the close count.
 * 3. **The weekly false-red rate lands on the rollup's weeks**, and a week before the first
 *    record is `null`, not `0`.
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
const F = await import(path.join(ROOT, 'lib', 'flakerate.js'));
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

const NOW = Date.parse('2026-11-25T12:00:00Z'); // week of 2026-11-23
const iso = (daysAgo, h = 0) => new Date(NOW - daysAgo * 86400000 + h * 3600000).toISOString();

const gateRecord = (runId, at, suites, results) =>
  [
    { type: 'start', runId, at, suites, branch: 'b', sha: 'abc' },
    ...results.map(([suite, status, extra = {}]) => ({ type: 'result', suite, status, elapsed: 1, ...extra })),
    { type: 'end', at, status: 'ok' },
  ]
    .map((l) => JSON.stringify(l))
    .join('\n') + '\n';

console.log('\nreading what the gate and CI wrote');

await check('a gate record: first verdict under load, second verdict solo', () => {
  const run = F.parseGateRun(
    gateRecord('r1', iso(1), ['test/a.mjs', 'test/b.mjs', 'test/c.mjs'], [
      ['test/a.mjs', 'fail', { tail: 'Error: ECONNRESET socket hang up\nNode.js v22' }],
      ['test/b.mjs', 'fail', { tail: 'AssertionError [ERR_ASSERTION]: 1 !== 2' }],
      ['test/c.mjs', 'ok'],
      ['test/a.mjs', 'ok', { retry: true }],
      ['test/b.mjs', 'fail', { retry: true }],
    ])
  );
  assert.deepEqual(run.suites, ['test/a.mjs', 'test/b.mjs', 'test/c.mjs']);
  assert.equal(run.failed['test/a.mjs'].retry, 'ok');
  assert.match(run.failed['test/a.mjs'].signature, /ECONNRESET/);
  assert.equal(run.failed['test/b.mjs'].retry, 'fail');
  assert.equal(run.failed['test/c.mjs'], undefined);
  assert.equal(F.runVerdict(run), 'red', 'one real failure makes the run a real red');
  assert.equal(F.parseGateRun('{"type":"result"}\nnot json\n'), null);
});

await check('a CI log, colour codes and gh prefixes and all', () => {
  const p = (s) => `test\tRun the suite, no-bail\t2026-11-29T20:23:51.4046970Z ${s}`;
  const log = [
    p('\x1b[2m[1/3]\x1b[0m \x1b[32mok\x1b[0m test/a.mjs \x1b[2m0.1s\x1b[0m'),
    p('\x1b[2m[2/3]\x1b[0m \x1b[31mFAIL\x1b[0m test/b.mjs \x1b[2m0.9s\x1b[0m'),
    p('\x1b[2m      Error: EADDRINUSE 127.0.0.1:4318\x1b[0m'),
    p('\x1b[2m[3/3]\x1b[0m \x1b[33mTIMEOUT\x1b[0m test/c.mjs \x1b[2m90s\x1b[0m'),
    p('summary line'),
    p('\x1b[2m[retry]\x1b[0m \x1b[32mok\x1b[0m test/b.mjs \x1b[2m0.6s\x1b[0m'),
  ].join('\n');
  const got = F.parseCiLog(log);
  assert.equal(got.suites, 3);
  assert.deepEqual(got.failed['test/b.mjs'], { retry: 'ok', signature: 'Error: EADDRINUSE 127.0.0.1:4318' });
  assert.equal(got.failed['test/c.mjs'].retry, null, 'never retried is neither red nor false');
  assert.equal(F.runVerdict({ failed: got.failed }), 'unjudged');
  assert.deepEqual(F.parseCiLog('nothing to see'), { suites: 0, failed: {} });
});

await check('CI runs are fetched once, cached, and aged out', async () => {
  const calls = [];
  const rows = [
    { databaseId: 1, status: 'completed', conclusion: 'success', createdAt: iso(1), headBranch: 'x', headSha: 's1' },
    { databaseId: 2, status: 'completed', conclusion: 'cancelled', createdAt: iso(1) },
    { databaseId: 3, status: 'in_progress', createdAt: iso(0) },
    { number: 9, title: 'a pull request row, from a fake that answers everything' },
  ];
  const gh = async (_dir, args) => {
    calls.push(args.slice(0, 3).join(' '));
    if (args[1] === 'list') return JSON.stringify(rows);
    return '[1/1] FAIL test/x.mjs 1s\n[retry] ok test/x.mjs 1s\n';
  };
  const old = { 7: { id: '7', source: 'ci', at: iso(200), suites: 5, failed: {} } };
  const first = await F.readCiRuns('/nowhere', { gh, cache: old, now: NOW });
  assert.deepEqual(Object.keys(first.cache), ['1']);
  assert.equal(first.cache[1].failed['test/x.mjs'].retry, 'ok');
  assert.deepEqual(calls, ['run list --workflow', 'run view 1']);
  calls.length = 0;
  await F.readCiRuns('/nowhere', { gh, cache: first.cache, now: NOW });
  assert.deepEqual(calls, ['run list --workflow'], 'a cached run is not fetched again');
  const down = await F.readCiRuns('/nowhere', { gh: async () => Promise.reject(new Error('no gh')), cache: first.cache, now: NOW });
  assert.equal(down.available, false);
  assert.ok(down.cache[1], 'gh being down keeps the cache');
});

console.log('\nrates');

const runsFor = (suite, { ok = 0, falseReds = 0, reds = 0, daysAgo = 1 } = {}) => {
  const out = [];
  let n = 0;
  const push = (failed) => out.push({ id: `g${suite}${n++}`, source: 'gate', at: iso(daysAgo, n), branch: 'b', suites: [suite, 'test/other.mjs'], failed });
  for (let i = 0; i < ok; i++) push({});
  for (let i = 0; i < falseReds; i++) push({ [suite]: { retry: 'ok', signature: 'Error: EPIPE' } });
  for (let i = 0; i < reds; i++) push({ [suite]: { retry: 'fail', signature: 'AssertionError' } });
  return out;
};

await check('failure rate counts real reds; false-red rate and the threshold do not', () => {
  const runs = [...runsFor('test/flaky.mjs', { ok: 16, falseReds: 4 }), ...runsFor('test/broken.mjs', { ok: 10, reds: 10 })];
  runs.push({ id: 'ci1', source: 'ci', at: iso(1), suites: 700, failed: {} });
  const rates = F.suiteRates(runs);
  const flaky = rates.find((r) => r.suite === 'test/flaky.mjs');
  const broken = rates.find((r) => r.suite === 'test/broken.mjs');
  assert.equal(flaky.runs, 21, '20 gate runs that ran it, and one CI run that runs everything');
  assert.equal(flaky.falseReds, 4);
  assert.equal(flaky.falseRedRate, Math.round((4 / 21) * 1000) / 1000);
  assert.equal(broken.fails, 10);
  assert.equal(broken.falseReds, 0);
  assert.ok(!rates.some((r) => r.suite === 'test/other.mjs'), 'a suite that never failed is not listed');
  assert.deepEqual(F.overThreshold(rates).map((r) => r.suite), ['test/flaky.mjs']);
  assert.deepEqual(F.overThreshold(rates, { minFalseReds: 5 }), [], 'too few false reds is not a pattern');
});

await check('weekly reds: a run whose every failure passed its retry is a false red', () => {
  const runs = [
    { source: 'gate', at: iso(1), failed: { a: { retry: 'ok' } } },
    { source: 'gate', at: iso(1), failed: { a: { retry: 'ok' }, b: { retry: 'fail' } } },
    { source: 'gate', at: iso(1), failed: { a: { retry: null } } },
    { source: 'gate', at: iso(1), failed: {} },
    { source: 'ci', at: iso(1), suites: 0, failed: {} },
    { source: 'gate', at: iso(9), failed: {} },
  ];
  assert.deepEqual(F.weeklyReds(runs, O.weekOf), {
    '2026-11-23': { runs: 4, reds: 2, falseReds: 1 },
    '2026-11-16': { runs: 1, reds: 0, falseReds: 0 },
  });
});

console.log('\none bead per suite');

const flaggedRow = (suite, ats) => ({
  suite,
  runs: 40,
  fails: ats.length,
  falseReds: ats.length,
  failRate: ats.length / 40,
  falseRedRate: ats.length / 40,
  falseRedAts: ats,
  recent: [{ at: ats.at(-1), source: 'ci', id: '42', branch: 'main', retry: 'ok', signature: 'Error: EPIPE' }],
});

const fakeBd = () => {
  const log = [];
  return {
    log,
    async comment(ws, id, text) {
      assert.equal(typeof ws, 'object', 'Bd methods take the workspace object');
      log.push(['comment', id, text]);
    },
    async create() {
      throw new Error('filing goes through fileBeads');
    },
  };
};

await check('over the line with no bead: filed, labelled, declaring the suite as its surface', async () => {
  const bd = fakeBd();
  const filed = [];
  const file = async (_bd, ws, specs, opts) => {
    filed.push({ ws, specs, opts });
    return { filed: specs.map((s, i) => ({ id: `bc-f${i}`, title: s.title })), failed: [] };
  };
  const row = flaggedRow('test/a.mjs', [iso(3), iso(2), iso(1)]);
  const out = await F.reconcileBeads({ bd, ws: { name: 'beadcause' }, beads: [], flagged: [row], file, endorsed: true });
  assert.equal(filed.length, 1);
  const spec = filed[0].specs[0];
  assert.equal(spec.title, 'Flaky suite: test/a.mjs');
  assert.deepEqual(spec.labels, [F.FLAKY_LABEL]);
  assert.deepEqual(spec.files, ['test/a.mjs']);
  assert.match(spec.description, /b7e-flake test\/a\.mjs --runs 20/);
  assert.equal(filed[0].opts.endorsed, true);
  assert.deepEqual(out.tracked, { 'test/a.mjs': { bead: 'bc-f0', falseReds: 3 } });
  const dry = await F.reconcileBeads({ bd, ws: { name: 'beadcause' }, beads: [], flagged: [row], file, store: false });
  assert.equal(filed.length, 1, 'store: false writes nothing');
  assert.deepEqual(dry.actions, []);
});

await check('an open bead is commented on when the count rose, and left alone when it did not', async () => {
  const bd = fakeBd();
  const file = async () => assert.fail('must not file a second bead');
  const open = { id: 'bc-o', title: 'Flaky suite: test/a.mjs', labels: [F.FLAKY_LABEL], status: 'open', created_at: iso(5) };
  const row = flaggedRow('test/a.mjs', [iso(3), iso(2), iso(1)]);
  const ws = { name: 'beadcause' };
  const a = await F.reconcileBeads({ bd, ws, beads: [open], flagged: [row], prior: { 'test/a.mjs': { bead: 'bc-o', falseReds: 3 } }, file });
  assert.equal(bd.log.length, 0);
  assert.deepEqual(a.tracked['test/a.mjs'], { bead: 'bc-o', falseReds: 3 });
  const more = flaggedRow('test/a.mjs', [iso(3), iso(2), iso(1), iso(0.5)]);
  const b = await F.reconcileBeads({ bd, ws, beads: [open], flagged: [more], prior: a.tracked, file });
  assert.equal(bd.log.length, 1);
  assert.equal(bd.log[0][1], 'bc-o');
  assert.match(bd.log[0][2], /4 false red\(s\) since this was filed/);
  assert.equal(b.tracked['test/a.mjs'].falseReds, 4);
  // A bead with the label but another suite's title is not this suite's bead.
  const other = { ...open, id: 'bc-z', title: 'Flaky suite: test/b.mjs' };
  let filedOther = 0;
  await F.reconcileBeads({ bd, ws, beads: [other], flagged: [row], file: async (_b, _w, specs) => ((filedOther += specs.length), { filed: [], failed: [] }) });
  assert.equal(filedOther, 1);
});

await check('after a close, only false reds since the close count toward a new bead', async () => {
  const bd = fakeBd();
  let filed = 0;
  const file = async (_b, _w, specs) => ((filed += specs.length), { filed: specs.map((s) => ({ id: 'bc-n', title: s.title })), failed: [] });
  const closed = { id: 'bc-c', title: 'Flaky suite: test/a.mjs', labels: [F.FLAKY_LABEL], status: 'closed', closed_at: iso(2) };
  const ws = { name: 'beadcause' };
  await F.reconcileBeads({ bd, ws, beads: [closed], flagged: [flaggedRow('test/a.mjs', [iso(6), iso(5), iso(4), iso(1)])], file });
  assert.equal(filed, 0, 'one false red since the fix is not yet a pattern');
  await F.reconcileBeads({ bd, ws, beads: [closed], flagged: [flaggedRow('test/a.mjs', [iso(1.5), iso(1), iso(0.5)])], file });
  assert.equal(filed, 1, 'three since the fix is a regression, filed again');
});

console.log('\non the rollup');

await check('the false-red rate is on every covered week, and null before the first record', () => {
  const data = { weeks: [{ week: '2026-11-09', total: { merged: 1 } }, { week: '2026-11-16', total: {} }, { week: '2026-11-23', total: {} }] };
  O.addFalseReds(data, { sources: { from: iso(8) }, weekly: { '2026-11-23': { runs: 10, reds: 4, falseReds: 1 } } });
  assert.equal(data.weeks[0].total.falseRedRate, null);
  assert.equal(data.weeks[0].total.merged, 1, 'the other metrics are untouched');
  assert.equal(data.weeks[1].total.redRuns, 0, 'covered and quiet is a zero');
  assert.equal(data.weeks[1].total.falseRedRate, null, 'no red run, nothing to be false about');
  assert.equal(data.weeks[2].total.falseRedRate, 0.25);
  assert.ok(O.DEFINITIONS.falseRedRate, 'the page draws a definition under every metric');
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-flakerate-'));
const gitIn = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: tmp, encoding: 'utf8' });

await check('computeWorkspace reads the gate records, files, and carries the bookkeeping to the next pass', async () => {
  gitIn(['init', '-q']);
  gitIn(['commit', '-q', '--allow-empty', '-m', 'root']);
  const dir = path.join(tmp, '.claude', 'gate-runs');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 10; i++) {
    const res = [['test/a.mjs', i < 4 ? 'fail' : 'ok', { tail: 'Error: EPIPE' }]];
    if (i < 4) res.push(['test/a.mjs', 'ok', { retry: true }]);
    fs.writeFileSync(path.join(dir, `main-${i}.jsonl`), gateRecord(`main-${i}`, iso(1, i), ['test/a.mjs'], res));
  }
  fs.mkdirSync(path.join(dir, 'flake-not-a-record'));
  const created = [];
  const bd = {
    listAll: async () => created.map((id) => ({ id, title: 'Flaky suite: test/a.mjs', labels: [F.FLAKY_LABEL], status: 'open', created_at: iso(2) })),
    exists: async () => false,
    comment: async () => {},
    async create(_ws, issue) {
      created.push(`bc-${created.length + 1}`);
      assert.equal(issue.title, 'Flaky suite: test/a.mjs');
      return created.at(-1);
    },
  };
  const gh = async () => '[]';
  const ws = { name: 'beadcause' };
  const out = await O.computeWorkspace({ bd, ws, checkouts: [{ dir: tmp }], gh, now: NOW });
  assert.equal(out.data.flakes.problem, undefined, out.data.flakes.problem);
  assert.equal(out.data.flakes.sources.gate.runs, 10);
  assert.deepEqual(out.data.flakes.flagged.map((r) => r.suite), ['test/a.mjs']);
  assert.equal(created.length, 1);
  assert.equal(out.data.weeks.at(-1).total.falseRedRate, 1);
  const again = await O.computeWorkspace({ bd, ws, checkouts: [{ dir: tmp }], gh, now: NOW + 60_000 });
  assert.equal(created.length, 1, 'the second pass finds its own bead and files nothing');
  assert.equal(again.data.flakes.tracked['test/a.mjs'].bead, 'bc-1');
});

cleanupTmp(tmp);

console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m\n` : '\n\x1b[32mall good\x1b[0m\n');
process.exit(failures ? 1 : 0);
