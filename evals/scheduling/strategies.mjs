/**
 * Scheduling strategies, side by side — bc-w3lpq.
 *
 * lib/schedule.js holds the advocate's "what runs next, and how many at once" decision
 * behind a two-function interface, so a strategy can be swapped by config. This is the
 * half that says whether swapping is worth it: every registered strategy drains the same
 * simulated queues through the same `pick` the daemon calls, and the table shows how long
 * each took, how many windows it opened and how often two open windows shared files.
 *
 *     npm run evals -- --only scheduling/
 *
 * Free tier: no model, no tokens. The numbers come from a model of the trade (overhead per
 * session, a rework cost on a file collision), not from measuring real windows. They show
 * which way a strategy leans and by roughly how much, under the assumptions written down
 * below. A strategy added to `STRATEGIES` shows up here with no edit to this file.
 *
 * **What per-bead here is not (bc-xl7n.383.2).** `perBead` in lib/schedule.js is only the
 * final pick. Before it, the daemon's `candidates` filters the queue, and two of those
 * filters change what happens to an epic's siblings. `batchesFor` (lib/advocate.js) folds
 * up to `maxBatchBeads` (5) ready children into one window when their epic row is itself
 * ready, is an effort or a typed epic, has at least `minBatchBeads` (2) of them ready, and
 * has no open child the queue cannot see. `heldByChildren` holds a parent behind its ready
 * children and holds any bead under a live window. The simulator models neither: its
 * fixtures have no epic row, so per-bead gets one window per sibling. That is what the
 * daemon really does when the epic row is not ready or not batchable (it is claimed,
 * below the floor, a plain-task parent such as a review follow-up, or has a child the
 * queue cannot see). When the epic does batch, the real per-bead path already runs
 * those siblings in one window, so the per-bead collisions shown for epic scenarios are
 * an upper bound and not the typical case. The scenario notes say this where it applies.
 *
 * It fails only if a strategy breaks the contract (`checkPick` throws) or cannot drain a
 * queue at all. Which strategy "wins" is for the reader to decide, so it is not asserted.
 */
import path from 'node:path';
import { ROOT } from '../helpers.mjs';

export const meta = {
  tag: 'free',
  title: 'every scheduling strategy drains the same queues; their cost compared',
  cost: 'nothing — a deterministic simulation, no model is run',
};

/**
 * Three queues, each the shape of a real day here. Minutes are a session's work; `files`
 * is what it edits, which is all a collision is measured on.
 */
export const SCENARIOS = [
  {
    name: 'one epic, siblings sharing a file',
    note:
      'the case per-epic is for: five children of one effort all editing lib/advocate.js. ' +
      'Per-bead here ignores the daemon’s epic batching, so it overstates per-bead’s collisions: ' +
      'with the epic itself ready the real daemon batches all five into one window',
    beads: [1, 2, 3, 4, 5].map((n) => ({ id: `bc-ep.${n}`, minutes: 30, files: ['lib/advocate.js', `test/ep${n}.mjs`] })),
  },
  {
    name: 'unrelated leaves',
    note: 'the case per-bead is for: five top-level beads touching different files',
    beads: [1, 2, 3, 4, 5].map((n) => ({ id: `bc-leaf${n}`, minutes: 30, files: [`lib/leaf${n}.js`] })),
  },
  {
    name: 'two epics and strays',
    note:
      'a mixed day: two efforts of three with overlapping siblings, plus two unrelated beads. ' +
      'As above, per-bead ignores epic batching, so its collisions are the worst case (epic rows not ready or not batchable)',
    beads: [
      ...[1, 2, 3].map((n) => ({ id: `bc-a.${n}`, minutes: 25, files: ['lib/server.js'] })),
      ...[1, 2, 3].map((n) => ({ id: `bc-b.${n}`, minutes: 40, files: [`public/b${n}.js`, 'public/app.css'] })),
      { id: 'bc-x', minutes: 20, files: ['bin/x.js'] },
      { id: 'bc-y', minutes: 50, files: ['lib/y.js'] },
    ],
  },
];

export const OPTIONS = { maxWorkers: 3, overhead: 5, collisionMinutes: 15 };

export async function run() {
  const { compare, STRATEGIES } = await import(path.join(ROOT, 'lib', 'schedule.js'));
  const names = Object.keys(STRATEGIES);
  if (names.length < 2) throw new Error(`only ${names.length} strategy registered — nothing to compare`);
  const lines = [
    `maxWorkers ${OPTIONS.maxWorkers} · ${OPTIONS.overhead} min overhead per window · ${OPTIONS.collisionMinutes} min rework per collision`,
  ];
  const col = (v, w) => String(v).padStart(w);
  for (const sc of SCENARIOS) {
    lines.push('', `${sc.name} — ${sc.note}`);
    lines.push('  strategy     minutes  windows  collisions  window-minutes  peak');
    for (const r of compare(sc.beads, OPTIONS)) {
      lines.push(
        `  ${r.strategy.padEnd(11)}  ${col(r.minutes, 7)}  ${col(r.sessions, 7)}  ${col(r.collisions, 10)}  ${col(r.windowMinutes, 14)}  ${col(r.peak, 4)}`
      );
    }
  }
  return lines.join('\n');
}
