/**
 * An effort's children are not opened side by side until somebody has said which files
 * each one touches — bc-ip8t0.25.
 *
 * ## The incident
 *
 * On 2026-11-29 an effort (bc-ip8t0) was filed by hand with `bd create`: one epic and 21
 * children, every one of them open and none of them carrying a `beadfiles` block. The
 * paths were in the prose. Within five minutes the advocate had three children running,
 * two of them in lib/session.js. Every file-collision defence in lib/advocate.js was in
 * place and none of them fired, for one reason: they all run on a **declared** surface,
 * and nothing had declared one.
 *
 * - `withoutClaimedFiles` holds on a declared surface; a guessed one only speaks.
 * - `withoutCollidingSiblings` compares declared surfaces only, whatever `holdGuessedFiles`
 *   says.
 * - A plan (bin/plan.js) designs collisions out, but nothing requires one.
 *
 * So an effort filed by hand had no collision protection at all, silently.
 *
 * ## Why this does not weaken bc-hrno
 *
 * bc-hrno's decision is that **a guess must not withhold work**: paths read out of prose
 * are a resemblance, and holding a bead on a resemblance is the expensive direction. That
 * decision stands, and nothing here reads a guess. What this module reads is the
 * *absence* of a declaration — a fact, not a resemblance — and what it does about it is
 * the same thing `heldByChildren` does for a childless owned epic: "nobody has decided this
 * yet", so the queue waits a bounded time for somebody to decide, and then does the work
 * the safe way rather than not at all.
 *
 * ## The rule, for the children of one owned epic with two or more open children
 *
 * - **Declared** (a `beadfiles` block): dispatched exactly as before. Two declared
 *   siblings that overlap are `withoutCollidingSiblings`' business, and it already has the
 *   evidence to decide.
 * - **Undeclared** (no block, no marker): held for up to `holdMinutes` while somebody — the
 *   Effort Advocate, a planner, a worker, `beadcause-surface` — declares it. That is the
 *   "held until declared" half, and it is what makes a declaration worth writing.
 * - **Unknown** (the `surface:unknown` label, or an undeclared bead whose hold ran out):
 *   **worked alone.** It is not opened while any sibling is in a window or being opened
 *   this tick, and while it is in a window no sibling is opened. A bead whose files truly
 *   cannot be known before somebody reads the code is not held for ever — it is
 *   serialised, which costs throughput and never costs the bead.
 *
 * **The hold is bounded on purpose, and bc-nc6o.15 is why.** A reservation by a bead that
 * never opened turned into an eighteen-hour, repo-wide lock there. An undeclared bead is
 * held only until `holdMinutes` has passed since the hold began; after that it falls back to
 * being worked alone, and "worked alone" can always make progress, because every sibling it
 * waits for is in a window that will end.
 *
 * **One child is never held.** The collision this exists for needs two windows; an epic
 * with one open child has nobody for it to collide with.
 *
 * Kept a pure function of its arguments so test/surfacehold.mjs can pin every branch
 * without an advocate, a tracker or a tick. lib/advocate.js's `withoutUndeclaredSiblings`
 * is the only caller that wires it to the daemon.
 */
import fs from 'node:fs';
import path from 'node:path';
import { declaredFiles, normalizeSurface } from './beadfiles.js';

/**
 * The marker for a child whose files cannot be known before somebody has read the code.
 * One label, in the `<noun>:<value>` shape the tracker's other machine-read labels use.
 */
export const UNKNOWN_SURFACE = 'surface:unknown';

/**
 * How long an undeclared child waits for a declaration before it is worked alone.
 * Two hours: long enough for an Effort Advocate opened on the filing to have read the
 * children and declared them, short enough that a declarer who never comes costs an
 * afternoon of parallelism rather than the effort.
 */
export const UNDECLARED_HOLD_MINUTES = 120;

const hasUnknownLabel = (row) => (row?.labels || []).some((l) => String(l).trim() === UNKNOWN_SURFACE);

/**
 * `declared`, `unknown` or `none`. A declaration wins over the marker: a bead somebody
 * has since declared has said what it touches, and the label is then just stale.
 */
export function surfaceKind(row) {
  if (declaredFiles(row).length) return 'declared';
  return hasUnknownLabel(row) ? 'unknown' : 'none';
}

const plural = (n, one, many) => (n === 1 ? one : many);
const list = (ids) => ids.slice(0, 3).join(', ') + (ids.length > 3 ? ` and ${ids.length - 3} more` : '');

/**
 * The queue, with the children that may not be opened alongside a sibling taken out.
 *
 *   queue         ordered rows, as the survey hands them over; earlier wins
 *   parentOf      id → parent id, or null
 *   openChildren  parent id → how many of its children are not closed
 *   owned         parent id → is the epic (or anything above it) owned
 *   rowOf         queue row → the whole row a surface can be read from
 *   kindOf        whole row → `declared` | `unknown` | `none`
 *   live          [{ id, kind }] — beads already in a window on this Mac
 *   heldSince     id → ms the undeclared hold on it began (the previous tick's answer)
 *   skip          queue row → true for a row this rule has no business with
 *
 * Returns `{ workable, held }`; each held entry is `{ id, why, parent, kind, since, others }`
 * and `since` is carried so the bound survives from tick to tick.
 */
export function withoutUndeclaredSiblings(
  queue,
  {
    parentOf = () => null,
    openChildren = () => 0,
    owned = () => false,
    rowOf = (b) => b,
    kindOf = surfaceKind,
    live = [],
    heldSince = new Map(),
    now = Date.now(),
    holdMinutes = UNDECLARED_HOLD_MINUTES,
    skip = () => false,
  } = {}
) {
  const applies = new Map();
  const applicable = (p) => {
    if (!p) return false;
    if (!applies.has(p)) applies.set(p, Boolean(owned(p)) && Number(openChildren(p)) >= 2);
    return applies.get(p);
  };

  // Per epic: which siblings are in (or going into) a window, and which one of them, if
  // any, is being worked alone. Seeded from the windows already open, so a sibling opened
  // last tick counts exactly as one opened earlier in this one.
  const state = new Map();
  const stateOf = (p) => {
    if (!state.has(p)) state.set(p, { taken: [], alone: null });
    return state.get(p);
  };
  for (const w of live) {
    const p = parentOf(w.id);
    if (!applicable(p)) continue;
    const st = stateOf(p);
    st.taken.push(w.id);
    if (w.kind !== 'declared' && !st.alone) st.alone = w.id;
  }

  const workable = [];
  const held = [];
  const bound = Math.max(0, Number(holdMinutes) || 0) * 60000;
  for (const bead of queue) {
    const p = skip(bead) ? null : parentOf(bead.id);
    if (!applicable(p)) {
      workable.push(bead);
      continue;
    }
    const st = stateOf(p);
    let kind = kindOf(rowOf(bead));
    const open = Number(openChildren(p));
    let since = null;

    if (kind === 'none') {
      since = heldSince.get(bead.id) ?? now;
      if (now - since < bound) {
        const left = Math.max(1, Math.ceil((bound - (now - since)) / 60000));
        held.push({
          id: bead.id,
          parent: p,
          kind,
          since,
          others: [],
          why:
            `no declared files, and ${p} has ${open} open children — held until its surface is declared ` +
            `(beadcause-surface, or the Effort Advocate), or marked ${UNKNOWN_SURFACE}; worked alone in ${left} min if nobody does`,
        });
        continue;
      }
      // Nobody declared it in time. Not held for ever: worked alone, from here on.
      kind = 'unknown';
    }

    if (st.alone && st.alone !== bead.id) {
      held.push({
        id: bead.id,
        parent: p,
        kind,
        since,
        others: [st.alone],
        why: `${st.alone} is being worked alone (its files were never declared), so its sibling waits for it to finish`,
      });
      continue;
    }

    if (kind === 'unknown') {
      const others = st.taken.filter((id) => id !== bead.id);
      if (others.length) {
        held.push({
          id: bead.id,
          parent: p,
          kind,
          since,
          others,
          why:
            `its files are not declared, so it is worked alone — waiting for ${plural(others.length, 'sibling', 'siblings')} ` +
            `${list(others)} to finish`,
        });
        continue;
      }
      st.alone = bead.id;
    }
    st.taken.push(bead.id);
    workable.push(bead);
  }
  return { workable, held };
}

/**
 * The warning for a batch filed under one epic where some beads name no files.
 *
 * `beads` are what was filed, each with `title`, `id`, `parent` and `files`. Null when there
 * is nothing to say: a single bead, beads under different parents, or every one declared.
 * The point of saying it at filing time rather than leaving it to the queue is that the
 * session filing them is the one holding the paths, and it can declare them in the same
 * breath — the queue finding out later is an afternoon of waiting.
 */
export function undeclaredFilingWarning(beads = []) {
  const byParent = new Map();
  for (const b of beads) {
    const p = String(b?.parent || '').trim();
    if (!p) continue;
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(b);
  }
  const lines = [];
  for (const [p, kids] of byParent) {
    if (kids.length < 2) continue;
    const bare = kids.filter((b) => !declaredFiles(b).length);
    if (!bare.length) continue;
    lines.push(
      `⚠︎ ${bare.length} of the ${kids.length} beads filed under ${p} name no files: ` +
        bare.map((b) => b.id || `"${b.title}"`).join(', ') +
        `. Siblings with no declared surface are not opened side by side — each is held until it is ` +
        `declared and then worked alone. Declare them now, while you have the paths: ` +
        `beadcause-surface -w <workspace> -b <id> <file>... (or --unknown when they truly cannot be known yet).`
    );
  }
  return lines.length ? lines.join('\n') : null;
}

/**
 * Check a surface against the checkout it will be worked in, before it is written.
 *
 * The whole value of a declaration over a guess is that somebody decided it on purpose,
 * and a declaration that names a file which is not there was not decided against anything.
 * So: a literal path must be a file in `dir`, or a new file in a directory that exists (a
 * bead may well create one); a glob must match at least one file. Everything else is
 * refused, with the reason, and nothing is written.
 *
 * Returns `{ ok: [{ file, note }], bad: [{ file, why }] }`.
 */
export function checkSurface(files = [], dir = process.cwd()) {
  const ok = [];
  const bad = [];
  for (const file of normalizeSurface(files)) {
    if (/[*?[{]/.test(file)) {
      let hits = [];
      try {
        hits = fs.globSync(file, { cwd: dir }).filter((f) => isFile(path.join(dir, f)));
      } catch {
        hits = [];
      }
      if (hits.length) ok.push({ file, note: `matches ${hits.length} file${hits.length === 1 ? '' : 's'}` });
      else bad.push({ file, why: 'a pattern that matches no file in this checkout' });
      continue;
    }
    if (isFile(path.join(dir, file))) {
      ok.push({ file, note: '' });
      continue;
    }
    if (isDir(path.join(dir, path.dirname(file)))) {
      ok.push({ file, note: 'new file — its directory exists' });
      continue;
    }
    bad.push({ file, why: 'no such file, and no such directory to create it in' });
  }
  return { ok, bad };
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
