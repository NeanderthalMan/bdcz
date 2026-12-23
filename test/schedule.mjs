#!/usr/bin/env node
/**
 * The advocate's scheduling strategy, out of lib/advocate.js — bc-w3lpq.
 *
 *     node test/schedule.mjs
 *
 * What has to hold: the default strategy is exactly the arithmetic the daemon used to do
 * inline; the daemon really asks the strategy (so a config switch reaches it); a strategy
 * that answers outside its budget is refused; and the eval compares at least two
 * strategies through the same interface the daemon calls.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_STRATEGY,
  STRATEGIES,
  checkPick,
  compare,
  epicOf,
  perBead,
  perEpic,
  schedulerName,
  simulate,
  strategyFor,
} from '../lib/schedule.js';
import { DEFAULTS } from '../lib/advocateconfig.js';
import { runningForPick } from '../lib/ancestry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok   ${name}`);
    passed++;
  } catch (err) {
    console.log(`  FAIL ${name}\n       ${err.message.split('\n').join('\n       ')}`);
    failed++;
  }
}

const bead = (id, extra = {}) => ({ id, ...extra });
const plan = (id) => ({ id, planner: [{ id: `${id}.1` }] });
const ids = (xs) => xs.map((b) => b.id);

/** The block lib/advocate.js ran before bc-w3lpq, verbatim but for the names. */
function legacy(ready, effortFree, free, globalFree) {
  const wantsPlan = (b) => Array.isArray(b.planner);
  const readyPlans = ready.filter(wantsPlan);
  const readyWork = ready.filter((b) => !wantsPlan(b));
  const planSlots = Math.max(0, Math.min(effortFree, readyPlans.length));
  const workSlots = Math.max(0, Math.min(free, globalFree, readyWork.length));
  return [...readyPlans.slice(0, planSlots), ...readyWork.slice(0, workSlots)];
}

check('per-bead is the default, by name and by config', () => {
  assert.equal(DEFAULT_STRATEGY, 'per-bead');
  assert.equal(DEFAULTS.scheduler, 'per-bead');
  assert.equal(strategyFor(undefined).strategy, perBead);
  assert.equal(schedulerName({}, 'repo'), 'per-bead');
});

check('per-bead picks exactly what the inline arithmetic picked, across budgets', () => {
  const ready = [bead('a'), plan('p1'), bead('b'), bead('c'), plan('p2'), bead('d')];
  for (const effortFree of [-1, 0, 1, 2, 5]) {
    for (const free of [-2, 0, 1, 3, 9]) {
      for (const globalFree of [-1, 0, 2, 9]) {
        const got = checkPick(perBead, { ready, budget: { plan: effortFree, work: free, global: globalFree }, running: [] });
        assert.deepEqual(
          ids([...got.plans, ...got.work]),
          ids(legacy(ready, effortFree, free, globalFree)),
          `diverged at plan=${effortFree} work=${free} global=${globalFree}`
        );
      }
    }
  }
});

check('per-bead surveys only when nothing runs, the queue is clear, and propose is on', () => {
  assert.equal(perBead.surveyWhenIdle({ working: 0, quiet: false, propose: true }), true);
  assert.equal(perBead.surveyWhenIdle({ working: 1, quiet: false, propose: true }), false);
  assert.equal(perBead.surveyWhenIdle({ working: 0, quiet: true, propose: true }), false);
  assert.equal(perBead.surveyWhenIdle({ working: 0, quiet: false, propose: false }), false);
});

check('per-epic opens one coding window per epic, and none on an epic already running', () => {
  const ready = [bead('bc-e.1'), bead('bc-e.2'), bead('bc-f.1'), bead('bc-g', { parent: 'bc-e' }), bead('bc-h')];
  const budget = { plan: 0, work: 9, global: 9 };
  assert.deepEqual(ids(perEpic.pick({ ready, budget, running: [] }).work), ['bc-e.1', 'bc-f.1', 'bc-h']);
  const busy = perEpic.pick({ ready, budget, running: [{ id: 'bc-f.7', batch: [] }] });
  assert.deepEqual(ids(busy.work), ['bc-e.1', 'bc-h']);
  const capped = perEpic.pick({ ready, budget: { plan: 0, work: 9, global: 1 }, running: [] });
  assert.deepEqual(ids(capped.work), ['bc-e.1']);
});

check('per-epic, fed the daemon’s running list, sees a re-parented child’s epic as busy (bc-xl7n.383.1)', () => {
  // bc-zz was moved under bc-e.3 with `bd update --parent`: its id says nothing of bc-e.
  const parents = new Map([['bc-zz', 'bc-e.3'], ['bc-e.3', 'bc-e'], ['bc-e.3.1', 'bc-e.3']]);
  const ready = [bead('bc-e.4'), bead('bc-f.1')];
  const budget = { plan: 0, work: 9, global: 9 };
  const running = runningForPick([{ id: 'bc-zz', batch: [] }], parents);
  assert.deepEqual(running, [{ id: 'bc-zz', batch: [], parent: 'bc-e' }]);
  assert.deepEqual(ids(perEpic.pick({ ready, budget, running }).work), ['bc-f.1']);
  // Without the parent map the old answer comes back: bc-zz is its own epic.
  const blind = runningForPick([{ id: 'bc-zz', batch: [] }], null);
  assert.deepEqual(blind, [{ id: 'bc-zz', batch: [] }]);
  assert.deepEqual(ids(perEpic.pick({ ready, budget, running: blind }).work), ['bc-e.4', 'bc-f.1']);
  // A nested window resolves to the root, which is where a parentless ready sibling sits.
  const nested = runningForPick([{ id: 'bc-e.3.1' }], parents);
  assert.equal(nested[0].parent, 'bc-e');
  assert.deepEqual(ids(perEpic.pick({ ready: [bead('bc-e.3.2')], budget, running: nested }).work), []);
});

check('per-epic keys a window in a re-parented epic by that epic, not the map’s root (bc-xl7n.383.1 review c1)', () => {
  // bc-abc was itself moved under bc-big; its ready child bc-abc.2 is keyed bc-abc by id.
  const parents = new Map([['bc-abc.1', 'bc-abc'], ['bc-abc', 'bc-big']]);
  const budget = { plan: 0, work: 9, global: 9 };
  const running = runningForPick([{ id: 'bc-abc.1', batch: [] }], parents);
  assert.deepEqual(running, [{ id: 'bc-abc.1', batch: [], parent: 'bc-abc' }]);
  assert.deepEqual(ids(perEpic.pick({ ready: [bead('bc-abc.2'), bead('bc-f.1')], budget, running }).work), ['bc-f.1']);
});

check('per-epic keys a re-parented batch member by its parent-map epic (bc-xl7n.383.3)', () => {
  // A window on bc-h batches bc-h.1 and bc-qq; bc-qq was moved under bc-e.2 with
  // `bd update --parent`, so its dotted prefix (itself) says nothing of bc-e.
  const parents = new Map([['bc-h.1', 'bc-h'], ['bc-qq', 'bc-e.2'], ['bc-e.2', 'bc-e']]);
  const budget = { plan: 0, work: 9, global: 9 };
  const running = runningForPick([{ id: 'bc-h', batch: ['bc-h.1', 'bc-qq'] }], parents);
  assert.deepEqual(running, [{ id: 'bc-h', batch: ['bc-h.1', 'bc-qq'], batchParents: ['bc-h', 'bc-e'] }]);
  const ready = [bead('bc-e.4'), bead('bc-f.1')];
  assert.deepEqual(ids(perEpic.pick({ ready, budget, running }).work), ['bc-f.1']);
  // Without the map the member speaks only for itself, as before, and bc-e is free.
  const blind = runningForPick([{ id: 'bc-h', batch: ['bc-h.1', 'bc-qq'] }], null);
  assert.deepEqual(blind, [{ id: 'bc-h', batch: ['bc-h.1', 'bc-qq'] }]);
  assert.deepEqual(ids(perEpic.pick({ ready, budget, running: blind }).work), ['bc-e.4', 'bc-f.1']);
});

check('epicOf: parent, then dotted prefix, then the bead itself', () => {
  assert.equal(epicOf({ id: 'bc-x.1.2', parent: 'bc-x.1' }), 'bc-x.1');
  assert.equal(epicOf({ id: 'bc-x.3' }), 'bc-x');
  assert.equal(epicOf({ id: 'bc-x' }), 'bc-x');
});

check('the config chooses: global, overridden per workspace; unknown falls back and is named', () => {
  const cfg = { advocates: { scheduler: 'per-epic', perWorkspace: { solo: { scheduler: 'per-bead' } } } };
  assert.equal(strategyFor(schedulerName(cfg, 'busy')).strategy, perEpic);
  assert.equal(strategyFor(schedulerName(cfg, 'solo')).strategy, perBead);
  const r = strategyFor('round-robin');
  assert.equal(r.strategy, perBead);
  assert.equal(r.unknown, 'round-robin');
});

check('checkPick refuses a strategy that goes over budget, off the queue, or doubles up', () => {
  const ready = [bead('a'), bead('b'), plan('p')];
  const greedy = { name: 'greedy', pick: ({ ready: r }) => ({ plans: [], work: r.filter((b) => !b.planner) }) };
  assert.throws(() => checkPick(greedy, { ready, budget: { plan: 1, work: 1, global: 9 } }), /over a budget of 1/);
  const stray = { name: 'stray', pick: () => ({ plans: [], work: [bead('zzz')] }) };
  assert.throws(() => checkPick(stray, { ready, budget: { plan: 1, work: 3, global: 3 } }), /not in the ready queue/);
  const twice = { name: 'twice', pick: ({ ready: r }) => ({ plans: [], work: [r[0], r[0]] }) };
  assert.throws(() => checkPick(twice, { ready, budget: { plan: 1, work: 3, global: 3 } }), /same bead twice/);
  const planners = { name: 'planners', pick: ({ ready: r }) => ({ plans: r.filter((b) => b.planner), work: [] }) };
  assert.throws(() => checkPick(planners, { ready, budget: { plan: 0, work: 3, global: 3 } }), /planners over a budget/);
});

check('the daemon asks the strategy instead of doing the arithmetic itself', () => {
  const daemon = fs.readFileSync(path.join(ROOT, 'lib', 'advocate.js'), 'utf8');
  assert.match(daemon, /from '\.\/schedule\.js'/);
  assert.match(daemon, /checkPick\(a\.scheduler, \{/);
  assert.match(daemon, /a\.scheduler\.surveyWhenIdle\(/);
  assert.match(daemon, /for \(const bead of \[\.\.\.picked\.plans, \.\.\.picked\.work\]\)/);
  assert.ok(!/readyWork\.slice\(0, workSlots\)/.test(daemon), 'the inline rationing is back in lib/advocate.js');
  assert.ok(!/!a\.workers\.length && !quiet && o\.propose/.test(daemon), 'the inline survey condition is back');
});

check('the simulator counts collisions; per-epic trades wall-clock for none', () => {
  const shared = [1, 2, 3].map((n) => ({ id: `bc-e.${n}`, minutes: 10, files: ['f'] }));
  const opts = { maxWorkers: 3, overhead: 0, collisionMinutes: 10 };
  const wide = simulate(perBead, shared, opts);
  const narrow = simulate(perEpic, shared, opts);
  // All three at once: the second and third each collide and pay 10 minutes of rework.
  assert.deepEqual([wide.minutes, wide.sessions, wide.collisions, wide.peak], [20, 3, 2, 3]);
  // One at a time: no collisions, and three times the wall-clock of one bead.
  assert.deepEqual([narrow.minutes, narrow.sessions, narrow.collisions, narrow.peak], [30, 3, 0, 1]);
});

check('needs are respected: a bead waits for what it depends on', () => {
  const beads = [{ id: 'b', minutes: 5, needs: ['a'] }, { id: 'a', minutes: 5 }];
  const r = simulate(perBead, beads, { maxWorkers: 2, overhead: 0 });
  assert.equal(r.minutes, 10);
  assert.equal(r.peak, 1);
});

check('compare runs every registered strategy, and there are at least two', () => {
  assert.ok(Object.keys(STRATEGIES).length >= 2);
  assert.equal(compare([{ id: 'x', minutes: 1 }]).length, Object.keys(STRATEGIES).length);
});

const evalMod = await import('../evals/scheduling/strategies.mjs');
const report = await evalMod.run().catch((err) => err);
check('evals/scheduling/strategies.mjs runs free and names every strategy in every scenario', () => {
  assert.equal(evalMod.meta.tag, 'free');
  assert.ok(typeof report === 'string', `the eval threw: ${report?.message}`);
  for (const name of Object.keys(STRATEGIES)) {
    const rows = report.split('\n').filter((l) => l.trim().startsWith(`${name} `));
    assert.equal(rows.length, evalMod.SCENARIOS.length, name);
  }
});

console.log(`\n${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
