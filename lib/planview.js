/**
 * An epic's plan, as something to look at — bc-ar647.2.
 *
 * lib/plan.js owns what a plan *is*: groups of beads, each one window in one checkout, with
 * the prompt that window is handed, the pull requests it intends and the files it expects
 * to touch. What nothing drew until now is everything a person reading one on a phone
 * wants to know *about* it: which groups can start at once and which wait for another,
 * where each group has got to, whether the plan is waiting for them, and what changed
 * since the last plan the planner wrote on the same bead. This file is that read model,
 * and public/planview.js draws it. It decides nothing the daemon acts on.
 *
 * **Stages come from the beads, not from the planner.** A plan has no ordering field and
 * this does not invent one: group B is drawn after group A when some bead in B depends
 * (`blocks`) on some bead in A, which is the same edge `bd ready` holds B back on. Groups
 * no edge orders share a stage, and those are the parallel lanes. A cycle — which bd
 * should not allow, and a hand-edited graph can still carry — is not followed round; the
 * groups in it are drawn where the first visit put them.
 *
 * **Progress is four steps, each read off something already written.**
 *
 *   planned     nothing below has happened yet.
 *   dispatched  the advocate stamped the group's `dispatched:` label on a bead of it
 *               (lib/advocate.js `dispatchLabel`), or a bead of it is in progress.
 *   pr          a bead of it is parked behind an open merge-bead — bin/deliver.js's
 *               record that a pull request is open and queued.
 *   merged      every bead of it is closed.
 *
 * The merge-beads are found through the work beads' own `blocks` edges, so this asks the
 * tracker twice (the plan's beads, then whatever they depend on) and never lists the
 * whole queue. A bead delivered before bin/deliver.js parked work behind a merge-bead
 * simply shows no pull request; closing is still what says it merged.
 *
 * **Endorsement** is bc-ar647.1's: a comment naming each endorsed group by `groupKey`, read
 * here through `planStateFrom`. A group is endorsed when any endorsement names its key, so
 * a revision re-gates only the groups it changed — and this draws exactly that. `gated`
 * false (the space does not wait, `planGateFor`) reads as `ungated` whatever is written.
 * A declined revision (bc-ar647.3) reads as `declined`, and bc-ar647.4 adds the rest of
 * what the plan view writes: which groups a person is holding (`held`), what they have asked
 * the planner to change about this revision (`asks`), and the beads left out of every group
 * (`left`).
 *
 * **A revision is the previous plan comment on the same bead.** lib/plan.js reads the
 * last one that parses as the plan; the one before it is what it replaced. The diff is
 * by group name, because the name is what a planner keeps when it re-plans: added,
 * removed, and for a group in both, which of its fields moved.
 */
import { asksFor, groupKey, parsePlan, planRevision, planStateFrom, PLAN_OPEN } from './plan.js';
import { dispatchLabel } from './advocate.js';
import { isMergeBead, mergeSpec } from './mergebead.js';

/** The steps a group goes through, in order. The client draws them as a strip. */
export const PROGRESS = ['planned', 'dispatched', 'pr', 'merged'];

/** The fields of a group a revision is compared on. `name` is the key, so it is not one. */
const DIFF_FIELDS = ['repo', 'beads', 'prs', 'prompt', 'files'];

const textOf = (c) => String(c?.text ?? c?.body ?? c?.comment ?? '');

/**
 * Every plan on the thread, oldest first, each with the prose it was written above and
 * when. lib/plan.js's `planFrom` is the last of these; this keeps the rest.
 */
export function plansFrom(comments) {
  const out = [];
  for (const c of comments || []) {
    const text = textOf(c);
    const plan = parsePlan(text);
    if (!plan) continue;
    out.push({
      plan,
      prose: text.split(PLAN_OPEN)[0].trim(),
      at: c?.created_at || c?.createdAt || null,
      by: c?.author || null,
    });
  }
  return out;
}

const listOf = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What moved between two plans, by group name. Null when there is nothing to compare. */
export function planDiff(before, after) {
  if (!before || !after) return null;
  const was = new Map((before.groups || []).map((g) => [g.name, g]));
  const now = new Map((after.groups || []).map((g) => [g.name, g]));
  const added = [...now.keys()].filter((n) => !was.has(n));
  const removed = [...was.keys()].filter((n) => !now.has(n));
  const changed = [];
  for (const [name, g] of now) {
    const old = was.get(name);
    if (!old) continue;
    const fields = DIFF_FIELDS.filter((f) => !same(old[f], g[f]));
    if (!fields.length) continue;
    const beadsIn = listOf(g.beads).filter((b) => !listOf(old.beads).includes(b));
    const beadsOut = listOf(old.beads).filter((b) => !listOf(g.beads).includes(b));
    changed.push({ name, fields, beadsIn, beadsOut });
  }
  return { added, removed, changed, same: !added.length && !removed.length && !changed.length };
}

/**
 * Stage per group index: 0 for a group nothing orders, otherwise one more than the
 * latest group it waits on. `deps` is bead id → the ids it depends on (`blocks` only).
 */
export function stagesOf(groups, deps) {
  const owner = new Map();
  groups.forEach((g, i) => listOf(g.beads).forEach((b) => owner.has(b) || owner.set(b, i)));
  const after = groups.map((g, i) => {
    const set = new Set();
    for (const b of listOf(g.beads)) {
      for (const d of deps.get(b) || []) {
        const j = owner.get(d);
        if (j !== undefined && j !== i) set.add(j);
      }
    }
    return set;
  });
  const stage = new Array(groups.length).fill(null);
  const visiting = new Set();
  const visit = (i) => {
    if (stage[i] !== null) return stage[i];
    if (visiting.has(i)) return 0;
    visiting.add(i);
    let s = 0;
    for (const j of after[i]) s = Math.max(s, visit(j) + 1);
    visiting.delete(i);
    stage[i] = s;
    return s;
  };
  groups.forEach((_, i) => visit(i));
  return { stage, after: after.map((s) => [...s].sort((a, b) => a - b)) };
}

const blocksOf = (row) =>
  (row?.dependencies || [])
    .filter((d) => d && (d.type || 'blocks') === 'blocks' && d.depends_on_id && d.depends_on_id !== row.id)
    .map((d) => d.depends_on_id);

/**
 * The view, from what the tracker said. Pure, so the suite can hand it rows.
 *
 *   comments  the epic's thread, oldest first.
 *   rows      `bd list --id` rows for the beads the plan names (labels and dependencies).
 *   deps      rows for whatever those beads depend on — the merge-beads live here.
 *   gated     whether this workspace's space waits for an endorsement; null if unknown.
 */
export function planView({ epic, comments = [], rows = [], deps = [], gated = null } = {}) {
  const plans = plansFrom(comments);
  if (!plans.length) {
    const marked = (comments || []).some((c) => textOf(c).includes(PLAN_OPEN));
    return { epic, plan: null, unreadable: marked };
  }
  const cur = plans[plans.length - 1];
  const prev = plans.length > 1 ? plans[plans.length - 2] : null;
  const plan = cur.plan;
  const groupsIn = Array.isArray(plan.groups) ? plan.groups : [];

  const byId = new Map(rows.filter(Boolean).map((r) => [r.id, r]));
  const depRow = new Map(deps.filter(Boolean).map((r) => [r.id, r]));
  const depsOf = new Map([...byId].map(([id, r]) => [id, blocksOf(r)]));
  const { stage, after } = stagesOf(groupsIn, depsOf);

  // bc-ar647.1's endorsement: `planStateFrom` reads every endorsement comment, and a
  // group is endorsed if any of them names its key.
  const state = planStateFrom(comments);
  const endorsedKeys = state.endorsed;
  const revision = planRevision(plan);

  const groups = groupsIn.map((g, i) => {
    const beads = listOf(g.beads).map((id) => {
      const r = byId.get(id);
      return { id, title: r?.title || '', status: r ? String(r.status || 'open') : null };
    });
    const label = dispatchLabel(g.name);
    const dispatched = beads.some((b) => {
      const r = byId.get(b.id);
      return (r?.labels || []).includes(label) || b.status === 'in_progress';
    });
    // Each merge-bead one of this group's beads is parked behind, open or closed.
    const pulls = [];
    for (const b of beads) {
      for (const d of depsOf.get(b.id) || []) {
        const m = depRow.get(d);
        if (!m || !isMergeBead(m)) continue;
        const spec = mergeSpec(m);
        if (!spec || spec.error) continue;
        if (pulls.some((p) => p.number === spec.number && p.repo === spec.repo)) continue;
        pulls.push({
          bead: b.id,
          number: spec.number,
          url: spec.url || null,
          repo: spec.repo || null,
          state: m.status === 'closed' ? 'closed' : 'open',
          queue: m.id,
        });
      }
    }
    const known = beads.filter((b) => b.status);
    const merged = known.length > 0 && known.length === beads.length && known.every((b) => b.status === 'closed');
    const progress = merged ? 'merged' : pulls.some((p) => p.state === 'open') ? 'pr' : dispatched ? 'dispatched' : 'planned';
    const key = groupKey(g);
    return {
      name: g.name,
      repo: g.repo || null,
      prompt: String(g.prompt || ''),
      prs: listOf(g.prs).map((p) => (typeof p === 'string' ? { repo: p, title: '' } : { repo: p?.repo || g.repo || null, title: p?.title || '' })),
      files: listOf(g.files),
      beads,
      done: beads.filter((b) => b.status === 'closed').length,
      progress,
      pulls,
      stage: stage[i],
      after: after[i].map((j) => groupsIn[j].name),
      key,
      endorsed: endorsedKeys.has(key),
      held: state.held.has(g.name),
    };
  });

  const prs = groups.reduce((n, g) => n + g.prs.length, 0);
  const repos = [...new Set(groups.flatMap((g) => g.prs.map((p) => p.repo).concat(g.repo || [])).filter(Boolean))];
  const waiting = groups.filter((g) => g.endorsed === false && g.progress !== 'merged').length;
  const endorsement = gated === false
    ? 'ungated'
    : state.declined.has(revision)
    ? 'declined'
    : waiting === 0
    ? 'endorsed'
    : groups.some((g) => g.endorsed)
    ? 'partly'
    : 'waiting';

  const stages = [];
  groups.forEach((g, i) => (stages[g.stage] ||= []).push(i));

  return {
    epic,
    plan: { epic: plan.epic || epic },
    // The planner's own reasoning, when it wrote one; otherwise the prose above the block,
    // which is lib/plan.js's generated summary and is better than nothing.
    why: String(plan.why || plan.rationale || '').trim() || null,
    prose: cur.prose || null,
    at: cur.at,
    revision,
    revisions: plans.length,
    // bc-ar647.4: asks still waiting on the planner for this revision, and the beads a
    // person took out of every group.
    asks: asksFor(state).map(({ kind, group, ask, by, at }) => ({ kind, group: group || null, ask, by: by || null, at: at || null })),
    left: Array.isArray(plan.left) ? plan.left : [],
    diff: prev ? { at: prev.at, ...planDiff(prev.plan, plan) } : null,
    endorsement,
    waiting,
    totals: { groups: groups.length, prs, repos: repos.length, repoNames: repos, beads: groups.reduce((n, g) => n + g.beads.length, 0) },
    stages: stages.map((s) => s || []),
    groups,
  };
}

/**
 * The view for one epic, off the tracker: the thread, then the plan's beads, then what
 * they depend on. Three `bd` calls, all reads.
 */
export async function readPlanView(bd, ws, epic, { gated = null } = {}) {
  const comments = await bd.comments(ws, epic);
  const plans = plansFrom(comments);
  const ids = [...new Set(plans.length ? plans[plans.length - 1].plan.groups.flatMap((g) => listOf(g.beads)) : [])];
  const rows = ids.length ? await bd.listIds(ws, ids) : [];
  const depIds = [...new Set(rows.flatMap(blocksOf))].filter((id) => !ids.includes(id));
  const deps = depIds.length ? await bd.listIds(ws, depIds) : [];
  return planView({ epic, comments, rows, deps, gated });
}
