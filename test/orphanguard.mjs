#!/usr/bin/env node
/**
 * lib/orphanguard.js — a stalled event loop is not a dead router. bc-s7nxp.
 *
 * The clock is pure, so every case here is a sequence of ticks at chosen times; no loop
 * is actually stalled. The last check pins the wiring in bin/beadcause.js, which a pure
 * test cannot reach.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { orphanClock } from '../lib/orphanguard.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORPHAN = 60000;
const TICK = 5000;

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}`);
    console.log(`      ${err.message.split('\n').join('\n      ')}`);
  }
}

/** Tick every `TICK` from `from` to `to` inclusive, returning the last answer. */
function run(clock, from, to) {
  let last = null;
  for (let t = from; t <= to; t += TICK) last = clock.tick(t);
  return last;
}

console.log('lib/orphanguard.js — only responsive time counts as router silence\n');

check('a router that keeps calling is never an orphan', () => {
  const c = orphanClock({ orphanMs: ORPHAN, intervalMs: TICK, now: 0 });
  for (let t = TICK; t <= 10 * ORPHAN; t += TICK) {
    if (t % 10000 === 0) c.heard(t);
    assert.equal(c.tick(t).orphaned, false, `at ${t}`);
  }
});

check('a router that went quiet on a free loop is caught at ORPHAN_MS', () => {
  const c = orphanClock({ orphanMs: ORPHAN, intervalMs: TICK, now: 0 });
  assert.equal(run(c, TICK, ORPHAN - TICK).orphaned, false, 'early');
  const at = c.tick(ORPHAN);
  assert.equal(at.orphaned, true, 'a minute of real silence is still an orphan');
  assert.equal(at.stalledMs, 0);
});

check('the bead: one 58s stall, then the queued heartbeat — no exit', () => {
  // What pid 82118 did at 11:21:09: contact, a tick, then the loop gone for 58s; the
  // first thing to run afterwards is the timer, before the heartbeats waiting in the socket.
  const c = orphanClock({ orphanMs: ORPHAN, intervalMs: TICK, now: 0 });
  c.heard(2000);
  c.tick(5000);
  const after = c.tick(5000 + 58000 + TICK);
  assert.equal(after.orphaned, false, 'the stall was ours, not the router going away');
  assert.ok(after.stalledMs >= 58000, `stalled ${after.stalledMs}`);
  c.heard(5000 + 58000 + TICK + 1); // the poll phase reads the queued heartbeat
  assert.equal(c.tick(5000 + 58000 + 2 * TICK).orphaned, false);
});

check('stalls far longer than ORPHAN_MS — the 265s ones — are still not silence', () => {
  const c = orphanClock({ orphanMs: ORPHAN, intervalMs: TICK, now: 0 });
  c.heard(0);
  assert.equal(c.tick(265000).orphaned, false);
});

check('a router that dies during a stall is caught a minute of free loop later', () => {
  const c = orphanClock({ orphanMs: ORPHAN, intervalMs: TICK, now: 0 });
  c.heard(0);
  const resumed = 120000;
  assert.equal(c.tick(resumed).orphaned, false, 'the stall itself is not evidence');
  // Nobody calls any more. The silence accrues from where the stall ended.
  assert.equal(run(c, resumed + TICK, resumed + ORPHAN - 2 * TICK).orphaned, false, 'not yet');
  assert.equal(run(c, resumed + ORPHAN - TICK, resumed + ORPHAN + TICK).orphaned, true, 'caught');
});

check('a timer that is merely a little late is not a stall', () => {
  const c = orphanClock({ orphanMs: ORPHAN, intervalMs: TICK, now: 0 });
  let t = 0;
  let last;
  for (let i = 0; i < 20; i++) {
    t += TICK + 900; // every tick 900ms late — a busy loop, not a stalled one
    last = c.tick(t);
    assert.equal(last.stalledMs, 0, `tick ${i}`);
  }
  assert.equal(last.orphaned, true, 'slow ticks still add up to real silence');
});

check('several stalls in a row never move contact into the future', () => {
  const c = orphanClock({ orphanMs: ORPHAN, intervalMs: TICK, now: 0 });
  c.heard(0);
  let t = 0;
  for (let i = 0; i < 5; i++) {
    t += 40000;
    const r = c.tick(t);
    assert.ok(r.silentMs >= 0, `silent ${r.silentMs} at ${t}`);
    assert.equal(r.orphaned, false);
  }
});

check('bin/beadcause.js feeds the clock and still exits 0', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bin', 'beadcause.js'), 'utf8');
  assert.match(src, /import \{ orphanClock \} from '\.\.\/lib\/orphanguard\.js'/);
  assert.match(src, /orphan\.heard\(\)/, 'router contact no longer feeds the clock');
  assert.match(src, /orphan\.tick\(\)/, 'the interval no longer asks the clock');
  assert.doesNotMatch(src, /Date\.now\(\) - lastContact/, 'the wall-clock check is back');
  const guard = src.indexOf('no router contact in');
  assert.match(src.slice(guard, guard + 400), /process\.exit\(0\)/);
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
