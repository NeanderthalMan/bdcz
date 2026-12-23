/**
 * An epic's plan — what the effort worker decided, written where the next tick can read it.
 *
 * bc-bhp9 gave one window a whole subtree and told it to choose its own phases. That is
 * one session doing N beads, and it has the ceiling every single window has: a brief no
 * bigger than a context, an hour or two before the reaper, and no way to be resumed.
 * bc-jk4m changes what an effort worker *is* — a planner and a supervisor that does little
 * or none of the work itself, and hands out the work to N child-workers instead.
 *
 * The whole of that change rests on one thing: **the plan is a document on the epic bead,
 * not state in a window.** A supervisor that held a worker slot for the life of an epic
 * would be measured in days against a `workerTimeoutMinutes` of 120, would be reaped
 * halfway through, and would forget everything if the daemon restarted — lib/advocate.js
 * says outright that a restart mid-session forgets its workers. A document on the bead is
 * none of those: the planning window writes it and exits in twenty minutes, every later
 * tick reads it, and a daemon that died between two of them loses nothing.
 *
 * ## Where it lives, and why a comment rather than a field
 *
 * A `bd` comment, carrying a fenced JSON block between two markers. Three reasons, and
 * the first is the one that decides it:
 *
 * 1. **Append-only, so there is no read-modify-write.** `bd update --notes` replaces the
 *    field, so the daemon and the planning agent writing a plan in the same minute would
 *    have one of them silently overwrite the other — and the thing overwritten would be a
 *    plan that N windows are already being dispatched against. Comments cannot lose a
 *    write, and `planFrom` simply takes the last one that parses.
 * 2. **Revisions are history.** A re-entered supervisor writes a second plan; the first is
 *    still on the bead, which is the only record of what the epic was going to be before
 *    a child-worker filed three more beads under it.
 * 3. **It renders.** The inbox, the graph and the console already draw comments, so the
 *    plan is visible to Adam wherever he already reads the bead, without a line of new UI.
 *
 * The cost is a `bd comments` call per planned epic per tick, and that is what the
 * `planned` label is for: it rides in with the `bd ready` rows the survey already has, so
 * an epic nobody has planned costs nothing at all and only a planned one is ever read.
 *
 * ## What a plan is not allowed to be
 *
 * A group's `prompt` is text written by one agent and handed to another as part of its
 * brief, which is a channel nothing else in beadcause has. Every other brief is a pure
 * function in lib/session.js, asserted line by line in test/land.mjs precisely because the
 * brief is the whole interface between this daemon and an unattended agent. So the prompt
 * is a *section injected into* that brief and never a replacement for it — the claim, the
 * endings, the marker step and the delivery command are all still generated — and
 * `validatePlan` refuses outright any prompt that tries to write the parts of the brief
 * that are not the effort worker's to write. See `FORBIDDEN`.
 *
 * ## And what two groups may not both be
 *
 * A plan is the one document in this system where somebody decides, in one sitting, what
 * several windows will each go and do. That makes it the only place a file collision can
 * be *designed out* rather than arbitrated afterwards — so a group may declare its
 * `files:`, and `validatePlan` refuses a plan whose groups intersect within one repo. It
 * is a refusal for the same reason a group spanning two repos is: both look fine and fail
 * an hour later in a window nobody is watching, and the planner is the only party still
 * holding the context to split them.
 *
 * This is the *strict* end of lib/beadfiles.js's rules, and deliberately stricter than the
 * dispatcher's. Everywhere else in bc-42ow a surface is a **forecast**, so an overlap is a
 * risk to be weighed — a declared one may defer a bead a tick (`withoutCollidingSiblings`)
 * and a guessed one may not withhold work at all (bc-hrno). A plan is a **decomposition
 * somebody just made**, so an overlap in one is not a fact about the world, it is a bug in
 * the plan, and it is refused outright. A group that declares nothing is legal and
 * intersects nothing, exactly as an undeclared bead does.
 *
 * The overlap test itself comes from lib/beadfiles.js and is not copied here. A plan that
 * computed overlap differently from the dispatcher would be the worst outcome available:
 * two mechanisms that both believe they are reading one field.
 *
 * Nor may a plan endorse anything. The beads an effort worker files go through bin/file.js
 * like every other agent-filed bead and arrive `unendorsed`; lib/endorse.js is two layers
 * on purpose and neither of them has an exception for a planner. Naming an unendorsed bead
 * in a group is not an error — the group simply cannot dispatch it until Adam has looked
 * at it, because it is not in `bd ready` — and that is the gate working, not a failure.
 */
import { createHash } from 'node:crypto';
import { ancestorsOf } from './ancestry.js';
import { normalizeSurface, overlap, surfaceOf } from './beadfiles.js';
import { QUEUE_EXCLUDED } from './endorse.js';

/** The label an epic carries once a plan has been written for it. One string, one place. */
export const PLANNED_LABEL = 'planned';

/**
 * And the label that says a promotion bead has already been filed for this epic, so the
 * sweep files exactly one. On the bead rather than in a ledger for the reason the plan is
 * on the bead: it has to survive a daemon that was restarted between the two ticks.
 */
export const PROMOTED_LABEL = 'promoted';

/** The markers the JSON sits between, so a comment carrying prose as well is still readable. */
export const PLAN_OPEN = '<!-- beadcause:plan -->';
export const PLAN_CLOSE = '<!-- /beadcause:plan -->';

/**
 * And the label that says a **childless** epic has had its one decision made: this epic is
 * one job, and no children are coming.
 *
 * bc-jvt0.4. Two places used to disagree about what a childless epic was. The Epic
 * Advocate's brief said "planning it is the whole job this time" — decompose it, whatever
 * it says — while `heldByChildren` (lib/advocate.js) deliberately left a leaf epic
 * workable, so the queue dispatched it as an ordinary ready bead on the first tick it saw
 * it, before anything had judged whether it splits. Whichever of the two got there first
 * decided, and neither was reading the bead.
 *
 * Adam's decision (2026-08-21) settles it the other way up from the brief: **the advocate
 * judges, and the default is to do the work.** So the missing fact was never "is this
 * planned" — a plan is groups, and a childless epic that is one job has no groups to name.
 * It is "has anybody decided yet", and this label is that fact.
 *
 * **A separate label from `PLANNED_LABEL` because it is a separate answer.** `planned`
 * means a real group plan exists and `dispatchable` will read it; this means the opposite
 * conclusion was reached — nothing to group, work the epic as itself. One label meaning
 * both would make "did somebody decide" and "is there a plan to read" one question with
 * two answers, which is exactly the collision this bead is about.
 *
 * The three answers and what each writes, because only one of them writes this:
 *
 * - **One job** — this label, plus the block below as a comment. The epic becomes
 *   dispatchable as itself, which is the pre-bc-jvt0.4 behaviour arrived at on purpose.
 * - **Several pieces** — children, filed under the epic. Nothing needs a marker: the epic
 *   is not childless any more, so `heldByChildren`'s existing rule holds it and dispatches
 *   the children instead.
 * - **Neither — ask** — a `human` bead under the epic and `human` on the epic itself,
 *   which takes it out of `Bd.ready` altogether. Also no marker, for the same reason.
 */
export const WHOLE_LABEL = 'whole-job';

/** The markers the JSON sits between, so a comment carrying prose as well is still readable. */
export const WHOLE_OPEN = '<!-- beadcause:whole -->';
export const WHOLE_CLOSE = '<!-- /beadcause:whole -->';

/**
 * How much of a reason a whole-job decision has to give, and how much it may give.
 *
 * A floor, which no other document here has, because **the reason is the decision.** A
 * plan is checkable without prose — the groups either name beads under the epic or they do
 * not — and "this is one job" is not: it is a judgement about a bead somebody else will be
 * handed hours later, and an empty one is indistinguishable from a window that ran out of
 * turn and reached for the cheapest exit. Forty characters is one clause, which is the
 * least that can say *why*; the ceiling is `MAX_PROMPT_CHARS`'s argument at a third of the
 * size, since this is a paragraph on a card and not a brief.
 */
export const MIN_WHY_CHARS = 40;
export const MAX_WHY_CHARS = 1200;

/** Has this epic's advocate decided it is one job? Off `labels`, which the queue row carries. */
export const isWholeJob = (issue) =>
  (issue?.labels || []).some((label) => String(label).trim() === WHOLE_LABEL);

/**
 * How many groups one plan may name, and how many beads may go in one of them.
 *
 * Both bound the same failure from different sides: a group of thirty beads is a brief no
 * session can hold — which is the ceiling `maxBatchBeads` already exists for — and thirty
 * groups is thirty windows queued behind a `maxWorkers` of one, so the last of them opens
 * some time tomorrow against a plan written today. Twelve is well past any epic Adam has
 * actually filed and still small enough that a plan is a thing a person can read.
 */
export const MAX_GROUPS = 12;
export const MAX_GROUP_BEADS = 12;

/**
 * And the ceiling on the agent-authored prompt itself. Four thousand characters is roughly
 * a page and a half — more than enough to say what a group is and what it is for, and small
 * enough that it cannot crowd out the generated brief it is injected into.
 */
export const MAX_PROMPT_CHARS = 4000;

/**
 * Phrases a group prompt may not contain, because they are the brief's own and a planner
 * writing them is writing another session's ending.
 *
 * This is a refusal at write time rather than a filter at read time, deliberately. A filter
 * would silently deliver a mangled prompt and the planner would never know; a refusal comes
 * back to the agent that wrote it, in the window where it can still fix it. And it is a
 * short list on purpose: it is not a sanitiser and cannot be one — the defence that
 * actually holds is that the prompt is a *section* and never the brief.
 */
export const FORBIDDEN = [
  // The marker a worker writes to say what is still owed. A planner writing one would have
  // a child-worker report a state nobody had reached.
  'BEAD WORK DONE',
  // The delivery, which merges. What merges a child-worker's branch is the command the
  // generated brief gives it, against the bead the advocate opened it for.
  'bin/deliver.js',
  // And the endorsement gate, from the other side: no wording an effort worker invents may
  // tell a child-worker that work nobody has looked at is workable.
  'bd label remove',
  // The plan endorsement's own marker (bc-ar647.1). A comment that is a plan is never read
  // as an endorsement anyway; this is the refusal that tells the planner so to its face.
  'beadcause:plan-endorsed',
  // And its opposite (bc-ar647.3): a planner that wrote a decline into a prompt would be
  // taking its own plan out of the Inbox before anybody had read it.
  'beadcause:plan-declined',
  // And the plan view's two records (bc-ar647.4): a planner that wrote a revise request
  // would be re-opening itself, and one that wrote a hold or a release would be deciding
  // which of its own groups go out.
  'beadcause:plan-revise',
  'beadcause:plan-hold',
];

/**
 * Is this bead under that epic — by the graph where there is one, by the id where there
 * is not.
 *
 * **The id alone is not the answer, and believing it was is bc-rfnr.9's bug.** bd's ids
 * are hierarchical when a bead is *created* under a parent (`bc-x.1.2`), and they are not
 * when one is *adopted* into it: `bd update <bead> --parent=<epic>` moves the edge and
 * renumbers nothing, so a real child keeps whatever id it was filed with. Measured on
 * 2026-08-17: bc-6s96 and bc-s8mc are children of bc-rfnr.9 in `bd children`, in the
 * export's parent edges and on the P0 card, and the prefix test said no to all of it. A
 * plan could not name them and `unplanned` could not see them, so they could never be
 * grouped and never counted towards `done` — an epic silently unable to plan part of
 * itself, with nothing anywhere saying why.
 *
 * `parents` is lib/ancestry.js's `Map(child → parent)`, which every caller here already
 * has from the same per-tick export it reads everything else from. Passing none is
 * allowed and falls back to the prefix, because that is still right for every bead that
 * *was* created under its parent, and a caller with no graph must not start answering
 * "no" to questions it used to answer "yes" to.
 *
 * Importing `ancestorsOf` from lib/ancestry.js rather than copying its walk: that file is
 * a leaf — it imports nothing — so the cycle this function's previous note was avoiding
 * (lib/advocate.js imports this one) does not exist in this direction.
 *
 * **And where the graph has the bead and does not walk up to the ancestor, the id loses —
 * bc-36xx.29.** A reparent renumbers nothing in the other direction either: `bd update
 * bc-36xx.24 --parent=bc-dgx7` moves the edge and the bead is called `bc-36xx.24` for
 * ever, so the prefix goes on asserting a parentage the tracker has since denied. That was
 * an OR with nothing outranking it, and the two ends of this file then disagreed about one
 * bead: `validatePlan` refuses to let the plan name it (the tracker's children are primary
 * there, and it is not among them) while `unplanned` reports it as loose, which freezes
 * every group under the epic — an epic that can neither name the bead nor omit it, and no
 * plan any planner can write clears it. Measured on bc-36xx on 2026-08-22, where it also
 * held bc-dgx7's beads, because the same predicate is what lib/advocate.js's freeze holds
 * the subtree with: a reparent-out stops work on **both** sides of the move.
 *
 * So the precedence is the one `validatePlan` already applies, and the losing arm is only
 * ever the id. Nothing else changes: the prefix still answers for a caller with no graph
 * (`parents` null) and for a bead the graph has no row for — a failed `bd export` is an
 * empty index, and every bead in it falls back — because "I could not find out" must not
 * start answering no to a question it used to answer yes to. The graph only ever *removes*
 * a bead the id claimed; adoption is untouched, since an adopted child was never claimed by
 * a prefix and is admitted by the walk exactly as before.
 */
export const isUnder = (id, ancestor, parents = null) => {
  if (!id || !ancestor) return false;
  const key = String(id);
  const top = String(ancestor);
  // The graph, first and last: an adopted child is under the epic by nothing else.
  if (ancestorsOf(parents, key).includes(top)) return true;
  // It knows this bead and its ancestry runs elsewhere — the bead left, whatever it is
  // still called. Only a positive row denies the id; an absent one falls through.
  if (parents?.has?.(key)) return false;
  return key.startsWith(`${top}.`);
};

/**
 * Does the tracker say this bead has **closed**?
 *
 * Only ever true on a row that says so. A bead the index has no row for — a cold or failed
 * `bd export`, an id a hand-written plan named and the tracker has never had — is not closed
 * and must not read as closed; that direction is the whole of bc-4bet.2. `beads` is
 * lib/ancestry.js's `Map(id → row)`, and a plain object is accepted too so a caller with a
 * literal does not have to build a Map to ask.
 */
const rowFor = (beads, id) => (typeof beads?.get === 'function' ? beads.get(id) : beads?.[id]) || null;

const isClosed = (beads, id) => {
  const row = rowFor(beads, id);
  return Boolean(row) && String(row.status || '').toLowerCase() === 'closed';
};

/**
 * Why a plan group's named member is missing from this tick's ready queue — bc-ogicx.12.
 * `dispatchable` used to answer this with silence: a member the queue did not reach was
 * simply left off the group's brief, and the window it opened never learned the member
 * existed. `group.beads` — the plan's own membership — is what a window is told about now;
 * this is the "why" attached to each one the queue does not also have.
 *
 * Two kinds, and they are not alike:
 *
 *   - `'priority'` is the *actionable* kind — nothing is in the bead's way, it is only
 *     below the advocate's priority floor (P4 is the value that floor drops by default;
 *     lib/advocate.js's `survey`). A window already carrying the group should simply do it.
 *   - Everything else — a `QUEUE_EXCLUDED` label (`'human'`, `'unendorsed'`, …), `'closed'`,
 *     or the residual `'blocked'` (no such label, not P4, not closed — which given `bd
 *     ready`'s own semantics leaves an unclosed dependency as the only thing that explains
 *     the absence) — is a bead nobody has cleared, and a window told to work it would be
 *     working something it was never given the authority to.
 *
 * `beads` is the tracker index `dispatchable` already takes as a parameter (the advocate's
 * per-tick `tickBeads`); this reads no field it did not already have. No row at all — a
 * cold or failed `bd export`, or an id the tracker has never had — is `'unknown'`, the same
 * we-cannot-say `isClosed` already gives that case.
 */
const reasonAbsent = (beads, id, ctx = null) => {
  const row = rowFor(beads, id);
  if (!row) return 'unknown';
  if (String(row.status || '').toLowerCase() === 'closed') return 'closed';
  const labels = (Array.isArray(row.labels) ? row.labels : []).map(String);
  const held = QUEUE_EXCLUDED.find((l) => labels.includes(l));
  if (held) return held;
  if ((row.priority ?? 2) >= 4) return 'priority';
  if (ctx && clearedByGroup(beads, id, ctx, new Set())) return 'group-blocked';
  return 'blocked';
};

/**
 * The unclosed `blocks` dependencies of `id`, read off the tick's typed edge map
 * (`Map(pairKey -> { type, from, to })`, lib/ancestry.js's `indexFrom`; `from` depends on
 * `to`). Only `blocks` counts: a `discovered-from` or `relates-to` edge neither holds a bead
 * back nor lets it go. `null` when there is no edge map to read, which is we-cannot-say.
 */
const openBlockers = (beads, id, edges) => {
  if (!edges || typeof edges.values !== 'function') return null;
  const out = [];
  for (const e of edges.values()) {
    if (e?.type === 'blocks' && e.from === id && !isClosed(beads, e.to)) out.push(e.to);
  }
  return out;
};

/**
 * Is everything holding `id` back something this window is itself working, or about to
 * work, in the same branch? `ctx` is `{ edges, group, here }`: the plan group's membership
 * and the members the queue reached. A blocker counts only when it is in the group *and*
 * either in the queue (this window carries it), below the priority floor (the brief already
 * says to do those), or itself held back only by the group. A blocker that is `human`,
 * `unendorsed` or blocked from outside keeps its dependant withheld. A member with no open
 * blocker at all is not this case (it would be in the queue) and answers false, as does a cycle.
 */
const clearedByGroup = (beads, id, ctx, seen) => {
  if (seen.has(id)) return false;
  seen.add(id);
  const blockers = openBlockers(beads, id, ctx.edges);
  if (!blockers || !blockers.length) return false;
  return blockers.every((b) => {
    if (!ctx.group.includes(b)) return false;
    if (ctx.here.includes(b)) return true;
    const why = reasonAbsent(beads, b);
    return why === 'priority' || (why === 'blocked' && clearedByGroup(beads, b, ctx, seen));
  });
};

const clean = (s) => String(s ?? '').trim();

/**
 * Read a plan out of a comment body, or null.
 *
 * Tolerant about what surrounds the block — a plan comment carries a human-readable
 * sentence above it, and a later one may carry a note about why it was revised — and
 * strict about the block itself: unparseable JSON between the markers is null rather than a
 * throw, because a comment somebody hand-edited must not be able to stop a tick.
 */
export function parsePlan(text) {
  const body = String(text ?? '');
  const from = body.indexOf(PLAN_OPEN);
  if (from === -1) return null;
  const to = body.indexOf(PLAN_CLOSE, from);
  const inner = to === -1 ? body.slice(from + PLAN_OPEN.length) : body.slice(from + PLAN_OPEN.length, to);
  // The fence is for the reader, not for us: take whatever is between the markers and strip
  // a ```json wrapper if it is there.
  const json = inner.replace(/^\s*```(?:json)?/, '').replace(/```\s*$/, '').trim();
  if (!json) return null;
  let plan;
  try {
    plan = JSON.parse(json);
  } catch {
    return null;
  }
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.groups)) return null;
  return plan;
}

/**
 * The plan a thread carries: the **last** comment that parses as one.
 *
 * Last rather than first because a plan is revised — a supervisor re-entered because a
 * child-worker filed new work writes a second one, and the second is the plan. The first is
 * still on the bead, which is the point of writing it as a comment at all.
 *
 * `bd comments` returns oldest first (lib/discuss.js relies on the same order), and the
 * three spellings of a comment body are the tolerant read lib/landed.js already uses.
 */
export function planFrom(comments) {
  let found = null;
  for (const c of comments || []) {
    const plan = parsePlan(c?.text ?? c?.body ?? c?.comment ?? '');
    if (plan) found = plan;
  }
  return found;
}

/**
 * The plan on an epic, or null — one `bd comments` call.
 *
 * A tracker that will not answer is null, and null here means "no plan", which routes the
 * epic to `batchesFor`'s mechanical grouping. That is the right direction: a mechanical
 * grouping is worse than a considered one and much better than none, and it is what this
 * subtree got before plans existed.
 */
export async function readPlan(bd, workspace, id) {
  try {
    return planFrom(await bd.comments(workspace, id));
  } catch {
    return null;
  }
}

/** The comment body a plan is written as. */
export function formatPlan(plan, { by = '' } = {}) {
  const groups = plan.groups.length;
  const prs = plan.groups.reduce((n, g) => n + g.prs.length, 0);
  const repos = new Set(plan.groups.flatMap((g) => g.prs.map((p) => p.repo)));
  const where = repos.size === 1 ? `in ${[...repos][0]}` : `across ${repos.size} repos`;
  return [
    // `by` is a person who edited the plan in the plan view (bc-ar647.4) — the planner
    // never passes it, so a plan an agent wrote reads exactly as it always has.
    `**Plan for ${plan.epic}${by ? `, adjusted by ${by}` : ''}** — ${groups} ${groups === 1 ? 'group' : 'groups'}, ` +
      `${prs} ${prs === 1 ? 'pull request' : 'pull requests'} ${where}.`,
    '',
    // The surface goes on the human-readable line as well as into the JSON, because the
    // person reading this comment is the one who can see that two groups were split along
    // the wrong seam — and that is only visible if the seam is written down. A group that
    // declared nothing says nothing, rather than saying "touches" and then nothing: the
    // absence is the honest rendering of a plan that made no forecast.
    ...plan.groups.map(
      (g) => `- **${g.name}** — ${g.beads.join(', ')}${g.files?.length ? ` · touches ${g.files.join(', ')}` : ''}`
    ),
    ...(plan.left?.length ? [`- *left out of every group, to go on their own:* ${plan.left.join(', ')}`] : []),
    '',
    PLAN_OPEN,
    '```json',
    JSON.stringify(plan, null, 2),
    '```',
    PLAN_CLOSE,
  ].join('\n');
}

/* =============================================== a plan waits for a person — bc-ar647.1

   A plan used to dispatch on the tick after `beadcause-plan` exited, so a group made of
   beads that were already endorsed went out with nobody having read its grouping or its
   prompt — and the prompt is the one paragraph of any worker brief that another agent
   wrote. The per-bead `unendorsed` hold never reached it: every bead in the group could be
   fine on its own and the *grouping* still wrong.

   So an epic's plan now waits, group by group, for a person to say yes to it. Three
   choices shape the record, and each is the answer to a way it could have been wrong.

   **It is a comment on the epic, like the plan itself, and not daemon memory.** A daemon
   restarted between the endorsement and the next tick must not forget it, and a phone and
   a laptop endorsing in the same minute must not lose a write — the two reasons the plan is
   a comment in the first place (see the header of this file). `planStateFrom` reads both
   kinds out of the one `bd comments` call the advocate was already making.

   **It names group contents, not a revision number.** An endorsement records, for every
   group it covered, a hash of what that group *is* — its name, its beads, its prompt, its
   pull-request intent and its declared files (`groupKey`). A group is endorsed when any
   endorsement on the bead carries its key. That is what makes "a planner revision needs a
   fresh endorsement, and only for the groups that changed" fall out with no bookkeeping: a
   re-entered planner that folds one new bead into one group changes that group's key and
   no other, so exactly that group waits again. A group rewritten and then rewritten back is
   the group somebody already said yes to, and stays endorsed.

   **The record is the daemon's to write, and nothing an agent writes is read as one.** A
   planner has no route to it: `beadcause-plan` writes only the plan, the planner's brief
   does not mention the endpoint, and the one writer is `POST /api/plan/endorse` in
   lib/server.js, which also lifts `unendorsed` from every bead the plan names through the
   same `applyVerdict` path as the endorsement queue. A comment that parses as a *plan* is
   never read as an endorsement whatever it contains, and `FORBIDDEN` refuses the marker
   inside a group prompt — the same depth of guarantee `unendorsed` itself has: no tool an
   unattended agent is handed writes it.
*/

export const ENDORSED_OPEN = '<!-- beadcause:plan-endorsed -->';
export const ENDORSED_CLOSE = '<!-- /beadcause:plan-endorsed -->';

/** JSON with every object's keys sorted, so a hash does not move when a field is reordered. */
const canonical = (v) =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .filter((k) => v[k] !== undefined)
          .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
          .join(',')}}`
      : JSON.stringify(v ?? null);

const shortHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

/**
 * What one group *is*, as twelve hex characters. Everything a person reads when they
 * endorse a group goes in — name, beads in order, prompt, pull requests, files — so that
 * changing any of it is a group nobody has said yes to yet.
 */
export function groupKey(group) {
  return shortHash(
    canonical({
      name: clean(group?.name),
      beads: (group?.beads || []).map(clean),
      prompt: String(group?.prompt ?? ''),
      prs: group?.prs || [],
      files: group?.files || [],
    })
  );
}

/** The whole plan as one key — what an endorsement says it was looking at. */
export function planRevision(plan) {
  // `left` (bc-ar647.4) only when there is one, so every revision written before it existed
  // hashes exactly as it did — `canonical` drops an undefined key.
  const left = (plan?.left || []).map(clean).filter(Boolean);
  return shortHash(
    canonical({ epic: clean(plan?.epic), groups: (plan?.groups || []).map(groupKey), left: left.length ? left : undefined })
  );
}

/**
 * Read an endorsement out of a comment body, or null. Strict about its shape, tolerant of
 * whatever prose surrounds it — the same contract as `parsePlan`, and a comment that is a
 * plan is never one of these (see the block above).
 */
export function parseEndorsement(text) {
  const body = String(text ?? '');
  if (body.includes(PLAN_OPEN)) return null;
  const from = body.indexOf(ENDORSED_OPEN);
  if (from === -1) return null;
  const to = body.indexOf(ENDORSED_CLOSE, from);
  const inner = to === -1 ? body.slice(from + ENDORSED_OPEN.length) : body.slice(from + ENDORSED_OPEN.length, to);
  const json = inner.replace(/^\s*```(?:json)?/, '').replace(/```\s*$/, '').trim();
  let out;
  try {
    out = JSON.parse(json);
  } catch {
    return null;
  }
  if (!out || typeof out !== 'object' || !Array.isArray(out.groups)) return null;
  const groups = out.groups.map((g) => clean(typeof g === 'string' ? g : g?.key)).filter((k) => /^[0-9a-f]{12}$/.test(k));
  if (!groups.length) return null;
  return { revision: clean(out.revision), groups, by: clean(out.by), at: clean(out.at) };
}

/*
   ## Declining a plan — bc-ar647.3

   The Inbox offers Endorse and Decline side by side, and a decline has to be a fact on the
   bead for the same two reasons an endorsement is: a restart must not forget it, and a phone
   and a laptop must agree about it. So it is a comment too, between its own markers.

   **It names a revision, not groups.** A decline is "not this plan", and the thing that
   should bring the plan back in front of you is a *different* plan — a re-entered planner,
   a revision folding in a new bead. `planRevision` moves on any group's change, so a decline
   holds exactly as long as the plan it was about. It endorses nothing and lifts no hold: the
   groups it covered stay undispatched, which is the gate doing what it already does.
*/

export const DECLINED_OPEN = '<!-- beadcause:plan-declined -->';
export const DECLINED_CLOSE = '<!-- /beadcause:plan-declined -->';

/** Read a decline out of a comment body, or null — `parseEndorsement`'s contract. */
export function parseDecline(text) {
  const body = String(text ?? '');
  if (body.includes(PLAN_OPEN)) return null;
  const from = body.indexOf(DECLINED_OPEN);
  if (from === -1) return null;
  const to = body.indexOf(DECLINED_CLOSE, from);
  const inner = to === -1 ? body.slice(from + DECLINED_OPEN.length) : body.slice(from + DECLINED_OPEN.length, to);
  const json = inner.replace(/^\s*```(?:json)?/, '').replace(/```\s*$/, '').trim();
  let out;
  try {
    out = JSON.parse(json);
  } catch {
    return null;
  }
  const revision = clean(out?.revision);
  if (!/^[0-9a-f]{12}$/.test(revision)) return null;
  return { revision, by: clean(out.by), at: clean(out.at), reason: clean(out.reason) };
}

/** The comment body a decline is written as: one line for a person, a block for the daemon. */
export function formatDecline(plan, { by = '', at = new Date().toISOString(), reason = '' } = {}) {
  const why = clean(reason);
  const record = { revision: planRevision(plan), ...(by ? { by } : {}), at, ...(why ? { reason: why } : {}) };
  const n = (plan?.groups || []).length;
  return [
    `**Plan declined${by ? ` by ${by}` : ''}** — none of its ${n} ${n === 1 ? 'group' : 'groups'} will dispatch` +
      ` until the plan is revised and endorsed.${why ? ` Reason: ${why}` : ''}`,
    '',
    DECLINED_OPEN,
    '```json',
    JSON.stringify(record, null, 2),
    '```',
    DECLINED_CLOSE,
  ].join('\n');
}

/**
 * The plan a thread carries and every group key anybody has endorsed on it — one pass over
 * the one `bd comments` read. `endorsed` is a union across every endorsement, because a key
 * is a group's content and saying yes to that content once is saying yes to it. `declined`
 * is every plan revision somebody declined (bc-ar647.3).
 */
export function planStateFrom(comments) {
  const endorsed = new Set();
  const declined = new Set();
  // bc-ar647.4: what a person has asked the planner to change, oldest first (a decline with
  // a reason is one of these), and which groups a person is holding back by name.
  const asks = [];
  const holds = new Map();
  let plan = null;
  for (const c of comments || []) {
    const text = c?.text ?? c?.body ?? c?.comment ?? '';
    const p = parsePlan(text);
    if (p) {
      plan = p;
      continue;
    }
    const e = parseEndorsement(text);
    if (e) {
      for (const k of e.groups) endorsed.add(k);
      continue;
    }
    const d = parseDecline(text);
    if (d) {
      declined.add(d.revision);
      if (d.reason) asks.push({ kind: 'decline', revision: d.revision, group: '', ask: d.reason, by: d.by, at: d.at });
      continue;
    }
    const r = parseRevise(text);
    if (r) {
      asks.push({ kind: 'revise', ...r });
      continue;
    }
    const h = parseHold(text);
    if (h) holds.set(h.group, h.held);
  }
  const held = new Set([...holds].filter(([, on]) => on).map(([name]) => name));
  return { plan, endorsed, declined, asks, held };
}

/** `readPlan` with the endorsements beside it. A tracker that will not answer is no plan. */
export async function readPlanState(bd, workspace, id) {
  try {
    return planStateFrom(await bd.comments(workspace, id));
  } catch {
    return { plan: null, endorsed: new Set(), declined: new Set(), asks: [], held: new Set() };
  }
}

/**
 * The one line an Inbox card says about a plan: groups, pull requests, where. bc-ar647.3.
 * The counts `formatPlan` leads with, for a card rather than a brief.
 */
export function planSummary(plan) {
  const groups = (plan?.groups || []).length;
  const prs = (plan?.groups || []).reduce((n, g) => n + (g.prs || []).length, 0);
  const repos = [...new Set((plan?.groups || []).flatMap((g) => (g.prs || []).map((p) => p.repo)).filter(Boolean))];
  return { groups, prs, repos };
}

/** The groups of this plan nobody has endorsed, in the plan's own order. */
export function pendingGroups(plan, endorsed = new Set()) {
  return (plan?.groups || []).filter((g) => !endorsed.has(groupKey(g)));
}

/** The comment body an endorsement is written as: one line for a person, a block for the daemon. */
export function formatEndorsement(plan, { by = '', at = new Date().toISOString(), groups = null } = {}) {
  const covered = groups || plan.groups;
  const record = {
    revision: planRevision(plan),
    groups: covered.map((g) => ({ name: g.name, key: groupKey(g) })),
    ...(by ? { by } : {}),
    at,
  };
  return [
    `**Plan endorsed${by ? ` by ${by}` : ''}** — ${covered.length} ${covered.length === 1 ? 'group' : 'groups'} ` +
      `may dispatch: ${covered.map((g) => g.name).join(', ')}.`,
    '',
    ENDORSED_OPEN,
    '```json',
    JSON.stringify(record, null, 2),
    '```',
    ENDORSED_CLOSE,
  ].join('\n');
}

/* ======================================== what the plan view can do to a plan — bc-ar647.4

   Endorse and decline are bc-ar647.1's and bc-ar647.3's. The plan view adds three more, and
   each is a comment on the epic for the reasons every record here is (a restart forgets
   nothing, two devices cannot lose a write), written only by the daemon as the person.

   **A revise request** is an instruction to the planner — "change group X's prompt to say…".
   It names the revision it was about, exactly as a decline does, so it re-opens the planner
   for as long as that revision is the plan and no longer: the planner's rewrite is a new
   revision, and the ask is then history. The prompt is never edited in place, because a
   hand-written prompt would skip the context the planner read and would need the
   `FORBIDDEN` check anyway. A decline *with a reason* is read as the same kind of ask, which
   is what makes a decline re-open the planner in its revising mode rather than leave the
   epic sitting there.

   **A hold** names a group by its *name*, not its key, because "keep this one back until I
   say so" is about the group and should survive a planner rewording its prompt. The last
   hold-or-release record for a name wins. A held group dispatches no window whatever its
   endorsement says; releasing it is what lets it go.

   **A structural edit** — move a bead, leave one out, merge two groups — is a new *plan*
   comment, built by `adjustPlan` and checked by `validatePlan` exactly like one a planner
   filed, so the overlap, repo and size rules hold for a person too. It is endorsed in the
   same breath (lib/verdict.js), because a plan somebody just edited is a plan they said yes
   to.
*/

export const REVISE_OPEN = '<!-- beadcause:plan-revise -->';
export const REVISE_CLOSE = '<!-- /beadcause:plan-revise -->';
export const HOLD_OPEN = '<!-- beadcause:plan-hold -->';
export const HOLD_CLOSE = '<!-- /beadcause:plan-hold -->';

/** How long one ask to the planner may be — it is quoted whole into the planner's brief. */
export const MAX_ASK_CHARS = 1000;

const markedJson = (text, open, close) => {
  const body = String(text ?? '');
  if (body.includes(PLAN_OPEN)) return null;
  const from = body.indexOf(open);
  if (from === -1) return null;
  const to = body.indexOf(close, from);
  const inner = to === -1 ? body.slice(from + open.length) : body.slice(from + open.length, to);
  try {
    const out = JSON.parse(inner.replace(/^\s*```(?:json)?/, '').replace(/```\s*$/, '').trim());
    return out && typeof out === 'object' ? out : null;
  } catch {
    return null;
  }
};

const block = (open, close, record) => [open, '```json', JSON.stringify(record, null, 2), '```', close];

/** Read a revise request out of a comment body, or null. */
export function parseRevise(text) {
  const out = markedJson(text, REVISE_OPEN, REVISE_CLOSE);
  const revision = clean(out?.revision);
  const ask = clean(out?.ask);
  if (!/^[0-9a-f]{12}$/.test(revision) || !ask) return null;
  return { revision, group: clean(out.group), ask: ask.slice(0, MAX_ASK_CHARS), by: clean(out.by), at: clean(out.at) };
}

/** The comment a revise request is written as. `group` is optional — an ask may be about the whole plan. */
export function formatRevise(plan, { group = '', ask = '', by = '', at = new Date().toISOString() } = {}) {
  const what = clean(ask).slice(0, MAX_ASK_CHARS);
  const name = clean(group);
  const record = { revision: planRevision(plan), ...(name ? { group: name } : {}), ask: what, ...(by ? { by } : {}), at };
  return [
    `**Planner asked to revise${name ? ` "${name}"` : ' the plan'}${by ? ` by ${by}` : ''}** — ${what}`,
    '',
    ...block(REVISE_OPEN, REVISE_CLOSE, record),
  ].join('\n');
}

/** Read a hold or a release out of a comment body, or null. */
export function parseHold(text) {
  const out = markedJson(text, HOLD_OPEN, HOLD_CLOSE);
  const group = clean(out?.group);
  if (!group || typeof out.held !== 'boolean') return null;
  return { group, held: out.held, by: clean(out.by), at: clean(out.at) };
}

/** The comment a hold (`held: true`) or a release (`held: false`) is written as. */
export function formatHold(group, { held = true, by = '', at = new Date().toISOString() } = {}) {
  const name = clean(group);
  return [
    held
      ? `**Group "${name}" held${by ? ` by ${by}` : ''}** — it takes no window until it is released.`
      : `**Group "${name}" released${by ? ` by ${by}` : ''}** — it may dispatch.`,
    '',
    ...block(HOLD_OPEN, HOLD_CLOSE, { group: name, held, ...(by ? { by } : {}), at }),
  ].join('\n');
}

/** The asks that are about this very revision — what a re-opened planner is told to act on. */
export function asksFor(state) {
  if (!state?.plan) return [];
  const current = planRevision(state.plan);
  return (state.asks || []).filter((a) => a.revision === current);
}

/**
 * Apply the plan view's structural edits to a plan, and hand back the raw plan for
 * `validatePlan` — pure, and it checks only what `validatePlan` cannot: that the bead or
 * group an edit names is in the plan at all. Every rule about what a group may *be* is left
 * to `validatePlan`, so a person's edit is refused by the same sentence a planner's would be.
 *
 *   { op: 'move',  bead, to }        the bead leaves its group and joins `to`
 *   { op: 'drop',  bead }            the bead leaves the plan; it goes on its own (`left`)
 *   { op: 'merge', groups: [a, b] }  b is folded into a: beads, PRs and files united, the
 *                                    prompts joined under each group's name
 *
 * A group an edit empties is removed, since a group of no beads is not one.
 */
export function adjustPlan(plan, ops = []) {
  const groups = (plan?.groups || []).map((g) => ({
    ...g,
    beads: [...(g.beads || [])],
    prs: [...(g.prs || [])],
    files: [...(g.files || [])],
  }));
  const left = [...(plan?.left || [])];
  const named = (name) => {
    const g = groups.find((x) => x.name === clean(name));
    if (!g) throw new Error(`the plan has no group called "${clean(name)}"`);
    return g;
  };
  const owning = (id) => {
    const g = groups.find((x) => x.beads.includes(id));
    if (!g) throw new Error(`${id} is not in any group of this plan`);
    return g;
  };
  const list = Array.isArray(ops) ? ops : [ops];
  if (!list.length) throw new Error('no change was asked for');
  for (const op of list) {
    const kind = clean(op?.op);
    if (kind === 'move') {
      const id = clean(op.bead);
      const to = named(op.to);
      const from = left.includes(id) ? null : owning(id);
      if (from === to) continue;
      if (from) from.beads = from.beads.filter((b) => b !== id);
      else left.splice(left.indexOf(id), 1);
      to.beads.push(id);
    } else if (kind === 'drop') {
      const id = clean(op.bead);
      const from = owning(id);
      from.beads = from.beads.filter((b) => b !== id);
      left.push(id);
    } else if (kind === 'merge') {
      const [a, b] = (op.groups || []).map(named);
      if (!a || !b) throw new Error('a merge names two groups');
      if (a === b) throw new Error(`"${a.name}" cannot be merged with itself`);
      a.beads.push(...b.beads.filter((id) => !a.beads.includes(id)));
      // One intended PR per repo from the two: two windows' PRs in one repo are now one
      // window's. Only the merged group is touched, so no other group's key moves.
      for (const p of b.prs) if (!a.prs.some((x) => x.repo === p.repo)) a.prs.push(p);
      a.files.push(...b.files.filter((f) => !a.files.includes(f)));
      a.prompt = `${a.prompt}\n\n**Merged in from "${b.name}":**\n\n${b.prompt}`;
      if (!a.repo && b.repo) a.repo = b.repo;
      b.beads = [];
    } else {
      throw new Error(`"${kind || '(nothing)'}" is not a change the plan view makes — move, drop or merge`);
    }
  }
  // A merge whose repos differ comes out with two PR repos, and `validatePlan` refuses it in
  // its own words — one group is one checkout.
  return {
    epic: plan?.epic,
    ...(plan?.why ? { why: plan.why } : {}),
    groups: groups.filter((g) => g.beads.length),
    ...(left.length ? { left } : {}),
  };
}

/**
 * Check a plan an agent wrote, and hand back the normalised form that gets stored.
 *
 * Throws with one sentence naming what is wrong, because the caller is bin/plan.js and its
 * caller is a session that can still fix it. Everything below is a rule about what a group
 * *is*, and the two that matter most are the last two:
 *
 * - **A group is one window, and one window is one checkout.** Since bc-l853.4 a bead names
 *   its repo and `resolveSessionRepo` opens exactly one; a group spanning two repos is a
 *   plan that cannot be carried out, and finding that at launch means an hour of agent in
 *   the wrong tree. So it is refused here, where the planner can split the group instead.
 * - **A prompt may not write the brief.** See `FORBIDDEN`.
 *
 * **What the plan is allowed to name, and how deep it reaches.** Two answers, and which one
 * is in hand decides the reach:
 *
 * - **`parents` — the export's parent edges — is the whole answer where it is given.**
 *   `isUnder` walks it, so a **grandchild is nameable exactly as a child is**, at any depth;
 *   an adopted bead is under the epic whatever its id says; and one that was reparented out
 *   is refused however much its id still looks like a member. This is the same test
 *   `unplanned` uses, and giving both the same graph is the entire point of passing it:
 *   `unplanned` walks the whole subtree, so a *ready grandchild* is a bead the plan is
 *   required to cover — and until bc-khoe.33 it was one the plan was forbidden to name.
 *   The planner was re-opened to fix something it was not allowed to fix, on a two-attempt
 *   fuse, and the beads it could not group took one window each in the most collision-prone
 *   files there are. See the note on `children` in bin/plan.js for the read that supplies it.
 * - **`children` — direct children only — is the narrower fallback for a caller with no
 *   graph.** It cannot answer for a grandchild at all: `bd children` reaches one level, so
 *   "a grandchild" and "a bead that does not exist" are the same silence to it, and admitting
 *   both would be the permissive direction on the one check that stops a group being written
 *   against a bead nobody confirmed is there. So without a graph the old rule stands, and the
 *   refusal says which question was asked — `has no child by` when the tracker answered about
 *   one level, `is not under` when the graph or the id did.
 *
 * Passing neither leaves the id, which is right for a hand-written literal in a test and
 * wrong for anything that can read a tracker.
 */
export function validatePlan(raw, { epic, children = null, parents = null } = {}) {
  const epicId = clean(epic);
  if (!epicId) throw new Error('a plan has to say which epic it is for');
  if (!raw || typeof raw !== 'object') throw new Error('that is not a plan — expected a mapping with a `groups:` list');
  const list = Array.isArray(raw) ? raw : raw.groups;
  if (!Array.isArray(list) || !list.length) throw new Error('a plan needs at least one group under `groups:`');
  if (list.length > MAX_GROUPS) {
    throw new Error(`${list.length} groups is more than one plan may name (${MAX_GROUPS}) — an epic that big wants splitting`);
  }

  const known = children === null ? null : new Set(children.map((c) => (typeof c === 'string' ? c : c?.id)).filter(Boolean));
  const names = new Set();
  const claimed = new Map();
  const groups = [];

  for (const [i, g] of list.entries()) {
    const where = `group ${i + 1}`;
    if (!g || typeof g !== 'object') throw new Error(`${where} is not a mapping`);
    const name = clean(g.name);
    if (!name) throw new Error(`${where} has no \`name:\` — a group is named so a brief can say which one it is`);
    if (names.has(name)) throw new Error(`two groups are both called "${name}"`);
    names.add(name);

    const beads = (Array.isArray(g.beads) ? g.beads : [g.beads]).map(clean).filter(Boolean);
    if (!beads.length) throw new Error(`"${name}" names no beads`);
    if (beads.length > MAX_GROUP_BEADS) {
      throw new Error(`"${name}" has ${beads.length} beads, more than one window is briefed on (${MAX_GROUP_BEADS})`);
    }
    for (const id of beads) {
      // The epic itself is not work — its children are, and a group naming it would claim
      // the epic and take the whole subtree out of every queue. That is the bc-3zo9 shape.
      if (id === epicId) throw new Error(`"${name}" names ${epicId} itself; a group is made of the epic's children`);
      // Three readings of one question, in the order of how much they can actually see:
      // the parent graph at any depth, then the tracker's own one-level answer, then the id.
      // Each outranks the one below it for the same reason — a bead adopted with
      // `bd update --parent` is a member with an unrelated id, and asking the prefix first
      // refused it before this line was ever reached.
      if (parents) {
        // The graph, at any depth. See the header: this is `unplanned`'s own test, and the
        // two answering alike is what makes a grandchild groupable rather than a bead the
        // planner is re-opened for and then refused.
        if (!isUnder(id, epicId, parents)) throw new Error(`"${name}" names ${id}, which is not under ${epicId}`);
      } else if (known) {
        if (!known.has(id)) throw new Error(`"${name}" names ${id}, which ${epicId} has no child by`);
      } else if (!isUnder(id, epicId)) {
        throw new Error(`"${name}" names ${id}, which is not under ${epicId}`);
      }
      const already = claimed.get(id);
      if (already) throw new Error(`${id} is in both "${already}" and "${name}" — a bead belongs to one group`);
      claimed.set(id, name);
    }

    const prs = (Array.isArray(g.prs) ? g.prs : g.prs ? [g.prs] : []).map((p) =>
      typeof p === 'string' ? { repo: clean(p), title: '' } : { repo: clean(p?.repo), title: clean(p?.title) }
    );
    if (!prs.length) {
      throw new Error(`"${name}" says nothing about the pull requests it will open — one \`prs:\` entry per intended PR`);
    }
    for (const p of prs) if (!p.repo) throw new Error(`a pull request in "${name}" names no repo`);
    const repos = new Set(prs.map((p) => p.repo));
    if (repos.size > 1) {
      throw new Error(
        `"${name}" opens pull requests in ${[...repos].join(' and ')} — one group is one window in one checkout, so split it`
      );
    }

    const prompt = clean(g.prompt);
    if (!prompt) throw new Error(`"${name}" has no \`prompt:\` — the prompt is what the planning was for`);
    if (prompt.length > MAX_PROMPT_CHARS) {
      throw new Error(`"${name}"'s prompt is ${prompt.length} characters, over the ${MAX_PROMPT_CHARS} a group section may carry`);
    }
    for (const bad of FORBIDDEN) {
      if (prompt.includes(bad)) {
        throw new Error(
          `"${name}"'s prompt contains "${bad}", which belongs to the generated brief — the group section is injected into that brief, not instead of it`
        );
      }
    }

    const repo = clean(g.repo) || [...repos][0] || null;
    // `touches:`, `paths:` and `surface:` alongside `files:` for the reason `declaredFiles`
    // keeps its three property names: a planner writing YAML by hand at the end of a long
    // window reaches for whichever word it was thinking in, and a spelling this silently
    // ignored would be a declaration that never fired — the one failure worse than no field.
    const files = normalizeSurface(g.files ?? g.touches ?? g.paths ?? g.surface ?? null);
    // Against the groups already accepted, so the group named as colliding is the *earlier*
    // one — which is the one the planner wrote first and is most likely to keep, and so the
    // useful half of "these two collide". Only within one repo: two groups in two checkouts
    // naming `lib/x.js` name two different files. A group that declared nothing is skipped
    // on both sides, which is what makes declaring nothing legal rather than merely quiet.
    for (const done of files.length ? groups : []) {
      if (!done.files.length) continue;
      if (repo && done.repo && repo !== done.repo) continue;
      const hits = overlap(files, done.files);
      if (!hits.length) continue;
      throw new Error(
        `"${name}" and "${done.name}" both expect to touch ${hits.map((h) => h.path).join(', ')} — ` +
          'two windows editing one file is a conflict you are deciding to create; put them in one group, ' +
          'or move the shared file to whichever of them owns it'
      );
    }

    groups.push({ name, repo, beads, prs, prompt, files });
  }

  // The planner's own account of why the work is cut this way — optional, and drawn at the
  // head of the plan view (lib/planview.js, bc-ar647.2), where a person deciding whether to
  // endorse reads it first. Not part of `groupKey` or `planRevision`: rewording the reason
  // re-gates nothing.
  const why = Array.isArray(raw) ? '' : clean(raw.why ?? raw.rationale);
  if (why.length > MAX_WHY_CHARS) {
    throw new Error(`the plan's \`why:\` is ${why.length} characters, over the ${MAX_WHY_CHARS} it may carry — say the reason, not the whole analysis`);
  }

  // Beads deliberately in no group (bc-ar647.4): what the plan view's "drop from the plan"
  // writes. Each must be a bead this plan could have named, and none may also be grouped —
  // "left out" and "in a group" are two answers to one question.
  const left = [];
  for (const id of (Array.isArray(raw) ? [] : listOfIds(raw.left)).map(clean).filter(Boolean)) {
    if (left.includes(id)) continue;
    if (id === epicId) throw new Error(`the plan leaves out ${epicId} itself, which was never a bead it could group`);
    const under = parents ? isUnder(id, epicId, parents) : known ? known.has(id) : isUnder(id, epicId);
    if (!under) throw new Error(`the plan leaves out ${id}, which is not under ${epicId}`);
    if (claimed.has(id)) throw new Error(`${id} is both in "${claimed.get(id)}" and left out of the plan`);
    left.push(id);
  }
  return { epic: epicId, ...(why ? { why } : {}), groups, ...(left.length ? { left } : {}) };
}

const listOfIds = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

/**
 * The other document this file owns: **an epic is one job.**
 *
 * bc-jvt0.4. Read `WHOLE_LABEL` above for what the three answers are and why only one of
 * them needs writing down. This is that one, and it is deliberately the smallest document
 * in the repo: an epic id, and the reason. There are no groups because there is nothing to
 * group, no `files:` because nothing reads a surface off here — lib/beadfiles.js reads it
 * off the bead's own description, and a second copy that nothing consults is a field that
 * goes stale in public — and no prompt, because the window this decision arms is an
 * ordinary worker window briefed on the epic itself.
 *
 * **A comment carrying a marked JSON block, for `parsePlan`'s three reasons** (append-only
 * so two writers cannot lose each other's work, revisions kept as history, and it renders
 * wherever the bead is already read) and for a fourth that is this document's own: the
 * reason *is* the decision, and a reason a person cannot read on the bead is a decision
 * nobody can argue with.
 */
export function parseWhole(text) {
  const body = String(text ?? '');
  const from = body.indexOf(WHOLE_OPEN);
  if (from === -1) return null;
  const to = body.indexOf(WHOLE_CLOSE, from);
  const inner = to === -1 ? body.slice(from + WHOLE_OPEN.length) : body.slice(from + WHOLE_OPEN.length, to);
  const json = inner.replace(/^\s*```(?:json)?/, '').replace(/```\s*$/, '').trim();
  if (!json) return null;
  let whole;
  try {
    whole = JSON.parse(json);
  } catch {
    return null;
  }
  if (!whole || typeof whole !== 'object' || whole.whole !== true) return null;
  return whole;
}

/**
 * The whole-job decision a thread carries: the **last** comment that parses as one.
 *
 * `planFrom`'s rule for `planFrom`'s reason — a revisited epic writes a second one and the
 * second is the decision — and the same tolerant read of the three spellings of a comment
 * body.
 *
 * **Nothing on the dispatch path calls this, and that is the point.** The survey reads the
 * `WHOLE_LABEL` label, which rides in with the `bd ready` rows it already has, so an epic
 * nobody has decided about costs no read at all. This is for a reader that wants the
 * *reason* — a card, a brief, a person — and for tests.
 */
export function wholeFrom(comments) {
  let found = null;
  for (const c of comments || []) {
    const whole = parseWhole(c?.text ?? c?.body ?? c?.comment ?? '');
    if (whole) found = whole;
  }
  return found;
}

/** The whole-job decision on an epic, or null — one `bd comments` call. See `readPlan`. */
export async function readWhole(bd, workspace, id) {
  try {
    return wholeFrom(await bd.comments(workspace, id));
  } catch {
    return null;
  }
}

/** The comment body a whole-job decision is written as. */
export function formatWhole(whole) {
  return [
    `**${whole.epic} is one job** — its advocate read it and decided it does not want splitting, ` +
      'so no children were filed and the epic is the work.',
    '',
    whole.why,
    '',
    WHOLE_OPEN,
    '```json',
    JSON.stringify(whole, null, 2),
    '```',
    WHOLE_CLOSE,
  ].join('\n');
}

/**
 * Check a whole-job decision somebody wrote, and hand back the normalised form.
 *
 * Throws with one sentence, `validatePlan`'s contract and for `validatePlan`'s reason: the
 * caller is bin/plan.js and *its* caller is a session that can still fix it. Three rules,
 * and each is a way for this document to be a lie rather than a mistake:
 *
 * - **The epic must have no children.** "Do it whole" and "its children are the work" are
 *   opposite answers to one question, and `heldByChildren` already gives the second one to
 *   any epic with something under it — so this label on an epic with children is a marker
 *   that can never take effect, written by a window that thought it had decided something.
 *   Refused here, where whoever wrote it can look again at what is already filed.
 * - **It has to say why**, and at `MIN_WHY_CHARS` of it. See that constant: this is the one
 *   document in the repo whose prose is load-bearing, because the reason is the whole of
 *   what was decided.
 * - **It may not write the brief.** `FORBIDDEN`, the same list `validatePlan` refuses a
 *   group prompt for. This text is not injected into a brief the way a group prompt is —
 *   but it is a comment on the bead a worker window is about to be opened on, and it is
 *   read there, which is close enough to the same channel to be worth the same refusal.
 */
export function validateWhole(raw, { epic, children = null } = {}) {
  const epicId = clean(epic);
  if (!epicId) throw new Error('a whole-job decision has to say which epic it is for');
  if (!raw || typeof raw !== 'object') throw new Error('that is not a decision — expected a mapping with a `whole:` key');
  const body = raw.whole === undefined ? raw : raw.whole;
  const why = clean(typeof body === 'string' ? body : (body?.why ?? body?.reason ?? ''));

  const kids = (children || []).map((c) => (typeof c === 'string' ? c : c?.id)).filter(Boolean);
  if (kids.length) {
    throw new Error(
      `${epicId} already has ${kids.length} child bead(s) (${kids.slice(0, 4).join(', ')}${kids.length > 4 ? ', …' : ''}), ` +
        'so its children are the work — a whole-job decision is only for an epic with nothing under it'
    );
  }
  if (!why) throw new Error('a whole-job decision has to say why — under `whole:`, as `why:` or as the value itself');
  if (why.length < MIN_WHY_CHARS) {
    throw new Error(
      `that reason is ${why.length} characters and the floor is ${MIN_WHY_CHARS} — the reason is the decision, ` +
        'so say what in the bead is enough to act on and why it is one change rather than several'
    );
  }
  if (why.length > MAX_WHY_CHARS) {
    throw new Error(`that reason is ${why.length} characters, and ${MAX_WHY_CHARS} is the most one may be`);
  }
  for (const phrase of FORBIDDEN) {
    if (why.includes(phrase)) {
      throw new Error(
        `the reason contains "${phrase}", which belongs to the brief a worker is given and not to this decision`
      );
    }
  }

  return { epic: epicId, whole: true, why };
}

/**
 * What this tick can actually dispatch, given a plan and the beads that are ready.
 *
 * Returns `{ groupOf, plannedInto, done }`:
 *   - `groupOf`     lead bead id → the group that window carries. One entry per group that
 *                   has ready work and nothing already running on it.
 *   - `plannedInto` every other ready bead of that group → the lead that speaks for it, so
 *                   the survey holds it rather than opening a second window in one group.
 *   - `done`        true when the tracker says **every bead the plan named has closed**, and
 *                   no live session is left anywhere in it. That is the epic's work being in
 *                   main, and it is what the promotion bead is filed on.
 *   - `unclosed`    the named beads it could not see closed — what `done` is false *because
 *                   of*, so the survey can say which beads an epic is still waiting on rather
 *                   than only that it is.
 *
 * ## Why `done` is a status check and not a queue check (bc-4bet.2)
 *
 * It used to be `!anyLive && !anyReady` — nothing running, nothing in the queue — and that
 * reads **not-ready as done**. The queue here is the survey's, built with
 * `bd.ready(..., { excludeLabels: QUEUE_EXCLUDED })`, so a bead that is `unendorsed` is not
 * in it — nor is one carrying `human` and waiting on an answer, nor one blocked behind a
 * dependency. Every one of those is open work that has never started, and every one of them
 * was indistinguishable from a group that had finished. bc-1kwl.9 is what that cost: a promotion bead filed on 2026-08-14 saying "every bead under bc-1kwl is closed, so
 * its work is in main", over an epic two of whose three named beads had never been touched.
 *
 * A promotion bead is a chore that asks a release agent for UAT and production, so a false
 * premise stated as fact on one is worse than no bead at all. The rule lib/release.js holds
 * to and lib/promote.js's own prose already claimed — *we-cannot-say settles nothing, ever* —
 * is now what the code asks: not-endorsed, dependency-blocked, and simply absent from the
 * index are all we-cannot-say, and every one of them keeps `done` false.
 *
 * `beads` is the tracker's own rows, `Map(id → {status})` — lib/ancestry.js's index, which
 * the advocate already reads once a tick and shares (`tickBeads`), so this costs no call of
 * its own. **Not passing it means not-done**, deliberately: a caller with no index cannot
 * say that anything closed, and a cold or failed `bd export` is exactly the moment a
 * default of "done" would file the bead nobody can un-say.
 *
 * **The lead is whichever of the group's beads this tick's queue reaches first, and it moves.**
 * A fixed lead would be wrong the moment it closed: the window that carried the group would
 * be gone, its remaining beads would still be pointed at a closed bead, and nothing would
 * ever open again. Recomputing it per tick means a group that lost its window picks the
 * work back up on the next one, which is the same self-healing `batchesFor` gets from
 * being recomputed rather than remembered.
 *
 * **And a live worker anywhere in the group holds all of it.** Without that the lead leaves
 * `bd ready` the instant it is claimed, the next tick's "first in the queue" is the second
 * bead of the group, and one group gets two windows — which is bc-3zo9 with a plan instead
 * of a batch. `a.workers` keyed by bead id is the same evidence `batchesFor` uses for the
 * same question.
 *
 * **Same checkout only**, exactly as `batchesFor`: a group member whose `repo` differs from
 * its lead's is left out of the brief and takes its own window in its own tree later.
 * `validatePlan` already refuses a group whose *pull requests* span repos; this is the
 * runtime half, against labels that may have been corrected since the plan was written.
 *
 * ## `groupOf`'s group carries `absent` too, and it is not the same list as `beads` (bc-ogicx.12)
 *
 * `beads` on a group is `here.slice(1)` — group members the *queue reached this tick*, same
 * repo as the lead. That is deliberately queue-scoped, same as `plannedInto` above it. A
 * member the plan named that the queue never reached is a different thing: it used to be
 * left off the group entirely, so the window carrying the group never learned it existed —
 * and a P4 member is invisible to `dispatchable` on *every* tick this way, not one, because
 * `survey` drops it before anything reads the queue. `absent` is that gap made visible:
 * every id in `group.beads` (the plan's own membership) not in `here`, each with the tracker
 * row's title and a `reasonAbsent` (above) — so a brief can tell the two kinds of missing
 * member apart rather than flattening "workable now, just below the priority floor" into the
 * same silence as "blocked behind a dependency nobody has cleared".
 */
export function dispatchable(plan, { queue = [], workers = [], beads = null, edges = null } = {}) {
  const groupOf = new Map();
  const plannedInto = new Map();
  const ready = new Map((queue || []).map((b) => [b.id, b]));
  let anyLive = false;
  let anyReady = false;

  for (const group of plan.groups) {
    const live = (workers || []).find((w) => group.beads.includes(w.id));
    if (live) {
      anyLive = true;
      // Everything of this group that is somehow also in the queue waits for that window.
      for (const id of group.beads) if (ready.has(id)) plannedInto.set(id, live.id);
      continue;
    }
    const here = group.beads.filter((id) => ready.has(id));
    if (!here.length) continue;
    anyReady = true;
    const lead = here[0];
    const leadRepo = ready.get(lead).repo ?? null;
    const members = here.slice(1).filter((id) => (ready.get(id).repo ?? null) === leadRepo);
    // Named by the plan, not reached by this tick's queue at all — the gap `absent` exists
    // to close. Same repo or not is not a question that applies to these: the queue never
    // offered them, so there is no `.repo` to compare against the lead's.
    const missing = group.beads.filter((id) => !here.includes(id));
    groupOf.set(lead, {
      name: group.name,
      prompt: group.prompt,
      prs: group.prs,
      epic: plan.epic,
      beads: members.map((id) => ({ id, title: ready.get(id).title || '' })),
      absent: missing.map((id) => {
        const reason = reasonAbsent(beads, id, { edges, group: group.beads, here });
        const row = { id, title: rowFor(beads, id)?.title || '', reason };
        // Which of the group's own beads it waits on, so the brief can say "after <it>".
        if (reason === 'group-blocked') row.after = openBlockers(beads, id, edges);
        return row;
      }),
    });
    for (const id of here.slice(1)) plannedInto.set(id, lead);
  }

  // Every bead the plan named, and which of them the tracker will not call closed. A plan
  // that names none is not a finished plan, it is a malformed one — `validatePlan` refuses
  // a group with no beads, but `readPlan` parses a comment nobody validated, so an empty
  // set here is we-cannot-say rather than nothing-left-to-do.
  const named = [...new Set(plan.groups.flatMap((g) => g.beads || []))];
  const unclosed = named.filter((id) => !isClosed(beads, id));

  return { groupOf, plannedInto, unclosed, done: !anyLive && !anyReady && named.length > 0 && !unclosed.length };
}

/**
 * Ready beads under this epic that no group names.
 *
 * This is the event a supervisor is re-entered on. A child-worker files work it found
 * (bin/file.js, `--from` its own bead), Adam endorses it from his phone, and it comes up
 * ready under an epic whose plan was written before it existed — so there is a bead nobody
 * has grouped, and the plan is out of date rather than wrong. Re-opening the planner is
 * cheap, it is bounded (it writes a plan and exits), and its state was on the bead all
 * along, which is the whole reason the supervisor does not need to have been running.
 *
 * `parents` is the export's parent edges, and without them this misses exactly the child
 * that `bd update --parent` adopted in — which is the same child `validatePlan` would then
 * refuse to let the rewritten plan name. The two have to be given the same graph or the
 * planner is re-opened to fix something it is not allowed to fix.
 *
 * Note what is deliberately *not* an event: a bead closing. A group finishing needs no
 * supervision at all — the next tick simply dispatches the next group, because
 * `dispatchable` is recomputed from the queue every time.
 */
export function unplanned(plan, queue = [], parents = null, beads = null, subPlans = null) {
  // `left` (bc-ar647.4) is a bead a person took out of the plan on purpose: it goes on its
  // own, and a planner re-opened to put it back would undo the one edit they made.
  const named = new Set([...plan.groups.flatMap((g) => g.beads), ...(plan.left || [])]);
  // A sub-epic under this one may carry a plan of its own (bc-xl7n.241). What that plan names is
  // already spoken for by a plan, so it is not loose work for this one — and this plan cannot
  // name it too without one bead living in two plans. Only a plan whose epic is really under
  // this epic counts, and only for beads that are themselves under that sub-epic.
  for (const sub of subPlans || []) {
    if (!sub?.epic || sub.epic === plan.epic || !isUnder(sub.epic, plan.epic, parents)) continue;
    for (const g of sub.groups || []) for (const id of g.beads || []) if (isUnder(id, sub.epic, parents)) named.add(id);
  }
  const rows = queue || [];
  // A sub-epic is held by its children, exactly as heldByChildren treats it (bc-xl7n.204): when
  // a descendant is named in the plan or is itself ready, the container is not loose work. It
  // cannot be grouped either — a group claiming it puts a worker above its children — so
  // reporting it re-opened the planner on every tick to rewrite a plan that was already right.
  //
  // `beads` is the tick's whole row set (bc-xl7n.206), and it is what lets a sub-epic whose only
  // open child is its promotion bead read as held: that bead carries `promote`, which the queue
  // filters out, so it is in neither `named` nor `rows`. Any unclosed descendant holds the
  // container, ready or not. A tracker that would not answer is `null` and adds nothing.
  const open = [];
  if (typeof beads?.values === 'function' && typeof beads?.get === 'function') {
    for (const [id, row] of beads) if (String(row?.status || '').toLowerCase() !== 'closed') open.push(id);
  } else if (beads && typeof beads === 'object') {
    for (const [id, row] of Object.entries(beads)) if (String(row?.status || '').toLowerCase() !== 'closed') open.push(id);
  }
  const heldByDescendant = (b) =>
    [...named, ...rows.map((r) => r.id), ...open].some((id) => id !== b.id && isUnder(id, b.id, parents));
  return rows.filter((b) => isUnder(b.id, plan.epic, parents) && !named.has(b.id) && !heldByDescendant(b));
}

/**
 * What a plan did **not** say, and what its groups look like they will collide over anyway.
 *
 * bc-zjab.1. `validatePlan` refuses two groups that declare the same file, and that refusal is
 * the one automatic check there is on a grouping — but `files:` is optional, so the check is
 * opt-out, and a plan that skipped it exits 0 with a clean summary exactly like a plan that
 * passed it. Measured on bc-y3qk on 2026-08-18: the planner declared `files:` on neither of
 * its two groups, reasoning — correctly — that a wrong declaration is a hard refusal while
 * declaring nothing is legal, and bin/plan.js agreed with it silently. So the planner reasoned
 * its way out of the only check on its own work and nothing anywhere said so.
 *
 * **Nothing here is a refusal, and `files:` stays optional.** A bead whose file surface is
 * genuinely not known yet is a real and legitimate state early in an epic — lib/beadfiles.js
 * is explicit that a missing surface must never withhold work — so making the field mandatory
 * would refuse plans for being honest. What was wrong was never that declaring nothing is
 * legal; it is that legal and unremarked were the same thing. These are the remarks.
 *
 * Two of them:
 *
 *   1. **A group that declared nothing** gets a line naming the check that did not run for it.
 *   2. **Two groups whose *derived* surfaces meet** get a line saying so — derived from the
 *      beads' own text, which is the same reading lib/beadfiles.js already does for the
 *      dispatcher's "another session is editing lib/server.js — which this bead's text names".
 *      A guess may not withhold work (bc-hrno), but it is easily good enough for a sentence.
 *
 * **The overlap test is `overlap` and is not reimplemented**, for the reason this file's header
 * gives about `validatePlan`: a plan computing overlap differently from the dispatcher would be
 * two mechanisms both believing they read one field. This adds no third reading — it asks the
 * same question of a weaker input, and says on every line which input it asked.
 *
 * The surface for a group that declared one is that declaration; for a group that did not it is
 * the union of what its beads' own rows yield. That is `surfaceOf`'s rule — declared wins
 * outright and is never merged with the guess — asked one level up, and the same argument
 * carries: a group that said what it will touch has said it, and the prose around it is
 * commentary. So a pair reaching the second loop always has at least one guessed side, because
 * a declared/declared pair that overlapped never got past `validatePlan`.
 *
 * Pure, and everything that needs a disk is a parameter — `beads` is whatever rows the caller
 * managed to read, `dirs` the checkouts a guessed path has to exist in. Both may be empty, and
 * empty means fewer notes rather than an error: a caller that could not read the tracker must
 * not turn a warning into a failure. `dirs` entries are `{ name, dir }` as the advocate's
 * `repoDirs` builds them, or bare path strings; where they carry names the list is narrowed to
 * the group's own repo, because a path named in one Globex bead exists in thirty of the
 * forty checkouts and means the one the group would be worked in.
 */
export function surfaceNotes(plan, { beads = null, dirs = [] } = {}) {
  const rows = new Map();
  if (typeof beads?.get === 'function') for (const [id, row] of beads) rows.set(id, row);
  else if (Array.isArray(beads)) for (const row of beads) if (row?.id) rows.set(row.id, row);
  else if (beads && typeof beads === 'object') for (const [id, row] of Object.entries(beads)) rows.set(id, row);

  const where = (dirs || []).map((d) => (typeof d === 'string' ? { name: null, dir: d } : d)).filter((d) => d?.dir);
  const named = where.some((d) => d.name);
  const dirsFor = (repo) => (named && repo ? where.filter((d) => d.name === repo) : where).map((d) => d.dir);

  const notes = [];
  const seen = [];

  for (const g of plan.groups || []) {
    const declared = (g.files || []).length > 0;
    if (!declared) {
      notes.push(
        `"${g.name}" declares no \`files:\`, so the check that no two groups are sent at one file did not run for it — ` +
          'legal, since a surface nobody knows yet is a real state, but not the same as having passed it'
      );
    }
    // The whole row where the caller had one, and nothing where it did not: a bead the tracker
    // would not hand over is a bead whose surface cannot be guessed, which is a quieter answer
    // rather than a wrong one.
    const here = declared ? [] : dirsFor(g.repo);
    const derived = declared
      ? []
      : [...new Set((g.beads || []).flatMap((id) => surfaceOf(rows.get(id) || null, here).files))];
    seen.push({ name: g.name, repo: g.repo, files: declared ? g.files : derived, declared });
  }

  for (const [i, g] of seen.entries()) {
    if (!g.files.length) continue;
    // Against the groups already passed, so the group named second is the *earlier* one —
    // `validatePlan`'s order, and for its reason: the earlier one is what the planner wrote
    // first and is most likely to keep, so it is the useful half of "these two collide".
    for (const done of seen.slice(0, i)) {
      if (!done.files.length || (g.declared && done.declared)) continue;
      if (g.repo && done.repo && g.repo !== done.repo) continue;
      const hits = overlap(g.files, done.files);
      if (!hits.length) continue;
      const how =
        g.declared || done.declared
          ? `"${g.declared ? g.name : done.name}" declared that and "${g.declared ? done.name : g.name}" was read off its beads' own text`
          : "neither declared a surface, so both were read off their beads' own text";
      notes.push(
        `"${g.name}" and "${done.name}" both look like they touch ${hits.map((h) => h.path).join(', ')} — ` +
          `${how}, which makes this an observation and not a refusal; declare \`files:\` on both if it is right`
      );
    }
  }

  return notes;
}
