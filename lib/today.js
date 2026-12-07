/**
 * What needs you today — the band at the top of the inbox. bc-ip8t0.6.
 *
 * **The failure this exists for.** Urgency in the inbox was a sort order and nothing
 * more: priority first, then age. On 2026-11-29 the beadcause inbox held 81 items, 31 of
 * them P1 and three P0s from August, so 42% of the list claimed to be urgent and the
 * number had stopped telling anybody where to look. Merge cards were answered in a median
 * of four days; everything else in a median of 38.
 *
 * So the band is defined **by consequence rather than by the priority number**. A row is
 * in it for exactly one of three reasons, checked in this order so a row that is two of
 * them says the one that matters most:
 *
 * - **`p0`** — a question at P0. The one priority that still means "now", kept because it
 *   is the tracker's own word for an outage and the band must never be the place a P0 is
 *   hidden from.
 * - **`merge`** — a delivery card: a worker's branch handed back to you to merge. Finished
 *   work that is not true until you tap, and the card the inbox already proves you answer.
 * - **`blocking`** — a question that live work is parked behind with a `blocks` edge: an
 *   agent asked (`bin/ask.js --blocks`) and stopped, or a bead was made to wait on your
 *   answer. Nothing else can pick that work up until you do, which is the definition of
 *   consequence this band is for.
 *
 * Everything else is ambient. It is still listed, filtered and counted exactly as before;
 * it is simply not claimed to be today's.
 *
 * **Questions only.** A row that is already with an agent (`awaitingAgent` — you replied)
 * is not waiting on you, and an agent-side bead is a report about work rather than a
 * request of you, so neither is ever in the band whatever its priority.
 *
 * **Why `blocking` is computed here, from the agent sweep, and not read off
 * `dependentCount`.** That field is on every question and was `0` on all 81 rows, because
 * the sweep behind questions is `bd human list --json`, and that command's rows carry no
 * `dependent_count` at all (checked against bd on 2026-11-29: eleven keys, none of them a
 * count). The agent sweep is `bd list`, whose rows do carry `dependencies` — each live bead
 * names what it waits on — and lib/server.js already keeps that sweep warm on a clock. So
 * the edge is read from the side that has it, inverted once, at no extra `bd` spawn.
 */

/** The three reasons, in the order they are tested and drawn. */
export const TODAY_REASONS = ['p0', 'merge', 'blocking'];

/** Statuses of a bead that is still work — anything a question can be holding up. */
const LIVE = new Set(['open', 'in_progress', 'blocked']);

/**
 * The `blocks` edges out of a raw `bd list` row, as the ids it waits on.
 *
 * `[]` for a row with none — the overwhelming case, and the one the inbox payload must not
 * pay for, which is why lib/server.js only puts this on a row when it is non-empty.
 * `parent-child`, `discovered-from` and the rest are not waits: a child is not blocked by
 * its parent's question, and a bead filed while working another is not parked behind it.
 */
export function blockedByOf(row) {
  const deps = Array.isArray(row?.dependencies) ? row.dependencies : [];
  const ids = deps.filter((d) => d && d.type === 'blocks' && d.depends_on_id).map((d) => String(d.depends_on_id));
  return [...new Set(ids)];
}

/**
 * Invert the agent sweep: for each `workspace/id`, the live beads waiting on it.
 *
 * Takes the inbox's own agent rows (`agentBeads` in lib/server.js), which carry
 * `blockedBy` when they have any. Edges never cross a workspace — a `bd` dependency is
 * inside one tracker — so the key is the dependent's own workspace and the blocker's id.
 */
export function waitersIndex(agentRows) {
  const index = new Map();
  for (const r of agentRows || []) {
    if (!r || !LIVE.has(String(r.status || 'open'))) continue;
    for (const id of r.blockedBy || []) {
      const key = `${r.workspace}/${id}`;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ id: r.id, status: r.status || 'open', title: r.title || r.id });
    }
  }
  return index;
}

/**
 * Why this row is in the band, or `null` for ambient.
 *
 * `waiting` is the row's entry in `waitersIndex` (or the `waiting` already on it).
 */
export function todayReason(q, waiting = q?.waiting) {
  if (!q || q.agent || q.session || q.jira || q.awaitingAgent) return null;
  if (q.priority !== null && q.priority !== undefined && q.priority !== '' && Number(q.priority) === 0) return 'p0';
  if (q.delivery && !q.proposal) return 'merge';
  if (Array.isArray(waiting) && waiting.length) return 'blocking';
  return null;
}

/**
 * Put `waiting` and `today` on each question, in place, and return the list.
 *
 * `waiting` only where something is — an absent field is what an old client expects, and
 * the inbox payload is rebuilt on every parked phone's poll. `dependentCount` is filled in
 * from the same edges where the sweep left it at zero, so the `blocks N` pill the cards
 * already draw finally says something; it is never lowered, because a count bd *did*
 * report may include dependents that are not live agent beads (another question, say).
 */
export function markToday(questions, agentRows) {
  const index = waitersIndex(agentRows);
  for (const q of questions || []) {
    const waiting = index.get(q.key) || null;
    if (waiting) {
      q.waiting = waiting;
      if (!(Number(q.dependentCount) >= waiting.length)) q.dependentCount = waiting.length;
    }
    q.today = todayReason(q, waiting);
  }
  return questions;
}
