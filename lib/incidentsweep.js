/**
 * **Incidents become prevention without anybody remembering to ask** — bc-ip8t0.18.
 *
 * `bin/incidents.js --reviews --file` and `bin/capa.js --owed --file` both existed and both
 * were manual, and the tracker showed what manual meant: eighteen incident beads, fourteen
 * owing a post-incident review, twelve owing a nonconformity record, and none of either
 * filed. This module is the filing both commands do, lifted out of them so the daemon's
 * sweep can do it on a clock — and the coverage the outcome rollup carries, so whether it
 * is working is a number rather than a census somebody has to run.
 *
 * Three pieces:
 *
 *   - `fileReviews` / `fileNonconformity` — the writes, shared by the two commands and the
 *     sweep so the bead a tap files and the bead the timer files are the same bead.
 *   - `createIncidentSweep` — the daemon's half: once an hour per workspace (configurable),
 *     file what is owed, capped per pass, latched against a doubled pass, and never on an
 *     observing daemon (two daemons sweeping one tracker would file everything twice).
 *   - `coverage` — of the incidents in a tracker, how many have a review, a corrective
 *     action, and an effectiveness check. lib/outcomes.js puts it on the rollup.
 *
 * Everything filed here is filed **held** (`beadToIssue` marks anything an agent filed
 * unendorsed): a review is work somebody has to sit down and do, and the record existing
 * is what the clock and the close gate read. See bin/incidents.js `reviews` for why.
 */
import { beadToIssue } from './filing.js';
import {
  INCIDENT_LABEL,
  REVIEW_LABEL,
  register as incidentRegister,
  reviewBead,
  reviewsOwed,
} from './incident.js';
import {
  dueOn,
  effectivenessBead,
  NONCONFORMITY_LABEL,
  nonconformitiesOwed,
  nonconformityBead,
  register as capaRegister,
} from './capa.js';

/** How often the sweep looks, per workspace, unless `cfg.incidents.sweep.minutes` says. */
export const SWEEP_MS = 60 * 60 * 1000;

/**
 * At most this many of each kind filed per workspace per pass, unless
 * `cfg.incidents.sweep.perPass` says. A first pass over a tracker that never ran this owes
 * dozens at once; capping turns that into a few an hour in the endorsement queue rather
 * than a wall, and it bounds what a bug in the owed arithmetic could ever file.
 */
export const PER_PASS = 5;

const first = (err) => String(err?.message || err).split('\n')[0];
const quiet = { log() {}, error() {} };

/**
 * File the post-incident review of each clock in `owed`. Returns one entry per clock —
 * `{ incident, id }` when it filed, `{ incident, error }` when it did not — and never
 * throws: one review that could not be filed must not stop the next.
 */
export async function fileReviews({ bd, ws, actor, owed = [], log = quiet }) {
  const out = [];
  for (const c of owed) {
    const issue = beadToIssue(reviewBead(c, { workspace: ws.name }), { from: c.id });
    try {
      const id = await bd.create(ws, issue, { actor });
      log.log(`filed ${id} — the review of ${c.id}`);
      out.push({ incident: c.id, id });
    } catch (err) {
      log.error(`could not file the review of ${c.id}: ${first(err)}`);
      out.push({ incident: c.id, error: first(err) });
    }
  }
  return out;
}

/**
 * **One nonconformity record, its dated effectiveness check, and the edge that makes the
 * check block the record** — bin/capa.js's three writes, in the order that leaves the
 * least wrong behind if one fails (its header has the argument), then the defer that makes
 * the date real.
 *
 * Returns `{ ncId, checkId, due, problems }`. `problems` is every write that did not land,
 * in words; an empty list is the only fully-filed answer. Never throws.
 */
export async function fileNonconformity({ bd, ws, actor, source, title = '', requirement = '', now = Date.now(), days, log = quiet }) {
  const due = dueOn({ from: now, days: Number(days) || undefined });
  const bead = nonconformityBead({ source, title, requirement, due });
  const problems = [];

  let ncId = '';
  try {
    ncId = await bd.create(ws, beadToIssue(bead, { from: source }), { actor });
    log.log(`raised ${ncId} — ${bead.title}`);
  } catch (err) {
    log.error(`could not raise the record for ${source}: ${first(err)}`);
    problems.push(`no record: ${first(err)}`);
    return { ncId, checkId: '', due, problems };
  }

  let checkId = '';
  try {
    checkId = await bd.create(ws, beadToIssue(effectivenessBead({ nonconformity: ncId, title, due }), { from: ncId }), { actor });
    log.log(`  check ${checkId} — due ${due}`);
  } catch (err) {
    log.error(`  ${ncId} HAS NO EFFECTIVENESS CHECK: ${first(err)}`);
    log.error('  nothing is holding that record closed. File one by hand before it is forgotten.');
    problems.push(`no check: ${first(err)}`);
    return { ncId, checkId, due, problems };
  }

  try {
    await bd.addDep(ws, ncId, checkId);
    log.log(`  ${ncId} is blocked by ${checkId} — it cannot close until the check is answered`);
  } catch (err) {
    log.error(`  ${checkId} DOES NOT BLOCK ${ncId}: ${first(err)}`);
    log.error(`  run: bd dep add ${ncId} ${checkId} — until then the record can close unchecked`);
    problems.push(`check does not block: ${first(err)}`);
  }

  // Deferred until the day it is due, which is what makes the date real rather than
  // decorative: out of every queue until then, and still a blocker throughout.
  try {
    await bd.run(ws, ['defer', checkId, '--until', due], { retries: 3 });
    log.log(`  ${checkId} is deferred until ${due} — it comes back on its own date`);
  } catch (err) {
    log.error(`  could not defer ${checkId} to ${due}: ${first(err)} (the label still carries the date)`);
  }

  try {
    await bd.appendNotes(ws, ncId, `Effectiveness check: ${checkId}, due ${due}.`);
  } catch {
    /* the label and the edge both carry it; the note is a convenience */
  }
  return { ncId, checkId, due, problems };
}

/** The sentence capa's `--owed` files a breached incident's record under. */
export function breachRequirement(clock) {
  const which =
    clock.ackMet === false && clock.resolveMet === false
      ? 'acknowledgement and resolution'
      : clock.ackMet === false
        ? 'acknowledgement'
        : 'resolution';
  return `the ${clock.severity} ${which} commitment — stated before the incident and missed`;
}

/**
 * **Coverage**: of the incidents in a tracker, how many were turned into prevention.
 *
 * `rows` is every bead (`bd list --all`) or at least every bead carrying `incident` or
 * `nonconformity`; anything else is ignored. Three questions, each with its own
 * denominator, because they are owed by different incidents:
 *
 *   - **review** — owed by every resolved incident at or above the review threshold;
 *     `waived` ones are counted apart and owe nothing.
 *   - **corrective action** — owed by every resolved incident that missed a commitment
 *     (the one source capa raises without judgement); done when a nonconformity record
 *     names it in `raisedfrom:`.
 *   - **effectiveness check** — owed by every corrective action; `done` is checks closed.
 *
 * `withReview` / `withCorrectiveAction` / `withCheck` are also counted over all incidents,
 * so a reader can see the absolute numbers as well as the owed ratios.
 */
export function coverage(rows = [], { config = null, now = Date.now() } = {}) {
  const all = (rows || []).filter(Boolean);
  const incidentRows = all.filter((r) => (r.labels || []).includes(INCIDENT_LABEL));
  const ncRows = all.filter((r) => (r.labels || []).includes(NONCONFORMITY_LABEL));
  const clocks = incidentRegister(incidentRows, { now, config });
  const records = capaRegister(ncRows, { now });
  const recordFor = new Map();
  for (const r of records) if (r.raisedFrom && !recordFor.has(r.raisedFrom)) recordFor.set(r.raisedFrom, r);

  const reviewOwed = clocks.filter((c) => c.reviewOwed);
  const breached = clocks.filter((c) => c.breached && c.resolved != null);
  const corrected = breached.filter((c) => recordFor.has(c.id));
  const checked = corrected.filter((c) => !recordFor.get(c.id).unchecked);
  const ratio = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 1000 : null);

  return {
    incidents: clocks.length,
    reviews: incidentRows.filter((r) => (r.labels || []).includes(REVIEW_LABEL)).length,
    withReview: clocks.filter((c) => c.reviewedBy).length,
    withCorrectiveAction: clocks.filter((c) => recordFor.has(c.id)).length,
    withCheck: clocks.filter((c) => recordFor.has(c.id) && !recordFor.get(c.id).unchecked).length,
    review: {
      owed: reviewOwed.length,
      done: reviewOwed.filter((c) => c.reviewedBy).length,
      waived: clocks.filter((c) => c.waived && c.reviewable).length,
      rate: ratio(reviewOwed.filter((c) => c.reviewedBy).length, reviewOwed.length),
    },
    correctiveAction: { owed: breached.length, done: corrected.length, rate: ratio(corrected.length, breached.length) },
    effectivenessCheck: {
      owed: corrected.length,
      filed: checked.length,
      done: corrected.filter((c) => recordFor.get(c.id).checkDone).length,
      rate: ratio(checked.length, corrected.length),
    },
  };
}

export const COVERAGE_DEFINITIONS = {
  review: 'Resolved incidents at or above the review threshold, not waived, that have a post-incident review bead filed.',
  correctiveAction: 'Resolved incidents that missed a stated commitment and have a nonconformity record raised from them.',
  effectivenessCheck: 'Nonconformity records raised from incidents that carry a dated effectiveness check.',
};

/**
 * What one workspace owes right now, read from the tracker: `{ reviews, nonconformities }`,
 * each a list of incident clocks. `closing` is the ids whose close is waiting (the owed-close
 * ledger, lib/owed.js) — see `reviewsOwed`.
 */
export async function owedIn({ bd, ws, config = null, now = Date.now(), closing = [] }) {
  const incidents = await bd.listLabelAny(ws, INCIDENT_LABEL);
  const clocks = incidentRegister(incidents, { now, config });
  const records = capaRegister(await bd.listLabelAny(ws, NONCONFORMITY_LABEL, { deferred: true }), { now });
  return { clocks, reviews: reviewsOwed(clocks, { closing }), nonconformities: nonconformitiesOwed(clocks, records) };
}

/**
 * **The daemon's half.** `sweep()` runs one pass when the workspace's last one is older than
 * the interval; a pass files at most `perPass` reviews and `perPass` records per workspace.
 * Never rejects — a failure is logged and left for the next pass.
 *
 * `cfg.incidents.sweep = { minutes, perPass, enabled }`; `enabled: false` turns it off.
 * `closingOf(wsName)` returns the incident ids whose close is waiting on the owed ledger.
 */
export function createIncidentSweep({ cfg, bd, closingOf = () => [], log = console, observing = false, clock = () => Date.now() }) {
  let running = null;
  const last = new Map();
  const conf = () => cfg?.incidents?.sweep || {};
  const every = () => (Number(conf().minutes) > 0 ? Number(conf().minutes) * 60_000 : SWEEP_MS);
  const cap = () => (Number(conf().perPass) > 0 ? Math.floor(Number(conf().perPass)) : PER_PASS);
  const prefixed = {
    log: (line) => log.log(`[incidents] ${String(line).trim()}`),
    error: (line) => log.error(`[incidents] ${String(line).trim()}`),
  };

  async function pass(now) {
    const out = [];
    for (const ws of cfg.workspaces || []) {
      if ((last.get(ws.name) || 0) + every() > now) continue;
      last.set(ws.name, now);
      const report = { workspace: ws.name, reviews: [], nonconformities: [], error: '' };
      try {
        const owed = await owedIn({ bd, ws, config: cfg, now, closing: closingOf(ws.name) });
        report.reviews = await fileReviews({ bd, ws, actor: cfg.actor, owed: owed.reviews.slice(0, cap()), log: prefixed });
        for (const c of owed.nonconformities.slice(0, cap())) {
          const r = await fileNonconformity({ bd, ws, actor: cfg.actor, source: c.id, title: c.title, requirement: breachRequirement(c), now, log: prefixed });
          report.nonconformities.push({ incident: c.id, ...r });
        }
        const left = owed.reviews.length - report.reviews.length + owed.nonconformities.length - report.nonconformities.length;
        if (left > 0) prefixed.log(`${ws.name}: ${left} more owed — taken on the next pass`);
      } catch (err) {
        report.error = first(err);
        prefixed.error(`${ws.name}: ${report.error}`);
      }
      out.push(report);
    }
    return out;
  }

  return {
    sweep(now = clock()) {
      if (observing || conf().enabled === false) return null;
      if (running) return running;
      running = pass(now).finally(() => {
        running = null;
      });
      return running;
    },
  };
}
