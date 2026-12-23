#!/usr/bin/env node
/**
 * lib/withheld.js — the report for an advocate that launches nothing because every ready
 * bead is withheld (bc-ip8t0.89).
 *
 *     node test/withheld.mjs
 *
 * The incident this exists for: Delmar's advocate opened nothing for 39 hours while its
 * note repeated the same holds every tick, and the stall detector stayed quiet because an
 * empty queue is quiet by request to it. These checks drive `sweepWithheld` with a fixture
 * advocate and a fake clock, as the daemon would tick it, and count what reaches the
 * tracker. They hold the acceptance: exactly one report a day, each reason named with its
 * count; nothing while paused, in quiet hours, draining or under maintenance (all of which
 * reach the sweep as `dispatching: false`); nothing when no rule is holding beads; and the
 * card closes itself when the advocate launches again. The stall detector's own suite
 * (test/stalled.mjs) is untouched by this change and is the proof it still behaves.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupTmp } from './helpers/tmp.mjs';
import {
  beadVerdict,
  readSummaries,
  reasonFor,
  reportLine,
  SUMMARY_HEARTBEAT_MS,
  SUMMARY_STALE_MS,
  summaryAge,
  summaryDue,
  summaryOf,
  sweepWithheld,
  withheldCounts,
  withheldTotal,
  WITHHELD_LABEL,
  writeSummaries,
} from '../lib/withheld.js';

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`);
  }
}

const ids = (p, n) => Array.from({ length: n }, (_, i) => ({ id: `${p}-${i}`, why: `held ${p}` }));
/** Delmar's shape on the day: 112 under no epic, 16 without acceptance, 13 on children. */
const delmar = () => ({
  heldByNoRoot: ids('nr', 112),
  heldByAcceptance: ids('ac', 16),
  heldByChildren: ids('ch', 13),
});

function fakeTracker() {
  const t = { filed: [], comments: [], updates: [], closed: [], status: new Map() };
  t.adapters = {
    status: async (id) => t.status.get(id) ?? null,
    file: async (issue) => {
      const id = `dv-card${t.filed.length + 1}`;
      t.filed.push({ id, ...issue });
      t.status.set(id, 'open');
      return id;
    },
    update: async (id, fields) => t.updates.push({ id, fields }),
    comment: async (id, text) => t.comments.push({ id, text }),
    close: async (id, reason) => {
      t.closed.push({ id, reason });
      t.status.set(id, 'closed');
    },
  };
  t.reports = () => t.filed.length + t.comments.length;
  return t;
}

const T0 = Date.parse('2026-12-19T22:01:00Z');
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/** Tick every five minutes from `from` to `to`, carrying the record as the daemon does. */
async function run(t, { from, to, record = null, step = 5 * MIN, spec = {} }) {
  let rec = record;
  const acts = [];
  for (let now = from; now <= to; now += step) {
    const s = typeof spec === 'function' ? spec(now) : spec;
    const res = await sweepWithheld(
      {
        workspace: 'delmar',
        dispatching: true,
        queue: 0,
        held: delmar(),
        lastLaunchAt: new Date(T0).toISOString(),
        record: rec,
        hours: 12,
        floor: 3,
        now,
        ...s,
      },
      t.adapters
    );
    rec = res.record;
    acts.push(res.act);
  }
  return { record: rec, acts };
}

console.log('withheld report');

await check('counts name each reason in order, with its fix', () => {
  const c = withheldCounts(delmar());
  assert.deepEqual(
    c.map((x) => [x.key, x.count]),
    [
      ['heldByNoRoot', 112],
      ['heldByAcceptance', 16],
      ['heldByChildren', 13],
    ]
  );
  const line = reportLine('delmar', 39.4, c);
  assert.equal(
    line,
    'delmar: no launch in 39h. 112 not under an epic (adopt under an epic or close), ' +
      '16 need acceptance (answer the acceptance card), 13 waiting on children (finish or close the children).'
  );
});

await check('nothing before the threshold', async () => {
  const t = fakeTracker();
  await run(t, { from: T0, to: T0 + 11 * HOUR });
  assert.equal(t.reports(), 0);
});

await check('exactly one report per day over 39 hours, and it names every reason with its count', async () => {
  const t = fakeTracker();
  await run(t, { from: T0, to: T0 + 39 * HOUR });
  // 12h: filed. 36h: the next day's line goes on the same card. Nothing else.
  assert.equal(t.filed.length, 1, 'one card');
  assert.equal(t.comments.length, 1, 'one more report, a day after the first');
  const card = t.filed[0];
  assert.ok(card.labels.includes('human') && card.labels.includes('card') && card.labels.includes(WITHHELD_LABEL));
  assert.equal(card.priority, 2, 'not a P0');
  for (const s of ['112 not under an epic', '16 need acceptance', '13 waiting on children']) {
    assert.ok(card.body.includes(s), `card body names "${s}"`);
    assert.ok(t.comments[0].text.includes(s), `day-two line names "${s}"`);
  }
  assert.match(card.body, /delmar: no launch in 12h\./);
  assert.match(t.comments[0].text, /delmar: no launch in 36h\./);
  assert.match(card.body, /```decision/);
});

await check('a closed card is not refiled the same day, and is refiled the next', async () => {
  const t = fakeTracker();
  let { record } = await run(t, { from: T0, to: T0 + 13 * HOUR });
  assert.equal(t.filed.length, 1);
  t.status.set(t.filed[0].id, 'closed'); // answered "Seen"
  ({ record } = await run(t, { from: T0 + 13 * HOUR + 5 * MIN, to: T0 + 30 * HOUR, record }));
  assert.equal(t.filed.length, 1, 'still one until a day has passed');
  await run(t, { from: T0 + 30 * HOUR + 5 * MIN, to: T0 + 37 * HOUR, record });
  assert.equal(t.filed.length, 2, 'a second card the next day');
});

for (const [why, spec] of [
  ['paused', { dispatching: false }],
  ['in quiet hours', { dispatching: false }],
  ['draining', { dispatching: false }],
  ['under maintenance', { dispatching: false }],
]) {
  await check(`no report while ${why}, and those hours do not count`, async () => {
    const t = fakeTracker();
    await run(t, { from: T0, to: T0 + 48 * HOUR, spec });
    assert.equal(t.reports(), 0);
  });
}

await check('quiet hours freeze the clock rather than reset it: 12 free hours are needed', async () => {
  const t = fakeTracker();
  // Quiet for 10h of every day (22:00-08:00 UTC from T0): free hours accrue only by day.
  const quiet = (now) => ({ dispatching: ((now - T0) % (24 * HOUR)) >= 10 * HOUR });
  // Hour 22 is the 12th free hour: wall time alone would have reported at hour 12.
  await run(t, { from: T0, to: T0 + 13 * HOUR, spec: quiet });
  assert.equal(t.reports(), 0, 'three free hours by hour 13');
  const t2 = fakeTracker();
  await run(t2, { from: T0, to: T0 + 21 * HOUR, spec: quiet });
  assert.equal(t2.reports(), 0, 'eleven free hours by hour 21');
  const t3 = fakeTracker();
  await run(t3, { from: T0, to: T0 + 23 * HOUR, spec: quiet });
  assert.equal(t3.reports(), 1, 'twelve free hours by hour 22');
});

await check('no report when nothing is withheld, or fewer than the floor', async () => {
  const t = fakeTracker();
  await run(t, { from: T0, to: T0 + 30 * HOUR, spec: { held: {} } });
  await run(t, { from: T0, to: T0 + 30 * HOUR, spec: { held: { heldByNoRoot: ids('nr', 2) } } });
  assert.equal(t.reports(), 0);
});

await check('holds nobody can clear are named on the line but not counted toward the floor', () => {
  const c = withheldCounts({ heldByNoRoot: ids('nr', 2), heldByLive: ids('lv', 3), heldByOwed: ids('ow', 1) });
  assert.equal(withheldTotal(c), 2, 'only the two under no epic count');
  assert.equal(
    reportLine('delmar', 13, c),
    'delmar: no launch in 13h. 2 not under an epic (adopt under an epic or close). ' +
      'Also held, clearing on their own: 3 with a session already open, 1 merged, close retrying.'
  );
});

await check('a workspace whose ready beads all have live sessions raises no card', async () => {
  const t = fakeTracker();
  await run(t, { from: T0, to: T0 + 30 * HOUR, spec: { held: { heldByLive: ids('lv', 3) } } });
  await run(t, {
    from: T0,
    to: T0 + 30 * HOUR,
    spec: { held: { heldByLive: ids('lv', 3), heldByLease: ids('ls', 2), heldByClaim: ids('cl', 2), heldByOwed: ids('ow', 2) } },
  });
  assert.equal(t.reports(), 0);
});

await check('a card already open closes once only self-clearing holds are left', async () => {
  const t = fakeTracker();
  let { record } = await run(t, { from: T0, to: T0 + 13 * HOUR });
  assert.equal(t.filed.length, 1);
  ({ record } = await run(t, { from: T0 + 13 * HOUR + 5 * MIN, to: T0 + 14 * HOUR, record, spec: { held: { heldByLive: ids('lv', 5) } } }));
  assert.equal(t.closed.length, 1);
  assert.equal(record.id, null);
});

await check('no report while the queue has work (that is the stall detector\'s)', async () => {
  const t = fakeTracker();
  await run(t, { from: T0, to: T0 + 30 * HOUR, spec: { queue: 4 } });
  assert.equal(t.reports(), 0);
});

await check('capacity holds are not counted', async () => {
  const t = fakeTracker();
  await run(t, { from: T0, to: T0 + 30 * HOUR, spec: { held: { heldByDept: ids('d', 50), heldBySurface: ids('s', 5) } } });
  assert.equal(t.reports(), 0);
});

await check('a launch closes the open card and restarts the clock', async () => {
  const t = fakeTracker();
  let { record } = await run(t, { from: T0, to: T0 + 13 * HOUR });
  assert.equal(t.filed.length, 1);
  const later = new Date(T0 + 14 * HOUR).toISOString();
  ({ record } = await run(t, { from: T0 + 14 * HOUR, to: T0 + 20 * HOUR, record, spec: { lastLaunchAt: later } }));
  assert.equal(t.closed.length, 1);
  assert.equal(t.closed[0].id, t.filed[0].id);
  assert.equal(record.id, null);
  assert.equal(t.filed.length, 1, 'no new card six hours after a launch');
});

await check('a tick whose survey failed neither resets the clock nor closes the card', async () => {
  // A survey that threw partway: some heldBy lists emptied, the rest stale. Read as a
  // total it is under the floor, which without `blind` closes the card (bc-ip8t0.90.4).
  const halfEmptied = () => ({ heldByNoRoot: [], heldByAcceptance: ids('ac', 2), heldByChildren: [] });
  const t = fakeTracker();
  let { record } = await run(t, { from: T0, to: T0 + 13 * HOUR });
  assert.equal(t.filed.length, 1);
  const before = { ...record };
  const res = await sweepWithheld(
    { workspace: 'delmar', dispatching: true, queue: 0, held: halfEmptied(), lastLaunchAt: new Date(T0).toISOString(), record, blind: true, hours: 12, floor: 3, now: T0 + 13 * HOUR + 5 * MIN },
    t.adapters
  );
  assert.equal(res.act, 'blind');
  assert.deepEqual(res.record, before, 'the record is untouched');
  assert.equal(t.closed.length, 0, 'the open card stays open');
  // The next good tick picks up where the clock was, and the card gets its next day's line.
  ({ record } = await run(t, { from: T0 + 13 * HOUR + 10 * MIN, to: T0 + 37 * HOUR, record: res.record }));
  assert.equal(t.closed.length, 0);
  assert.equal(t.filed.length, 1, 'still one card');
  assert.equal(t.comments.length, 1, 'the next day reports on the same card');
  // The control: the same half-emptied lists on a tick that was not blind do close it.
  const u = fakeTracker();
  ({ record } = await run(u, { from: T0, to: T0 + 13 * HOUR }));
  const seen = await sweepWithheld(
    { workspace: 'delmar', dispatching: true, queue: 0, held: halfEmptied(), lastLaunchAt: new Date(T0).toISOString(), record, hours: 12, floor: 3, now: T0 + 13 * HOUR + 5 * MIN },
    u.adapters
  );
  assert.equal(seen.act, 'close');
});

await check('zero hours switches it off', async () => {
  const t = fakeTracker();
  await run(t, { from: T0, to: T0 + 48 * HOUR, spec: { hours: 0 } });
  assert.equal(t.reports(), 0);
});

console.log('summary');

await check('summaryOf records the queue, counts and each bead\'s reason', () => {
  const a = { ...delmar(), heldByDept: [{ id: 'dv-d', why: 'dept full' }], queue: [{ id: 'dv-q' }], lastLaunchAt: null };
  const s = summaryOf(a, { workspace: 'delmar', note: 'nothing ready', at: '2026-12-21T13:00:00Z' });
  assert.deepEqual(s.queue, ['dv-q']);
  assert.deepEqual(s.counts, { heldByNoRoot: 112, heldByAcceptance: 16, heldByChildren: 13 });
  assert.equal(s.beads['ac-3'].reason, 'heldByAcceptance');
  assert.equal(beadVerdict(s, 'dv-q').state, 'queued');
  assert.equal(beadVerdict(s, 'nr-0').says, 'not under an epic');
  assert.equal(beadVerdict(s, 'dv-d').state, 'withheld', 'a capacity hold is still explained for one bead');
  assert.equal(beadVerdict(s, 'dv-none').state, 'absent');
  assert.equal(reasonFor(a, 'ch-1').key, 'heldByChildren');
});

await check('a held or retired bead still in the queue is not called queued (bc-ip8t0.90.3)', () => {
  // The advocate's shape: heldByDept is worked out after the survey, and a bead at the
  // attempt cap is never dropped from a.queue, so both beads are in the queue as well.
  const a = {
    queue: [{ id: 'dv-d' }, { id: 'dv-gone' }, { id: 'dv-q' }],
    heldByDept: [{ id: 'dv-d', why: 'dept full' }],
  };
  const retired = [{ id: 'dv-gone', title: 't', attempts: 3, claimed: false, why: '3 window(s) ended without delivering' }];
  const s = summaryOf(a, { workspace: 'delmar', givenUp: retired });
  assert.deepEqual(s.queue, ['dv-d', 'dv-gone', 'dv-q']);
  assert.deepEqual(s.givenUp, { 'dv-gone': { attempts: 3, why: '3 window(s) ended without delivering' } });
  const d = beadVerdict(s, 'dv-d');
  assert.equal(d.state, 'withheld');
  assert.equal(d.says, 'its department is at its window count');
  assert.equal(d.why, 'dept full');
  const g = beadVerdict(s, 'dv-gone');
  assert.equal(g.state, 'given-up');
  assert.match(g.says, /attempt cap after 3 window/);
  assert.match(g.fix, /Forget attempts/);
  assert.equal(beadVerdict(s, 'dv-q').says, 'queued, 3 of 3', 'its place still counts the beads ahead of it');
  assert.deepEqual(summaryOf(a, { workspace: 'delmar' }).givenUp, {}, 'no list passed is an empty map');
});

await check('summaries round-trip through the file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-withheld-'));
  const file = path.join(tmp, 'withheld.json');
  assert.deepEqual(readSummaries(file), {});
  assert.ok(writeSummaries({ delmar: { workspace: 'delmar', note: 'x' } }, file));
  assert.equal(readSummaries(file).delmar.note, 'x');
  await cleanupTmp(tmp);
});

console.log('heartbeat (bc-ip8t0.90.1)');

await check('an unchanged summary is still rewritten once a heartbeat, never every tick', () => {
  const t0 = Date.parse('2026-12-21T13:00:00Z');
  assert.equal(summaryDue({ shape: 'a', lastShape: '', lastWriteMs: 0, nowMs: t0 }), true, 'first tick writes');
  assert.equal(summaryDue({ shape: 'a', lastShape: 'a', lastWriteMs: t0, nowMs: t0 + 30_000 }), false, 'a 30s tick with nothing new does not');
  assert.equal(summaryDue({ shape: 'a', lastShape: 'a', lastWriteMs: t0, nowMs: t0 + SUMMARY_HEARTBEAT_MS }), true, 'the heartbeat does');
  assert.equal(summaryDue({ shape: 'b', lastShape: 'a', lastWriteMs: t0, nowMs: t0 + 30_000 }), true, 'a change writes at once');
});

await check('39 hours of one repeated note never reads as stale; ticks that stop do', async () => {
  // The incident this came from: an advocate saying the same thing every 30s for 39 hours.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-withheld-hb-'));
  const file = path.join(tmp, 'withheld.json');
  const t0 = Date.parse('2026-12-19T22:00:00Z');
  let lastShape = '';
  let lastWriteMs = 0;
  let writes = 0;
  const tick = 30_000;
  for (let now = t0; now <= t0 + 39 * 3600_000; now += tick) {
    // Read as b7e-withheld would, just before this tick writes.
    if (lastWriteMs) assert.equal(summaryAge(readSummaries(file).delmar, now).stale, false, `stale at +${(now - t0) / 60000} min`);
    const shape = 'same note';
    if (summaryDue({ shape, lastShape, lastWriteMs, nowMs: now })) {
      assert.ok(writeSummaries({ delmar: { workspace: 'delmar', at: new Date(now).toISOString(), note: shape } }, file));
      lastShape = shape;
      lastWriteMs = now;
      writes += 1;
    }
  }
  assert.ok(writes < (39 * 3600_000) / tick / 5, `${writes} writes is close to one a tick`);
  const last = readSummaries(file).delmar;
  assert.equal(summaryAge(last, lastWriteMs + SUMMARY_STALE_MS).stale, false, 'right at the line is not yet stale');
  const dead = summaryAge(last, lastWriteMs + SUMMARY_STALE_MS + 60_000);
  assert.equal(dead.stale, true, 'a daemon that stopped ticking is called stale');
  assert.equal(dead.ageMin, 11);
  assert.deepEqual(summaryAge({ at: 'nonsense' }), { ageMin: null, stale: false });
  await cleanupTmp(tmp);
});

console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
