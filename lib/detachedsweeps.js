// The daemon's self-clocked sweeps — the ones lib/server.js builds once, hangs on the app
// and kicks from every poll cycle without awaiting, because each keeps its own clock and
// its own latch and decides for itself whether this beat is the one that does any work.
//
// HOW TO ADD ONE (bc-xl7n.268). This file exists because every one of these used to cost
// four lines in lib/server.js — an import, a `const x = createX(...)`, a name on the app
// it returns and a try/catch in the poll cycle — and every new one put all four at the
// same four tails, so any two branches that each added a sweep conflicted in four places.
// Now a new sweep is one import line and one entry below, and lib/server.js is not edited:
//   - the import goes in its sorted place (by path), one statement per line;
//   - the entry goes in its sorted place (by `key`) in SWEEPS — never at the end because
//     it is the newest. Two branches adding different sweeps then insert at different
//     points and merge cleanly.
//   - `create` is called with DEPS (below) as its single argument. Add a dependency to
//     DEPS's list rather than wrapping a creator in a closure, so an entry stays one line.
//   - `label` is what `sweepFailed` reports, and test/crash.mjs lists every label in its
//     sorted roster — add yours there too, in order.
// The sweeps run in SWEEPS's order, but none is awaited, so the order carries no meaning.
// A sweep that has to be awaited, or that the rest of the cycle waits on, does not belong
// here: it goes in the poll cycle (lib/poller.js) where its position is the point.
import { createBgStop } from './bgstop.js';
import { createIncidentSweep } from './incidentsweep.js';
import { createOutcomes } from './outcomes.js';
import { createCallPush } from './skillretire.js';
import { createStoreSync } from './storesync.js';

/**
 * What every creator below is handed, as one object. Each destructures what it needs and
 * ignores the rest. Kept sorted so adding a dependency is a one-line insertion too.
 *
 *   bd          — the tracker adapter
 *   cfg         — the daemon's config
 *   checkoutsOf — lib/skills.js's (ws) => [checkout dirs]
 *   closingOf   — (workspace name) => bead ids on the owed-close ledger
 *   observing   — true on a daemon that reads but never writes (OBSERVING in lib/server.js)
 */
export const DEPS = Object.freeze([
  'bd',
  'cfg',
  'checkoutsOf',
  'closingOf',
  'observing',
]);

/**
 * One per line, sorted by `key`. `key` is the name the instance has on the app
 * (`app.callPush`); `tag` is its log prefix; `label` is what `sweepFailed` reports.
 *
 *   bgStop        — bc-4ictp. `claude stop` on a background session (`claude --bg`) left
 *                   waiting on input past `advocates.stopIdleBackgroundHours` (default 24).
 *                   Half-hourly. The conversation is kept; `claude attach <id>` resumes it.
 *   callPush      — bc-ip8t0.42. This host's skill-call log, pushed to every daemon
 *                   `remoteWorkspaces` names, so the one that files retirement beads reads
 *                   every host's calls. Every half hour; two HTTP calls per remote daemon.
 *   incidentSweep — bc-ip8t0.18. Files the post-incident reviews and corrective actions
 *                   incidents owe, on its own hourly clock per workspace. `closingOf` is
 *                   why it is there: an incident whose merged fix is held by the close
 *                   gate still gets its review filed.
 *   outcomes      — bc-ip8t0.3. The weekly outcome rollup, stored as a ref per workspace;
 *                   recomputed once six hours old. An observing daemon never writes one.
 *   storeSync     — bc-ip8t0.35. The learning stores, replicated through the tailnet hub.
 *                   Off until `stores.hub` is set; cl- workspaces never leave this host.
 */
export const SWEEPS = Object.freeze([
  { key: 'bgStop', create: createBgStop, tag: 'bg-stop', label: 'the idle background-session stop' },
  { key: 'callPush', create: createCallPush, tag: 'skill-calls', label: 'the skill-call push' },
  { key: 'incidentSweep', create: createIncidentSweep, tag: 'incidents', label: 'the incident follow-up sweep' },
  { key: 'outcomes', create: createOutcomes, tag: 'outcomes', label: 'the outcome rollup sweep' },
  { key: 'storeSync', create: createStoreSync, tag: 'stores', label: 'the learning-store sync' },
]);

/**
 * Build every sweep. Returns `{ [key]: instance }`, which lib/server.js spreads onto the
 * app it returns.
 */
export function createDetachedSweeps(deps, sweeps = SWEEPS) {
  const missing = DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`createDetachedSweeps: missing ${missing.join(', ')}`);
  const given = Object.fromEntries(DEPS.map((k) => [k, deps[k]]));
  return Object.fromEntries(sweeps.map((s) => [s.key, s.create({ ...given })]));
}

/**
 * Kick each sweep on `app`, not awaited. A sweep the app does not have (a test's app, a
 * partial one) is skipped. A synchronous throw out of one is reported through
 * `sweepFailed` and does not stop the rest — the same per-sweep try/catch the poll cycle
 * gave each of them when they were written out there one by one.
 */
export function kickDetachedSweeps(app, sweepFailed, sweeps = SWEEPS) {
  for (const s of sweeps) {
    try {
      app?.[s.key]?.sweep?.();
    } catch (err) {
      console.error(`[${s.tag}] sweep failed:`, err.message);
      sweepFailed(s.label, err);
    }
  }
}
