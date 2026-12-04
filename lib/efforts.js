/**
 * Efforts — the home page's read model: one row per piece of work somebody owns, with
 * enough on it to say how far along it is (bc-kaxkj).
 *
 * Adam: "a simple home page with cards for each effort assigned/owned by selected user
 * (defaults to self, but includes all active git users in the org) … this should help
 * give us indication of overall effort completed vs expected/remaining."
 *
 * ## What an effort is
 *
 * The top of a family — a bead with no parent — that is either typed `epic` or has
 * children. That is lib/docket.js's `epicsFrom` rule widened by one clause: an epic filed
 * a minute ago has no children yet and is still somebody's effort, so it has a card. A
 * childless *task* at the top of the tree is not an effort — it is one bead, and the
 * daemon's own P0 crash reports are exactly that shape — so it stays off this page,
 * unless it carries `EFFORT_LABEL`, which is how `/bdcz` files a root a person asked for.
 *
 * ## …or the family of a bead you are working right now
 *
 * The second way in (bc-wdize — Adam: "A bead that is in progress and assigned to you is
 * presented to your Efforts under its parent. ie anything in progress should be tracked
 * under an effort card."). For each bead whose status is `in_progress` and whose
 * `assignee` is one of your handles (`meHandles`), the walk goes up `parents` to the top
 * (`rootOf`) and that root's card is put on your board. The bead lives *inside* the card:
 * there is never a card per child, and an effort with several of your in-progress beads
 * under it is still one card. The row lists them in `inProgressMine` (ids) and the handles
 * they are assigned to in `inProgressAs`. A parentless, childless bead is its own root, so
 * it gets a card even though it is no epic. Only *your* handles: a teammate's claim does
 * not pull their efforts onto anybody's board.
 *
 * ## Who owns it is the `owner:` label — plus your in-progress work inside it
 *
 * `ownersOn` from lib/ownership.js, the same reading the inbox board makes. `holdersOf`
 * adds `inProgressAs` to that for `owner=me` and the people list, so an effort somebody
 * else owns still shows on your board while you are working a bead in it — and still
 * shows on theirs. The `owner:` label itself is never rewritten.
 *
 * ## Why the counts are children, not the family
 *
 * `progressOf` in lib/docket.js counts the root as one of the family, which is right for a
 * docket and wrong for a progress bar: an epic that is "1 of 8 closed" because its own row
 * is open says nothing. Here the root is the effort and its descendants are the work.
 *
 * ## Pace, and what it does not claim
 *
 * The fortnight's closes, as a weekly rate, and the remaining count divided by it. It is
 * labelled a pace, never a forecast — a bead can be an afternoon or a fortnight, and the
 * page says "at the last two weeks' pace" in as many words. With no closes in the window
 * there is no rate, and `etaDays` is `null` rather than infinity.
 *
 * Pure apart from `gitAuthors`, which is the one call that touches a disk, so the suite
 * can drive everything else off a string of JSONL.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as cache from './cache.js';
import { childrenFrom } from './ancestry.js';
import { familyOf, rootOf } from './docket.js';
import { isEpic, ownersOn } from './ownership.js';
import { meHandles, normalizeHandle } from './addressee.js';
import { PLANNED_LABEL } from './plan.js';

const run = promisify(execFile);

/** The window the pace is measured over. */
export const PACE_DAYS = 14;

/** How far back a commit still makes somebody an "active" author. */
export const ACTIVE_DAYS = 90;

/**
 * The label that makes a parentless bead an effort card even before it has children.
 *
 * `/bdcz` files what Adam asked for as a root (skills/bdcz/file.mjs), usually a task with
 * no children yet; without this it would be one bead at the top of the tree and off the
 * page, which is the rule that keeps the daemon's P0 crash reports off it. A label rather
 * than a type change, because the bead is still a task — it is somebody's effort because
 * a person filed it as one, not because it is an epic.
 */
export const EFFORT_LABEL = 'effort';

const hasEffortLabel = (bead) => (bead?.labels || []).some((l) => String(l).trim() === EFFORT_LABEL);

/** The people list's key for roots that carry no `owner:` label. */
export const UNOWNED = 'unowned';

const HUMAN_LABEL = 'human';
const UNENDORSED_LABEL = 'unendorsed';
const DAY_MS = 24 * 60 * 60 * 1000;

const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b);
const earlier = (a, b) => (!a ? b : !b ? a : a < b ? a : b);

/**
 * Where one effort has got to — counts over its descendants, plus the pace.
 *
 * `asking` is an open bead carrying `human` (a question in somebody's inbox); `held` is
 * one carrying `unendorsed` (nobody may claim it until it is endorsed). Both are the
 * reasons an effort looks stalled while being nobody's fault but the reader's.
 */
export function effortProgress(family, { now = Date.now() } = {}) {
  const work = family.slice(1);
  const counts = { total: 0, closed: 0, in_progress: 0, blocked: 0, open: 0, deferred: 0, asking: 0, held: 0, human: 0 };
  const since = new Date(now - PACE_DAYS * DAY_MS).toISOString();
  let closedRecent = 0;
  let lastClosed = null;
  let firstAt = family[0]?.createdAt || null;
  let lastAt = later(family[0]?.updatedAt, family[0]?.closedAt) || firstAt;

  for (const bead of work) {
    counts.total += 1;
    const status = counts[bead.status] !== undefined && bead.status !== 'total' ? bead.status : 'open';
    counts[status] += 1;
    const labels = bead.labels || [];
    if (labels.includes(HUMAN_LABEL)) counts.human += 1;
    if (bead.status !== 'closed' && labels.includes(HUMAN_LABEL)) counts.asking += 1;
    if (bead.status !== 'closed' && labels.includes(UNENDORSED_LABEL)) counts.held += 1;
    if (bead.status === 'closed' && bead.closedAt) {
      if (bead.closedAt >= since) closedRecent += 1;
      if (!lastClosed || bead.closedAt > lastClosed.at) lastClosed = { id: bead.id, title: bead.title, at: bead.closedAt };
    }
    firstAt = earlier(firstAt, bead.createdAt);
    lastAt = later(lastAt, later(bead.updatedAt, bead.closedAt));
  }

  const remaining = counts.total - counts.closed;
  const perWeek = closedRecent ? (closedRecent * 7) / PACE_DAYS : 0;
  const etaDays = remaining > 0 && perWeek > 0 ? Math.ceil((remaining / perWeek) * 7) : remaining > 0 ? null : 0;
  return {
    counts,
    remaining,
    firstAt,
    lastAt,
    lastClosed,
    pace: { days: PACE_DAYS, closed: closedRecent, perWeek: Math.round(perWeek * 10) / 10, etaDays },
  };
}

/**
 * Which of this Mac's handles to write when you take an effort in this workspace.
 *
 * One person is a work address and a personal one, and a shared work tracker labelled
 * with the personal one would make the effort invisible to a teammate's `owner:` filter.
 * So: whichever of your handles this workspace's labels already use most, and the first
 * configured one where it uses none. `null` on a Mac that has not said who it is.
 */
export function takeAsFor(chronicle, mine) {
  if (!mine.length) return null;
  const used = new Map(mine.map((h) => [h, 0]));
  for (const bead of chronicle?.beads?.values?.() || []) {
    for (const h of ownersOn(bead)) if (used.has(h)) used.set(h, used.get(h) + 1);
  }
  let best = mine[0];
  for (const h of mine) if (used.get(h) > used.get(best)) best = h;
  return best;
}

/**
 * The handle of yours a bead is assigned to, when it is in progress — `''` otherwise.
 *
 * Only in-progress beads: assignment is what `bd update --claim` writes, so it says who is
 * working a bead now, not who owns the work — and a closed or merely open bead assigned to
 * you is not something you are doing (bc-wdize).
 */
export function assignedToMe(bead, mine) {
  if (bead?.status !== 'in_progress' || !mine?.length) return '';
  const h = normalizeHandle(bead.assignee || '');
  return h && mine.includes(h) ? h : '';
}

/**
 * Root id → `{ ids, as }`: which of your in-progress beads sit in each family, and the
 * handles they are assigned to. Ids in chronicle order.
 */
export function inProgressByRoot(chronicle, mine) {
  const out = new Map();
  for (const [id, bead] of chronicle?.beads || []) {
    const h = assignedToMe(bead, mine);
    if (!h) continue;
    const root = rootOf(chronicle.parents, id);
    if (!out.has(root)) out.set(root, { ids: [], as: [] });
    const got = out.get(root);
    got.ids.push(id);
    if (!got.as.includes(h)) got.as.push(h);
  }
  return out;
}

/** Who a row counts under: its `owner:` labels, plus whoever is working a bead in it. */
export function holdersOf(row) {
  const owners = row?.owners || [];
  const extra = (row?.inProgressAs || []).filter((h) => !owners.includes(h));
  return extra.length ? [...owners, ...extra] : owners;
}

/**
 * Every effort in one workspace's chronicle (lib/docket.js `chronicleFrom`).
 *
 * Closed efforts are kept and marked — the page hides them by default and offers them on
 * a toggle, because "what did we finish" is half of what a home page is asked.
 */
export function effortsFrom(chronicle, { workspace = '', cfg = null, now = Date.now() } = {}) {
  const children = childrenFrom(chronicle?.parents || new Map());
  const mine = meHandles(cfg);
  const takeAs = takeAsFor(chronicle, mine);
  const working = inProgressByRoot(chronicle, mine);
  const out = [];
  for (const [id, bead] of chronicle?.beads || []) {
    if (chronicle.parents.has(id)) continue;
    const kids = children.get(id) || [];
    const yours = working.get(id) || { ids: [], as: [] };
    if (!kids.length && !isEpic(bead) && !hasEffortLabel(bead) && !yours.ids.length) continue;
    const family = familyOf(chronicle, id);
    const owners = ownersOn(bead);
    out.push({
      key: `${workspace}/${id}`,
      workspace,
      id,
      title: bead.title,
      status: bead.status,
      priority: bead.priority,
      issue_type: bead.issue_type,
      owners,
      // The advocate wrote a plan on it — what offers the plan view on the card (bc-ar647.2).
      planned: (bead.labels || []).some((l) => String(l).trim() === PLANNED_LABEL),
      // Your in-progress beads in this family, and the handles they are assigned to —
      // the second way onto your board (bc-wdize). Empty on most rows.
      inProgressMine: yours.ids,
      inProgressAs: yours.as,
      mine: yours.ids.length > 0 || owners.some((h) => mine.includes(h)),
      // Which of your handles "Take it" writes, on an unowned effort nobody is working.
      takeAs: owners.length || yours.ids.length ? null : takeAs,
      createdAt: bead.createdAt,
      closedAt: bead.closedAt,
      ...effortProgress(family, { now }),
    });
  }
  return out;
}

/**
 * Does this row belong under the person picked? `me`, a handle, `unowned` or `all`.
 *
 * `me` is every handle this Mac answers to — one person is routinely a work address and a
 * personal one in the same graph (lib/addressee.js `meHandles`), and picking "you" has to
 * mean both.
 */
export function ownedBy(row, who, cfg = null) {
  const pick = normalizeHandle(who || 'me');
  if (pick === 'all') return true;
  const holders = holdersOf(row);
  if (pick === UNOWNED) return !holders.length;
  if (pick === 'me') {
    const mine = meHandles(cfg);
    return holders.some((h) => mine.includes(h));
  }
  return holders.includes(pick);
}

/**
 * The people a home page can be looked at as — everybody who owns an effort, plus every
 * recent git author, with `me` folded into one entry.
 *
 * A git author with no efforts is still listed, with a count of zero: the request was
 * "all active git users in the org", and a teammate who has committed this month but owns
 * nothing yet is exactly who an empty page should be able to say that about.
 */
export function peopleFrom(rows, { authors = [], cfg = null } = {}) {
  const mine = new Set(meHandles(cfg));
  const by = new Map();
  const touch = (handle, name = '') => {
    const h = normalizeHandle(handle);
    if (!h || mine.has(h)) return null;
    if (!by.has(h)) by.set(h, { handle: h, name: '', open: 0, closed: 0, committer: false });
    const p = by.get(h);
    if (name && !p.name) p.name = name;
    return p;
  };

  const me = { handle: 'me', name: 'You', handles: [...mine], open: 0, closed: 0, committer: false };
  const unowned = { handle: UNOWNED, name: 'Unowned', open: 0, closed: 0, committer: false };
  for (const row of rows) {
    const done = row.status === 'closed' ? 'closed' : 'open';
    const holders = holdersOf(row);
    if (!holders.length) unowned[done] += 1;
    let counted = false;
    for (const h of holders) {
      if (mine.has(h)) {
        if (!counted) me[done] += 1;
        counted = true;
        continue;
      }
      const p = touch(h);
      if (p) p[done] += 1;
    }
  }
  for (const a of authors) {
    if (mine.has(normalizeHandle(a.email))) {
      me.committer = true;
      continue;
    }
    const p = touch(a.email, a.name);
    if (p) p.committer = true;
  }
  const others = [...by.values()].sort((a, b) => b.open - a.open || a.handle.localeCompare(b.handle));
  return [me, ...others, unowned];
}

/**
 * Who has committed to this checkout recently — `[{ email, name }]`, newest first.
 *
 * Merge commits are skipped (`--no-merges`): the merge queue lands every pull request as
 * a merge under whoever's token it ran with, and that would make the queue's account the
 * most active person in every repo. Anything that goes wrong is an empty list — a
 * workspace with no checkout is ordinary and the people list is a convenience.
 */
export async function gitAuthors(dir, opts = {}) {
  try {
    return await readAuthors(dir, opts);
  } catch {
    return [];
  }
}

/**
 * Is this commit address a person someone could pick? Measured on the architecture
 * checkout, the 90-day log names `ci@`, `noreply@anthropic.com` (co-authored commits)
 * and `lionel@lionels-macbook-pro.local` — a laptop that committed before its git email
 * was set, the same person as a real address beside it. None of those owns anything.
 */
export function isPerson(email) {
  const h = normalizeHandle(email);
  if (!h.includes('@')) return false;
  const [local, domain] = h.split('@');
  if (/no-?reply/.test(h) || /\[bot\]|^bot$|-bot$|^ci$|^build$|^github-actions$|^dependabot/.test(local)) return false;
  if (domain.endsWith('.local') || domain === 'localhost' || !domain.includes('.')) return false;
  return true;
}

/** `gitAuthors` without the safety net — throws, so a failure is never what gets kept. */
async function readAuthors(dir, { days = ACTIVE_DAYS } = {}) {
  if (!dir) return [];
  const { stdout } = await run('git', ['-C', dir, 'log', '--no-merges', `--since=${days}.days.ago`, '--format=%ae%x09%an'], {
    maxBuffer: 1 << 24,
    timeout: 45_000,
  });
  const seen = new Map();
  for (const line of stdout.split('\n')) {
    const [email, name] = line.split('\t');
    const h = normalizeHandle(email);
    if (!h || !isPerson(h) || seen.has(h)) continue;
    seen.set(h, { email: h, name: String(name || '').trim() });
  }
  return [...seen.values()];
}

/**
 * `gitAuthors`, kept for ten minutes per checkout — a commit log does not move per tap.
 *
 * The producer is the throwing reader, on purpose: the first request after a restart runs
 * every checkout's `git log` beside every workspace's `bd export`, and under that load
 * one can time out. Caught inside the producer, that timeout would be *kept* as "nobody
 * has committed here" for ten minutes. Thrown, the layer keeps nothing, this request says
 * `[]`, and the next one tries again.
 */
export const AUTHORS_MS = 10 * 60 * 1000;
export const keptAuthors = (dir) =>
  cache
    .read(`efforts-authors:${dir}`, () => readAuthors(dir), { freshMs: AUTHORS_MS })
    .then((got) => got.value || [])
    .catch(() => []);
