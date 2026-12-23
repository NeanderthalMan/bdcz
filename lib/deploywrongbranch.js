/**
 * A checkout on the wrong branch, said on a card rather than only in the deploy log
 * (bc-xl7n.335).
 *
 * `scripts/deploy-runner.mjs` fast-forwards whatever branch the checkout has checked
 * out. bc-xl7n.316 was a session leaving beadcause's main checkout on its feature branch
 * for two days: every deploy failed as "cannot fast-forward", the failure reached the
 * log and a one-off push, and nobody connected it to the branch until a session filed
 * .316 by hand. lib/ffstuck.js does not catch this and is right not to — `landLocally`
 * moves the base ref without a working tree when another branch is checked out, so the
 * base is never behind.
 *
 * So the runner now checks the branch before merging and, when it is not the base,
 * fails with `wrongBranch` on the record. The daemon, which is the process with a
 * tracker, reads that as it announces the record (lib/poller.js `settleDeploys`) and
 * calls `raiseWrongBranchCard`: **one** `human` card per checkout and branch, adopted
 * rather than doubled while it is open. A later deploy of the same checkout that goes
 * through closes it (`clearWrongBranchCards`), so a later slip gets a fresh card.
 *
 * Its own module rather than a part of lib/deploy.js because the runner imports
 * `DETACHED` from here, and the runner is a separate, expendable process that should not
 * load the daemon's configuration to learn one string.
 */
import path from 'node:path';

import { CARD_LABEL } from './card.js';

/** What `wrongBranch` says when HEAD is detached: there is no branch to name. */
export const DETACHED = '(detached HEAD)';
/** The label that finds these cards again. */
export const WRONG_BRANCH_LABEL = 'deploy-wrong-branch';
/** P2, the cap on anything filed unasked — the same as lib/ffstuck.js. */
const CARD_PRIORITY = 2;

/** The checkout's own suffix on every title, which is how the clear finds its cards. */
const whereTag = (dir) => `(${dir})`;

/** Fixed per checkout and branch, so the title is the dedupe key. */
export const wrongBranchTitle = (rec) =>
  `${path.basename(String(rec.dir || ''))}: deploys stopped — checked out on ${rec.wrongBranch}, not ${rec.base} ${whereTag(rec.dir)}`;

export function wrongBranchCard(rec) {
  const detached = rec.wrongBranch === DETACHED;
  const on = detached ? 'a detached HEAD' : `branch \`${rec.wrongBranch}\``;
  return `## \`${rec.dir}\` is on ${on}, not \`${rec.base}\`

Deploy \`${rec.id}\` of ${rec.workspace}${rec.repo ? ` · ${rec.repo}` : ''} stopped before merging anything:
a deploy fast-forwards whichever branch is checked out, and this one is not \`${rec.base}\`.
Every deploy of this checkout will stop the same way until it is switched back, so
merged work is not going live.

Usually a session checked its own branch out in the main checkout instead of a worktree
(bc-xl7n.316). Check \`git -C ${rec.dir} status\` and that ${detached ? 'the commit HEAD is on' : 'the branch'} has
nothing that is not already pushed, then:

\`\`\`
git -C ${rec.dir} checkout ${rec.base}
\`\`\`

This card closes itself on the next deploy of this checkout that goes through.

\`\`\`decision
question: "${path.basename(String(rec.dir))} is checked out on ${detached ? 'a detached HEAD' : rec.wrongBranch}, so deploys stop. Switch it back?"
options:
  - id: noted
    label: Noted — I will switch it back
    response: "Noted: the checkout will be switched back to ${rec.base} by hand, and the next deploy will run."
    hint: Closes this; no second card for this branch while it stays open
\`\`\`
`;
}

/**
 * The workspace object `bd` takes, found by the name the record carries. The record
 * only has `rec.workspace`, a name; every `bd` call wants `{ name, dir }`. Done here,
 * not at the call site in lib/poller.js, because passing the name (or nothing) is
 * exactly how the card stopped filing (bc-xl7n.368), and only this module is tested
 * (bc-xl7n.370.1). `null` when the name is in none of them.
 */
export const workspaceFor = (workspaces, rec) =>
  (Array.isArray(workspaces) ? workspaces : []).find((w) => w && typeof w === 'object' && w.name === rec?.workspace) || null;

/**
 * File this record's card, or adopt the open one with the same title. Returns
 * `{ action, card }`: `filed`, `held`, `skipped` (not a wrong-branch record) or `failed`
 * (with `why`) — including when the open cards cannot be read, since filing blind could
 * double one. Overlapping calls for the same workspace and title file at most one card:
 * the later ones wait for the first and come back `held` on its card.
 * `opts.workspace` is the workspace object `{name, dir}` bd needs, not `rec.workspace`'s
 * name string (bc-xl7n.368).
 * Never throws: it runs beside the announcement and may not cost it anything.
 */
export async function raiseWrongBranchCard(bd, rec, opts = {}) {
  if (!rec?.wrongBranch || !rec.workspace || !rec.dir) return { action: 'skipped', card: null };
  // The daemon fires this unawaited per announced record (lib/poller.js `settleDeploys`),
  // and the title dedupe below is list-then-create. Two records for the same checkout and
  // branch settled in one sweep would both list before either creates and file two cards,
  // so a call that finds one already in flight for this workspace and title waits for it
  // and adopts its card instead (bc-xl7n.344.2).
  const key = `${rec.workspace}\u0000${wrongBranchTitle(rec)}`;
  const running = inFlight.get(key);
  if (running) {
    const first = await running;
    return first.action === 'filed' ? { action: 'held', card: first.card } : first;
  }
  const mine = raiseOnce(bd, rec, opts);
  inFlight.set(key, mine);
  try {
    return await mine;
  } finally {
    if (inFlight.get(key) === mine) inFlight.delete(key);
  }
}

/** The raise in progress per workspace and title; see `raiseWrongBranchCard`. */
const inFlight = new Map();

/**
 * `opts.workspaces` is the daemon's configured list (`cfg.workspaces`); the record's own
 * workspace is looked up in it by name (`workspaceFor`).
 */
async function raiseOnce(bd, rec, { homeIn = null, workspaces } = {}) {
  try {
    const workspace = workspaceFor(workspaces, rec);
    if (!workspace) throw new Error(`no configured workspace named "${rec.workspace}"`);
    const title = wrongBranchTitle(rec);
    // No `.catch(() => [])` here: a failed dedupe read (a Dolt lock) is not "no card open",
    // and filing on it would double a card that is still open. It fails instead (bc-xl7n.344.1).
    const open = ((await bd.listLabel(workspace, WRONG_BRANCH_LABEL)) || []).find((b) => b?.title === title);
    if (open?.id) return { action: 'held', card: open.id };
    const home = homeIn || (await import('./homing.js')).homeIn;
    const { parent } = await home(bd, workspace, {});
    const card = await bd.create(workspace, {
      title,
      body: wrongBranchCard(rec),
      priority: CARD_PRIORITY,
      type: 'task',
      labels: ['human', CARD_LABEL, WRONG_BRANCH_LABEL],
      parent,
    });
    return card ? { action: 'filed', card } : { action: 'failed', card: null, why: 'the tracker gave back no id' };
  } catch (err) {
    return { action: 'failed', card: null, why: String(err?.message || err).split('\n')[0] };
  }
}

/**
 * A deploy of this checkout went through, so whatever branch it was stuck on is behind
 * it: close every open wrong-branch card for the same directory. `workspaces` is the
 * daemon's configured list; the record's is found in it by name. Returns the ids closed.
 * Never throws.
 */
export async function clearWrongBranchCards(bd, rec, workspaces) {
  const closed = [];
  try {
    const workspace = workspaceFor(workspaces, rec);
    // Only a deploy that pulled checked the branch; one with `pull: false` says nothing about it.
    if (!workspace || !rec?.workspace || !rec.dir || rec.status !== 'ok' || !rec.plan?.pull) return closed;
    const open = (await bd.listLabel(workspace, WRONG_BRANCH_LABEL).catch(() => [])) || [];
    for (const b of open) {
      if (!b?.id || !String(b.title || '').endsWith(` ${whereTag(rec.dir)}`)) continue;
      try {
        await bd.close(workspace, b.id, `Deploy ${rec.id} of ${rec.dir} went through on ${rec.base || 'its base'}. Nothing needed you.`);
        closed.push(b.id);
      } catch {
        /* already closed by a tap is as good as closed */
      }
    }
  } catch {
    /* see above */
  }
  return closed;
}
