/**
 * Where a bead sits in the tree, read from its id and this tick's export:
 * `isDescendantOf` (the dotted-id rule), `hasChildrenIn` and `ancestorsOf`.
 *
 * Moved out of lib/advocate.js unchanged (bc-xhswd), so that file is smaller and fewer
 * branches edit the same one. lib/advocate.js imports these back and re-exports the ones
 * it exported.
 */

/**
 * Is `id` underneath `ancestor` in the bead hierarchy?
 *
 * bd puts hierarchy in the id: a child of `bc-3zo9` is `bc-3zo9.1`, its own child is
 * `bc-3zo9.1.4`. That is the same fact `namesBead` in lib/reap.js leans on, and it is
 * worth leaning on here because the alternative — asking bd for the parent of every
 * ready bead — is a call per bead per tick to learn something already written down.
 *
 * The dot is required rather than a bare prefix, for the reason reap.js gives: without
 * it `bc-3z` would swallow `bc-3zo9`, and an advocate would hold back work on the
 * strength of two ids that merely start alike.
 *
 * **And it is not, on its own, the question this file asks — bc-b2k.2.** `bd update <bead>
 * --parent=<epic>` moves the edge and renumbers nothing, so an *adopted* child keeps a flat
 * id and this answers no about a bead the tracker says is underneath. Every subtree
 * question here — the worker/epic overlap guards, batch membership, the queue holds, the
 * pause fan-out — goes through `underEffort` (lib/plan.js's `isUnder`) with this tick's parent
 * edges, so the id is the fallback rather than the answer. What is left for this one is the
 * *statement of the id fact*: it is what `ancestorsOf` below and `withoutPausedEfforts` lean
 * on where a graph is deliberately not read, and what test/epicqueue.mjs pins the dot rule
 * against.
 */
export const isDescendantOf = (id, ancestor) => Boolean(id && ancestor && String(id).startsWith(`${ancestor}.`));

/**
 * Every id this tick's export has filed *something* under — a `Set`, built once per index.
 *
 * The cheap half of `heldByChildren`'s third check since bc-xl7n.137, and cheap is the
 * whole reason it exists. That check asks `bd children`, which is a subprocess, and the
 * rule it now enforces — *a parent with an open child is not work, whatever it is typed
 * as* — would otherwise ask it of **every** ready row on every tick rather than of the
 * handful of epics. So the export the tick has already paid for answers "could this bead
 * possibly have children" for free, and only a `true` costs a call. Measured in the
 * beadcause workspace on 2026-08-28: 331 open beads, of which 5 are non-epics with any
 * child at all.
 *
 * Keyed on the `parents` map itself rather than on the workspace, so it cannot outlive the
 * index it summarises: `bd.graph` builds a fresh `Map` on every export and the old one is
 * collected with its `Set` still attached to it. A cache keyed on a name would have to be
 * invalidated by somebody, and the somebody is exactly what a stale hold hides behind.
 *
 * `false` where there is no index — a tracker that would not answer holds nothing back,
 * which is the direction every other unanswerable question in this file takes.
 */
const CHILD_BEARING = new WeakMap();
export const hasChildrenIn = (parents, id) => {
  if (!parents?.size || !id) return false;
  let set = CHILD_BEARING.get(parents);
  if (!set) {
    set = new Set(parents.values());
    CHILD_BEARING.set(parents, set);
  }
  return set.has(String(id));
};

/**
 * Everything above a bead in the hierarchy — `x-1.2.3` → `['x-1.2', 'x-1']`, nearest
 * first — read off the id for the same reason `isDescendantOf` is.
 *
 * The other direction from `isDescendantOf`, and the reason it exists separately is that
 * the questions are asked of different things: that one is handed a candidate and asks
 * whether it is below a bead this process already knows about, which is a comparison. This
 * one is handed a bead and asks *what to go and read* — the ids of the beads whose labels
 * might say another machine is already in this subtree. There is no list to compare
 * against there, so the ids have to be produced rather than filtered.
 *
 * Nearest first, because the nearest holder is the more useful one to name on the card:
 * "x-1.2 is above it" points at the window actually doing the work, where the epic three
 * levels up would only point at the tree. And empty for a bead with no parent, which is
 * most beads — see `leaseHolderAbove` on why that emptiness is what makes this affordable.
 */
export const ancestorsOf = (id) => {
  const out = [];
  let cur = String(id || '');
  for (;;) {
    const cut = cur.lastIndexOf('.');
    // `<= 0` and not `< 0`: a leading dot is not a hierarchy, it is a malformed id, and
    // slicing it to the empty string would produce an "ancestor" every bead is under.
    if (cut <= 0) return out;
    cur = cur.slice(0, cut);
    out.push(cur);
  }
};
