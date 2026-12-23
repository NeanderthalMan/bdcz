/**
 * What runs next, and how many at once — the advocate's scheduling strategy, on its own.
 *
 * lib/advocate.js does everything around this decision: it surveys the tracker, filters
 * the queue down to what may be worked (`candidates`), counts the budgets it has to spend
 * (`free`, `globalFree`, `effortFree`) and opens the windows. What it no longer does is
 * decide, given that queue and those budgets, *which* beads get a window this tick and
 * whether an empty queue is the moment to run the survey agent. That decision lives here,
 * behind a strategy of two functions, so it can be swapped without editing a 10k-line
 * file and compared before anyone does (bc-w3lpq).
 *
 * The reason to want that is Ramp's argument (glass.ramp.com, 2026-12-09): orchestration
 * schemes are the harness bets a stronger model is most likely to make obsolete, so they
 * should be measurable and replaceable rather than load-bearing prose in the daemon.
 *
 * ## The interface
 *
 *     strategy.pick({ ready, budget, running }) → { plans: bead[], work: bead[] }
 *     strategy.surveyWhenIdle({ working, quiet, propose }) → boolean
 *
 * - `ready` is `candidates(a)`: ordered, already filtered, every bead a window may open on.
 * - `budget` is `{ plan, work, global }` — EffortAdvocate slots against
 *   `maxEffortAdvocates`, coding slots against this repo's `maxWorkers`, and coding slots
 *   against `globalMaxWorkers`. The planning budget is deliberately never bounded by the
 *   global one (test/advocateroster.mjs holds that), and a strategy must keep it so.
 * - `running` is the coding windows this advocate already has open (`{ id, batch }`, plus
 *   `parent` and `batchParents` where `runningForPick` resolved them through the parent map).
 * - `pick` returns planners first, then coders; the advocate launches them in that order.
 * - `surveyWhenIdle` is asked only when the queue is empty **and clear** — the daemon
 *   never surveys over holds, whatever a strategy says, because the survey's brief
 *   promises nothing was held back (test/surveybrief.mjs). `quiet` is therefore always
 *   false from the daemon; it is in the signature so a strategy states the rule rather
 *   than inheriting it silently. `propose` is the config switch.
 *
 * A strategy may return fewer beads than the budget allows. It must never return more, and
 * never a bead that is not in `ready` — `checkPick` enforces both, so a broken strategy is
 * a refused tick rather than a Mac full of windows.
 *
 * ## Choosing one
 *
 * `advocates.scheduler` in the config, overridable per workspace under
 * `advocates.perWorkspace.<name>.scheduler`. Unset is `per-bead`, which is exactly what
 * the daemon did before this module existed. An unknown name falls back to `per-bead`
 * and says so, rather than stopping a repo's advocate over a typo.
 *
 * ## Comparing them
 *
 * `simulate` runs any strategy over a fixture queue with fake session lengths, through
 * this same interface, and counts what a person would want to know: how long the queue
 * took to drain, how many windows it cost, and how often two concurrent windows were on
 * the same files. evals/scheduling/strategies.mjs runs it for every registered strategy
 * (free tier — no model), so `npm run evals -- --only scheduling/` is the A/B.
 */

/**
 * Which epic a bead belongs to, for strategies that ration by epic. The tracker parent
 * where the row has one, else the dotted-id prefix (`bc-ab12.3` → `bc-ab12`), else the
 * bead itself — a top-level bead is its own unit.
 */
export function epicOf(bead) {
  if (!bead) return null;
  if (bead.parent) return String(bead.parent);
  const id = String(bead.id);
  const dot = id.indexOf('.');
  return dot > 0 ? id.slice(0, dot) : id;
}

const wantsPlan = (b) => Array.isArray(b.planner);

/**
 * Today's behaviour, unchanged: one window per ready bead, planners rationed against the
 * EffortAdvocate budget, coders against the lesser of this repo's and the global one, in
 * the queue's own order. Survey when nothing is running and the queue is clear rather
 * than held.
 */
export const perBead = {
  name: 'per-bead',
  describe: 'one window per ready bead, up to maxWorkers (the daemon’s behaviour before bc-w3lpq)',
  pick({ ready, budget }) {
    const readyPlans = ready.filter(wantsPlan);
    const readyWork = ready.filter((b) => !wantsPlan(b));
    const planSlots = Math.max(0, Math.min(budget.plan, readyPlans.length));
    const workSlots = Math.max(0, Math.min(budget.work, budget.global, readyWork.length));
    return { plans: readyPlans.slice(0, planSlots), work: readyWork.slice(0, workSlots) };
  },
  surveyWhenIdle({ working, quiet, propose }) {
    return !working && !quiet && !!propose;
  },
};

/**
 * At most one coding window per epic at a time: the first ready bead of each epic that
 * has no window open yet, in queue order, still within the same budgets. Planners are
 * rationed exactly as `per-bead` does — this is a claim about coders sharing a subtree.
 *
 * The bet it tests: siblings under one epic tend to touch the same files, so running them
 * in series costs wall-clock and buys fewer collisions and fewer windows briefed on a
 * half-moved tree. Whether that is worth it is what the eval is for.
 */
export const perEpic = {
  name: 'per-epic',
  describe: 'at most one coding window per epic at a time',
  pick({ ready, budget, running = [] }) {
    const { plans } = perBead.pick({ ready, budget });
    const busy = new Set();
    for (const w of running) {
      busy.add(epicOf(w));
      // A batch member is placed like the window's own id: by the parent-map epic
      // `runningForPick` carried beside it, else by its dotted prefix (bc-xl7n.383.3).
      (w.batch || []).forEach((id, i) => busy.add(epicOf({ id, parent: w.batchParents?.[i] })));
    }
    const cap = Math.max(0, Math.min(budget.work, budget.global));
    const work = [];
    for (const b of ready) {
      if (work.length >= cap) break;
      if (wantsPlan(b)) continue;
      const e = epicOf(b);
      if (busy.has(e)) continue;
      busy.add(e);
      work.push(b);
    }
    return { plans, work };
  },
  surveyWhenIdle: perBead.surveyWhenIdle,
};

export const STRATEGIES = Object.freeze({ [perBead.name]: perBead, [perEpic.name]: perEpic });
export const DEFAULT_STRATEGY = perBead.name;

/**
 * The strategy a name asks for. `{ strategy, unknown }` so the caller can say once that a
 * configured name was not recognised — `unknown` is the name, or null when it resolved.
 */
export function strategyFor(name) {
  if (name == null || name === '') return { strategy: STRATEGIES[DEFAULT_STRATEGY], unknown: null };
  const s = STRATEGIES[String(name)];
  return s ? { strategy: s, unknown: null } : { strategy: STRATEGIES[DEFAULT_STRATEGY], unknown: String(name) };
}

/** The configured strategy name for a workspace: per-workspace, then global, then default. */
export function schedulerName(cfg, workspace) {
  const adv = cfg?.advocates || {};
  return adv.perWorkspace?.[workspace]?.scheduler ?? adv.scheduler ?? DEFAULT_STRATEGY;
}

/**
 * Run a strategy's pick and refuse an answer that breaks the contract: more windows than
 * the budgets allow, or a bead that was not offered. Throws, so the advocate's own
 * per-tick catch turns a broken strategy into a logged, skipped tick.
 */
export function checkPick(strategy, input) {
  const out = strategy.pick(input) || {};
  const plans = Array.isArray(out.plans) ? out.plans : [];
  const work = Array.isArray(out.work) ? out.work : [];
  const offered = new Set(input.ready.map((b) => b.id));
  const stray = [...plans, ...work].find((b) => !offered.has(b?.id));
  if (stray) throw new Error(`scheduler ${strategy.name} picked ${stray?.id}, which was not in the ready queue`);
  if (plans.length > Math.max(0, input.budget.plan)) {
    throw new Error(`scheduler ${strategy.name} opened ${plans.length} planners over a budget of ${input.budget.plan}`);
  }
  const workCap = Math.max(0, Math.min(input.budget.work, input.budget.global));
  if (work.length > workCap) {
    throw new Error(`scheduler ${strategy.name} opened ${work.length} coding windows over a budget of ${workCap}`);
  }
  if (new Set([...plans, ...work].map((b) => b.id)).size !== plans.length + work.length) {
    throw new Error(`scheduler ${strategy.name} picked the same bead twice`);
  }
  return { plans, work };
}

/* ------------------------------------------------------------------ the simulator */

/**
 * Drain a fixture queue under one strategy, one tick per minute, and count the outcome.
 *
 * Deterministic and model-free: a bead is `{ id, parent?, minutes, files?, needs? }`,
 * ready once everything in `needs` has finished. A window costs `overhead` minutes before
 * its work starts (reading the brief, the context, the tree). Two windows whose `files`
 * overlap while both are open is a **collision**, and the later of the two pays
 * `collisionMinutes` extra — the downmerge and rework the real thing costs.
 *
 * It answers through the same `pick` the daemon calls, so what it measures is the
 * strategy, not a re-implementation of it. What it deliberately does not model: planners,
 * the survey agent, failures and retries — every strategy here treats those identically.
 */
export function simulate(strategy, beads, opts = {}) {
  const maxWorkers = opts.maxWorkers ?? 3;
  const globalMax = opts.globalMaxWorkers ?? maxWorkers;
  const overhead = opts.overhead ?? 5;
  const collisionMinutes = opts.collisionMinutes ?? 15;
  const limit = opts.maxTicks ?? 100000;

  const done = new Set();
  const open = []; // { bead, left }
  let sessions = 0;
  let collisions = 0;
  let windowMinutes = 0;
  let peak = 0;
  let t = 0;
  const byId = new Map(beads.map((b) => [b.id, b]));
  const order = new Map(beads.map((b, i) => [b.id, i]));
  const overlaps = (x, y) => (x.files || []).some((f) => (y.files || []).includes(f));

  while (done.size < beads.length) {
    if (t >= limit) throw new Error(`${strategy.name}: did not drain in ${limit} ticks`);
    const running = new Set(open.map((w) => w.bead.id));
    const ready = beads
      .filter((b) => !done.has(b.id) && !running.has(b.id) && (b.needs || []).every((n) => done.has(n) || !byId.has(n)))
      .sort((x, y) => (x.priority ?? 2) - (y.priority ?? 2) || order.get(x.id) - order.get(y.id));
    const free = maxWorkers - open.length;
    const { work } = checkPick(strategy, {
      ready,
      budget: { plan: 0, work: free, global: globalMax - open.length },
      running: open.map((w) => ({ id: w.bead.id, parent: w.bead.parent, batch: [] })),
    });
    for (const bead of work) {
      let left = overhead + (bead.minutes ?? 30);
      if (open.some((w) => overlaps(w.bead, bead))) {
        collisions += 1;
        left += collisionMinutes;
      }
      open.push({ bead, left });
      sessions += 1;
    }
    peak = Math.max(peak, open.length);
    t += 1;
    windowMinutes += open.length;
    for (const w of open) w.left -= 1;
    for (let i = open.length - 1; i >= 0; i--) {
      if (open[i].left <= 0) {
        done.add(open[i].bead.id);
        open.splice(i, 1);
      }
    }
  }
  return { strategy: strategy.name, minutes: t, sessions, collisions, windowMinutes, peak };
}

/**
 * Every registered strategy over the same fixture and options, side by side. The result
 * rows are in `STRATEGIES` order; nothing is ranked, because which number matters —
 * wall-clock, windows, collisions — is the reader's call, not this file's.
 */
export function compare(beads, opts = {}, strategies = Object.values(STRATEGIES)) {
  return strategies.map((s) => simulate(s, beads, opts));
}
