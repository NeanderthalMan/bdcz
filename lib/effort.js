/**
 * What an effort is — the one rule, and every screen and advocate that asks reads it here
 * (bc-gjuje.1).
 *
 * Adam: "i feel we have some incongruity between advocates with regards to epics/efforts".
 * Before this there were five answers to the question, each a little different:
 * `isEpic`/`isRoot` in lib/ownership.js, the card rule in lib/efforts.js, `effortOver` in
 * lib/homing.js and `epicsFrom` in lib/docket.js. A `/bdcz` root had a card on the home
 * page and no row in the docket index; a P0 task had an Effort Advocate and no card; an
 * owned epic nested in another one had an advocate and no card. Each disagreement was one
 * file being right by its own rule.
 *
 * ## The rule
 *
 * An effort is a bead that
 *
 *   - has **no parent** — only a top-level bead is an effort; an inner epic is part of its
 *     parent's plan (Adam, 2026-12-05, on bc-gjuje);
 *   - is **not closed** (the read models that keep a record of finished efforts ask with
 *     `includeClosed`, and the rest of the rule is unchanged for them);
 *   - is **not furniture**: not a `container` (lib/container.js — a shelf, not work), not
 *     a red-base hold (lib/redbase.js — a standing condition a sweep lifts), and not a
 *     crash (`app-error`, lib/errors.js — one bead the app filed on itself, which closes
 *     the moment the fix ships);
 *
 * and that is **any of**: typed `epic`, has children, carries the `effort` label (how
 * `/bdcz` files a root a person asked for), or is a P0.
 *
 * "Epic" is a bd type and one way in, not the concept. `isEpic` below is that type and
 * nothing more, and the callers that genuinely want the type keep asking it beside
 * `isEffort`: bd's own close rules; lib/promote.js `isPromotionRoot`, which takes an epic
 * at any depth as well as an effort (bc-gjuje.5); and lib/advocate.js `batchesFor`, which
 * takes a non-furniture epic at any depth, because an epic nested under a container shelf
 * has no effort above it to carry its subtree (bc-gjuje.11.1). There is
 * no per-repo planner any more; the Effort Advocate is the only one (bc-gjuje.3).
 *
 * ## Why the labels are literals
 *
 * `'app-error'` is lib/errors.js's `ERROR_LABEL`, but lib/errors.js imports lib/filing.js,
 * which imports lib/homing.js, which imports this — so importing it here would close a
 * cycle test/loadorder.mjs exists to catch. test/homing.mjs pins the two strings
 * together. This file imports nothing that imports lib/ownership.js or lib/ancestry.js,
 * for the same reason: lib/ownership.js reads its type predicates from here.
 *
 * Pure. An index is `{ beads: Map(id → row), parents: Map(child → parent) }` — the shape
 * of `Bd.graph`'s index (lib/ancestry.js `indexFrom`) and of a docket chronicle
 * (lib/docket.js `chronicleFrom`), which are the two things every caller already holds.
 */
import { isContainer } from './container.js';
import { isHoldBead } from './redbase.js';

/** The label `/bdcz` puts on a root a person asked for. */
export const EFFORT_LABEL = 'effort';

/** The crash class label — lib/errors.js `ERROR_LABEL`; see the header for the literal. */
export const CRASH_LABEL = 'app-error';

/**
 * The urgent priority. A number rather than a string because that is what a `bd --json`
 * row carries.
 */
export const P0 = 0;

/**
 * Is this bead a P0? Takes a `bd --json` row, or anything with a `priority`.
 *
 * A missing priority is not a P0. `Number(null)` is `0`, and the read models normalise an
 * absent field to `null` (`row.priority ?? null`), so the bare comparison counted every
 * row without a priority as the most urgent thing on the tracker. bd itself always writes
 * one, so only a hand-built row ever reached that — but one reached the effort rule.
 */
export const isP0 = (issue) => {
  const p = issue?.priority;
  return p !== null && p !== undefined && String(p).trim() !== '' && Number(p) === P0;
};

/**
 * Is this bead typed `epic`? The bd type and nothing more — not whether it is an effort.
 *
 * `type` as well as `issue_type` because both spellings reach this: an export row and
 * `Bd.graph`'s index carry `issue_type`, while lib/proposal.js, lib/draft.js and the
 * console's drafts carry `type`.
 */
export const isEpic = (issue) =>
  String(issue?.issue_type ?? issue?.type ?? '').trim().toLowerCase() === 'epic';

const hasLabel = (issue, want) => (issue?.labels || []).some((l) => String(l).trim() === want);

/** Does this bead carry the `effort` label? */
export const hasEffortLabel = (issue) => hasLabel(issue, EFFORT_LABEL);

/** Is this bead a crash the app filed on itself? */
export const isCrash = (issue) => hasLabel(issue, CRASH_LABEL);

/** Is this bead closed? */
export const isClosed = (issue) => String(issue?.status || '').trim().toLowerCase() === 'closed';

/**
 * Is this bead furniture — a container, a hold or a crash — which is never an effort
 * whatever else is true of it?
 */
export const isFurniture = (issue) => isContainer(issue) || isHoldBead(issue) || isCrash(issue);

/**
 * Is this bead *decided* by its own row — typed epic or a P0? The part of the rule that
 * needs no graph, which is what lib/ownership.js `isRoot` is (bc-htoy's widening: an epic
 * at any priority, or a P0). It is not the whole rule: it says nothing about a parent,
 * children or the `effort` label, and its callers that want the whole rule are moving to
 * `isEffort` (bc-gjuje.2).
 */
export const isDecided = (issue) => isP0(issue) || isEpic(issue);

/**
 * `Set` of every id that is somebody's parent, once per parents map. `effortsFrom` asks
 * `isEffort` of every bead in a workspace, and scanning the map each time is quadratic.
 */
const PARENTS_OF = new WeakMap();
function parentSet(parents) {
  if (!parents || typeof parents !== 'object') return new Set();
  let set = PARENTS_OF.get(parents);
  if (!set) {
    set = new Set([...(parents.values?.() || [])].map((p) => String(p)));
    PARENTS_OF.set(parents, set);
  }
  return set;
}

/**
 * Is `id` an effort in this index? See the header for the rule.
 *
 * `includeClosed` keeps every other clause and drops "not closed" — for the home page and
 * the docket index, which are records as well as boards and keep finished efforts on a
 * toggle. Nothing else changes: a closed crash is still not an effort.
 */
export function isEffort(index, id, { includeClosed = false } = {}) {
  const key = String(id || '').trim();
  if (!key) return false;
  const bead = index?.beads?.get?.(key);
  if (!bead) return false;
  // Any recorded parent rules it out, **including one the index has no row for**, which is
  // where this and `topOf` deliberately differ. Declined in bc-gjuje.7 (finding c2): several
  // callers hand this a partial index that names a parent without holding its row —
  // lib/effortadvocate.js `rowIndex` (one `bd show` row and its `parent`) and lib/
  // finishedeffort.js `effortIndex` when the export fails — and reading an unknown parent as
  // none would put an Effort Advocate, or a finished-effort card, on a nested bead. The
  // cost of this side is an epic whose parent was deleted losing its effort until it is
  // reparented, which is rare and visible. test/effort.mjs pins it.
  if (index?.parents?.has?.(key)) return false;
  if (!includeClosed && isClosed(bead)) return false;
  if (isFurniture(bead)) return false;
  return isDecided(bead) || hasEffortLabel(bead) || parentSet(index?.parents).has(key);
}

/**
 * The top of the family `id` hangs from — itself when it hangs from nothing. Only beads
 * the index knows count, so a parent that was never exported does not become the top.
 * Cycle-safe: an unguarded walk meets a cycle by hanging the daemon.
 */
export function topOf(index, id) {
  const beads = index?.beads;
  let at = String(id || '').trim();
  if (!at || !beads?.has?.(at)) return '';
  const seen = new Set([at]);
  for (;;) {
    const up = index?.parents?.get?.(at);
    if (!up || seen.has(up) || !beads.has(up)) return at;
    seen.add(up);
    at = up;
  }
}

/**
 * The effort `id` belongs to, or null: walk up to the top of its family and answer it if
 * that top is an effort. Never a nested epic — only a top-level bead is an effort.
 *
 * `includeSelf: false` asks for an effort strictly above `id`, so a top-level bead is
 * answered with null rather than itself (a question that parks a top-level epic cannot be
 * filed as its child — lib/homing.js `questionHome`). `includeClosed` as for `isEffort`.
 */
export function effortOf(index, id, { includeSelf = true, includeClosed = false } = {}) {
  const key = String(id || '').trim();
  const top = topOf(index, key);
  if (!top) return null;
  if (top === key && !includeSelf) return null;
  return isEffort(index, top, { includeClosed }) ? top : null;
}

/**
 * Is `id` a row in a **record** of efforts — the home page's and the docket index's view
 * with finished efforts on the toggle (lib/efforts.js `effortsFrom`, lib/docket.js
 * `epicsFrom`)? `isEffort` with `includeClosed`, less one case: a **closed lone P0** — a
 * closed top-level bead that is an effort only by being a P0, with no children, no epic
 * type and no `effort` label (bc-gjuje.8).
 *
 * Adam, 2026-12-14, answering bc-gjuje.8 "drop": once the P0 clause (bc-gjuje.1) counted a
 * lone P0, the record view grew a one-bead row for every closed top-level P0 — about 157
 * on this tracker — where before "a family of one" was kept out of it on purpose. An open
 * lone P0 is still an effort everywhere; this only decides what the record lists.
 *
 * Deliberately not a clause in `isEffort` under `includeClosed`: lib/effortdone.js asks
 * `isEffort` with `includeClosed` too, on the row that has just closed, and a P0 finishing
 * is news there (bc-gjuje.5).
 */
export function isRecordedEffort(index, id) {
  if (!isEffort(index, id, { includeClosed: true })) return false;
  const key = String(id || '').trim();
  const bead = index.beads.get(key);
  if (!isClosed(bead)) return true;
  return isEpic(bead) || hasEffortLabel(bead) || parentSet(index?.parents).has(key);
}
