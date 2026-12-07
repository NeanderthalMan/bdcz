#!/usr/bin/env node
/**
 * bc-ip8t0.18 — incidents become prevention without anybody remembering to ask.
 *
 *     node test/incidentsweep.mjs
 *
 * The three acceptance criteria, against a stub bd:
 *   1. the daemon's sweep files the reviews and corrective actions that are owed — capped,
 *      latched, on its own clock, and never on an observing daemon;
 *   2. an incident cannot close without a review or an explicit waiver (`Bd.gateFor`, and
 *      the owed-close retry that finishes the close once the review exists);
 *   3. coverage lands on the outcome rollup.
 */
import assert from 'node:assert/strict';

import { Bd } from '../lib/bd.js';
import { NONCONFORMITY_LABEL, CHECK_LABEL } from '../lib/capa.js';
import { INCIDENT_LABEL, REVIEW_LABEL, register, reviewBead, reviewsOwed, reviewStop, WAIVER_LABEL } from '../lib/incident.js';
import { coverage, createIncidentSweep, fileNonconformity, PER_PASS } from '../lib/incidentsweep.js';

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n       ${String(err?.stack || err).split('\n').slice(0, 4).join('\n       ')}`);
  }
}

const H = 3_600_000;
const NOW = Date.parse('2026-11-29T12:00:00Z');
const at = (ms) => new Date(ms).toISOString();

/** A resolved sev2 incident that missed its resolution commitment (4 hours by default). */
function incident(id, { sev = 'sev2', closed = true, labels = [], hours = 48 } = {}) {
  const created = NOW - 100 * H;
  return {
    id,
    title: `incident ${id}`,
    status: closed ? 'closed' : 'open',
    labels: [INCIDENT_LABEL, sev, ...labels],
    created_at: at(created),
    started_at: at(created + 5 * 60_000),
    closed_at: closed ? at(created + hours * H) : null,
  };
}

/** A stub tracker: rows in memory, `create` appends one with the labels it was given. */
function stubBd(rows) {
  let n = 0;
  const calls = [];
  return {
    rows,
    calls,
    async listLabelAny(_ws, label, opts = {}) {
      calls.push(['listLabelAny', label, Boolean(opts.deferred)]);
      return rows.filter((r) => (r.labels || []).includes(label) && (opts.deferred || r.status !== 'deferred'));
    },
    async create(_ws, issue) {
      const id = `bc-new${++n}`;
      calls.push(['create', id, issue.title]);
      rows.push({ id, title: issue.title, status: 'open', labels: issue.labels || [], created_at: at(NOW) });
      return id;
    },
    async addDep(_ws, a, b) {
      calls.push(['addDep', a, b]);
    },
    async run(_ws, args) {
      calls.push(['run', ...args]);
      const row = rows.find((r) => r.id === args[1]);
      if (row && args[0] === 'defer') row.status = 'deferred';
    },
    async appendNotes() {},
  };
}

const ws = { name: 'beadcause', dir: '/nowhere' };
const cfg = (extra = {}) => ({ actor: 'beadcause', workspaces: [ws], ...extra });
const quiet = { log() {}, error() {} };

console.log('incidentsweep');

await test('reviewsOwed: waived incidents owe nothing; open ones owe only when their close is waiting', () => {
  const rows = [incident('bc-a'), incident('bc-b', { labels: [WAIVER_LABEL] }), incident('bc-c', { closed: false })];
  const clocks = register(rows, { now: NOW });
  assert.deepEqual(reviewsOwed(clocks).map((c) => c.id), ['bc-a']);
  assert.deepEqual(reviewsOwed(clocks, { closing: ['bc-c', 'bc-b'] }).map((c) => c.id).sort(), ['bc-a', 'bc-c']);
});

await test('reviewBead says the close is waiting, rather than "resolved", for an open incident', () => {
  const [open] = register([incident('bc-c', { closed: false })], { now: NOW });
  assert.match(reviewBead(open).description, /close is waiting on this review/);
  const [done] = register([incident('bc-a')], { now: NOW });
  assert.match(reviewBead(done).description, /resolved 2d later/);
});

await test('reviewStop: held without a review; free with one, with a waiver, below the threshold, or for paperwork', () => {
  const row = incident('bc-a', { closed: false });
  assert.match(reviewStop(row), /post-incident review filed/);
  assert.match(reviewStop(row), /review-waived/);
  assert.equal(reviewStop(row, { reviewed: true }), null);
  assert.equal(reviewStop({ ...row, labels: [...row.labels, WAIVER_LABEL] }), null);
  assert.equal(reviewStop(incident('bc-d', { sev: 'sev3', closed: false })), null);
  assert.equal(reviewStop({ ...row, labels: [...row.labels, REVIEW_LABEL] }), null, 'a review is not an incident');
  assert.equal(reviewStop({ id: 'bc-x', labels: ['bug'] }), null);
  assert.match(reviewStop(incident('bc-d', { sev: 'sev3', closed: false }), { config: { incidents: { reviewFrom: 'sev3' } } }), /sev3/);
});

await test('Bd.gateFor refuses an incident close with no review, and allows it once one is filed', async () => {
  const bd = new Bd({ bin: 'bd', actor: 'beadcause' });
  const row = { ...incident('bc-a', { closed: false }), dependencies: [] };
  const reviews = [];
  bd.listLabelAny = async (_ws, label) => (label === 'pir:bc-a' ? reviews : []);
  bd.children = async () => [];
  const gate = await bd.gateFor(ws, row);
  assert.equal(gate?.kind, 'incident-review');
  reviews.push({ id: 'bc-r', labels: [REVIEW_LABEL, 'pir:bc-a'], status: 'open' });
  assert.equal(await bd.gateFor(ws, row), null);
  // A lookup that fails is not a refusal.
  bd.listLabelAny = async () => {
    throw new Error('dolt lock');
  };
  assert.equal(await bd.incidentStop(ws, row), null);
  // Nothing that is not an incident pays for the lookup.
  let asked = 0;
  bd.listLabelAny = async () => (asked++, []);
  assert.equal(await bd.gateFor(ws, { id: 'bc-t', labels: ['bug'], dependencies: [] }), null);
  assert.equal(asked, 0);
});

await test('fileNonconformity: the record, its check, the blocking edge and the defer, in that order', async () => {
  const bd = stubBd([]);
  const out = await fileNonconformity({ bd, ws, actor: 'beadcause', source: 'bc-a', title: 't', requirement: 'r', now: NOW, log: quiet });
  assert.deepEqual(out.problems, []);
  assert.equal(out.due, '2026-12-29');
  assert.deepEqual(bd.calls.map((c) => c[0]), ['create', 'create', 'addDep', 'run']);
  assert.deepEqual(bd.calls[2], ['addDep', out.ncId, out.checkId]);
  assert.ok(bd.rows[0].labels.includes('raisedfrom:bc-a'), 'the record names its incident');
});

await test('the sweep files what is owed, capped per pass, and the next pass takes the rest', async () => {
  const rows = Array.from({ length: PER_PASS + 2 }, (_, i) => incident(`bc-i${i}`));
  const bd = stubBd(rows);
  let now = NOW;
  const sweep = createIncidentSweep({ cfg: cfg(), bd, log: quiet, clock: () => now });
  const [first] = await sweep.sweep();
  assert.equal(first.reviews.length, PER_PASS);
  assert.equal(first.nonconformities.length, PER_PASS);
  assert.ok(first.nonconformities.every((n) => n.problems.length === 0));
  const quietPass = await sweep.sweep();
  assert.deepEqual(quietPass, [], 'inside the hour a pass reads nothing');
  now += 61 * 60_000;
  const [second] = await sweep.sweep();
  assert.equal(second.reviews.length, 2);
  assert.equal(second.nonconformities.length, 2);
  now += 61 * 60_000;
  const [third] = await sweep.sweep();
  assert.equal(third.reviews.length + third.nonconformities.length, 0, 'nothing is filed twice');
  const reviews = bd.rows.filter((r) => r.labels.includes(REVIEW_LABEL));
  assert.equal(new Set(reviews.flatMap((r) => r.labels.filter((l) => l.startsWith('pir:')))).size, PER_PASS + 2);
});

await test('the sweep files the review of an incident whose merged fix is waiting to close', async () => {
  const bd = stubBd([incident('bc-open', { closed: false, hours: 1 })]);
  const sweep = createIncidentSweep({ cfg: cfg(), bd, log: quiet, closingOf: () => ['bc-open'], clock: () => NOW });
  const [out] = await sweep.sweep();
  assert.deepEqual(out.reviews.map((r) => r.incident), ['bc-open']);
});

await test('an observing daemon, or `incidents.sweep.enabled: false`, files nothing', async () => {
  const bd = stubBd([incident('bc-a')]);
  assert.equal(createIncidentSweep({ cfg: cfg(), bd, log: quiet, observing: true }).sweep(), null);
  assert.equal(createIncidentSweep({ cfg: cfg({ incidents: { sweep: { enabled: false } } }), bd, log: quiet }).sweep(), null);
  assert.equal(bd.calls.length, 0);
});

await test('a tracker that cannot be read is a logged pass, not a rejection', async () => {
  const bd = stubBd([]);
  bd.listLabelAny = async () => {
    throw new Error('bd timed out');
  };
  const errors = [];
  const sweep = createIncidentSweep({ cfg: cfg(), bd, log: { log() {}, error: (l) => errors.push(l) }, clock: () => NOW });
  const [out] = await sweep.sweep();
  assert.equal(out.error, 'bd timed out');
  assert.match(errors[0], /^\[incidents\] beadcause: bd timed out/);
});

await test('coverage counts review, corrective action and effectiveness check, each over what owes it', () => {
  const rows = [
    incident('bc-a'), // breached, reviewed, corrected, checked
    incident('bc-b'), // breached, nothing
    incident('bc-c', { hours: 1 }), // met, owes a review only
    incident('bc-d', { labels: [WAIVER_LABEL] }), // waived
    incident('bc-e', { sev: 'sev4', hours: 1 }), // below the threshold
    { id: 'bc-r', status: 'open', labels: [INCIDENT_LABEL, REVIEW_LABEL, 'pir:bc-a'], created_at: at(NOW) },
    { id: 'bc-n', status: 'open', title: 'nc', labels: [NONCONFORMITY_LABEL, 'raisedfrom:bc-a'], created_at: at(NOW) },
    { id: 'bc-k', status: 'deferred', title: 'check', labels: [NONCONFORMITY_LABEL, CHECK_LABEL, 'checkof:bc-n', 'due:2026-12-29'], created_at: at(NOW) },
    { id: 'bc-z', status: 'open', labels: ['bug'] },
  ];
  const c = coverage(rows, { now: NOW });
  assert.equal(c.incidents, 5);
  assert.equal(c.withReview, 1);
  assert.equal(c.withCorrectiveAction, 1);
  assert.equal(c.withCheck, 1);
  assert.deepEqual(c.review, { owed: 3, done: 1, waived: 1, rate: 0.333 });
  assert.deepEqual(c.correctiveAction, { owed: 3, done: 1, rate: 0.333 });
  assert.deepEqual(c.effectivenessCheck, { owed: 1, filed: 1, done: 0, rate: 1 });
  assert.equal(coverage([]).review.rate, null, 'nothing owed is not a zero');
});

await test('the outcome rollup carries the coverage', async () => {
  const { computeWorkspace } = await import('../lib/outcomes.js');
  const bd = { listAll: async () => [incident('bc-a')] };
  const out = await computeWorkspace({ bd, ws, checkouts: [{ dir: '/nonexistent-dir-for-test' }], gh: async () => null, now: NOW, store: false, skillCalls: [] });
  assert.equal(out.data.incidents.incidents, 1);
  assert.equal(out.data.incidents.review.owed, 1);
  assert.ok(out.data.incidents.definitions.review);
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
