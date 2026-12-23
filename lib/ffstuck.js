/**
 * A main checkout that cannot fast-forward, said on a card within a day (bc-xl7n.319).
 *
 * `landLocally` (lib/prboard.js) is timid on purpose: edited work stops it, and git itself
 * refuses to overwrite an untracked file an incoming commit would write. bc-i2fse taught it
 * to clear untracked files that are byte-identical to what origin now tracks, which is the
 * case where nothing can be lost. Everything else it still refuses, and before this the
 * refusal reached a log line and a board note and nothing else. One workspace's checkout
 * sat 1,355 commits behind for four weeks that way, and sessions measuring from it
 * reported a stale tree as current.
 *
 * Two halves, kept apart because they run in different processes:
 *
 * 1. **`recordLanding`** — called by `landLocally` on every outcome, from whichever door
 *    asked (the daemon's landed sweep, a delivery card's tap, a worker's own delivery).
 *    It keeps one small record per checkout, in that checkout's git dir, of the refusals
 *    in a row: how many, since when, git's reason, and the paths it named. A fast-forward
 *    that goes through deletes it. A fetch that failed is not a refusal and is not
 *    recorded either way — that is the network, not the checkout.
 *
 * 2. **`watchFastForward`** — called by the advocate for each checkout on its landed-sweep
 *    tick. It files **one** `human` card per checkout when the checkout is stuck, and
 *    closes that card itself once it is not.
 *
 * ## When a checkout counts as stuck
 *
 * Either of two readings, and they cover different repos:
 *
 * - **`REFUSALS` (3) refusals in a row, the first at least `SPAN_MS` (1 h) before the
 *   latest.** `landLocally` only runs when something merged, so on a quiet repo three
 *   refusals is three merges, which is a day or more. The span is what keeps a card off
 *   the phone for a burst of three merges landing while somebody is mid-edit in the
 *   checkout for ten minutes.
 * - **More than `BEHIND` (50) commits behind `origin/<base>`**, read from the local refs
 *   with no fetch (so it costs one `rev-list` per checkout per tick). On a busy repo this
 *   is the one that fires first: beadcause merges more than 50 pull requests on a busy
 *   day, so 50 behind is under a day of being stuck there. It also catches a checkout
 *   held back by something that never went through `landLocally` at all.
 *
 * ## What it does not cover
 *
 * A main checkout left on the **wrong branch** (bc-xl7n.316). `landLocally` moves the base
 * ref without a working tree when another branch is checked out, so the base is not behind
 * and nothing here refuses; it is `scripts/deploy-runner.mjs` that fails, merging
 * `origin/main` into whatever is checked out. That failure belongs to the deploy path to
 * report, not to this watcher.
 *
 * ## One card, not one a tick
 *
 * The record remembers the card it filed. While it is set nothing is filed again, whether
 * the card is still open or was answered, until the checkout fast-forwards — then the card
 * is closed (if it is still open) and the record forgotten, so a later jam gets a fresh
 * card. The title is fixed per checkout as well, so `bd.create`'s duplicate check is a
 * second guard if the record is lost.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { CARD_LABEL } from './card.js';
import { homeIn } from './homing.js';

const run = promisify(execFile);

/** Refusals in a row before the count alone is a card. */
export const REFUSALS = 3;
/** And the least time between the first of them and the latest. */
export const SPAN_MS = 60 * 60 * 1000;
/** Commits behind origin that is a card whatever the count says. */
export const BEHIND = 50;
/** The label that finds these cards again. */
export const FF_LABEL = 'ff-stuck';
/** How many paths the record keeps. The card names them all; git rarely names more. */
const PATHS_KEPT = 40;
/** P2, the cap on anything filed unasked — see lib/notinmain.js `CARD_PRIORITY`. */
const CARD_PRIORITY = 2;
const FILE = 'beadcause-ff.json';

async function gitOut(dir, args) {
  try {
    const { stdout } = await run('git', args, { cwd: dir, timeout: 30000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** Where the record for this checkout lives: inside its own git dir, where git never looks. */
export async function recordPath(dir) {
  const p = await gitOut(dir, ['rev-parse', '--git-path', FILE]);
  return p ? path.resolve(dir, p) : null;
}

export async function readRecord(dir) {
  const file = await recordPath(dir);
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function writeRecord(dir, record) {
  const file = await recordPath(dir);
  if (!file) return;
  if (!record) {
    fs.rmSync(file, { force: true });
    return;
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/**
 * The paths git listed under its "would be overwritten" line — tab-indented, one a line,
 * which is the same block `clearIdenticalCollisions` reads.
 */
export function collisionPaths(stderr) {
  const lines = String(stderr || '').split('\n');
  const at = lines.findIndex((l) => /would be overwritten by (merge|checkout)/.test(l));
  if (at < 0) return [];
  const out = [];
  for (const l of lines.slice(at + 1)) {
    if (!/^\s/.test(l) || !l.trim()) break;
    out.push(l.trim());
  }
  return out;
}

/**
 * Note one `landLocally` outcome. `advanced` clears the record — except the card it names,
 * which stays so the watcher can close it; a refusal adds one to the run, with git's
 * reason and the paths it named. Never throws: this is bookkeeping beside a fast-forward,
 * and may not cost it anything.
 */
export async function recordLanding(dir, { advanced = false, note = '', paths = [] } = {}, { now = Date.now() } = {}) {
  try {
    const prev = await readRecord(dir);
    if (advanced) {
      if (!prev) return;
      await writeRecord(dir, prev.card ? { card: prev.card, cleared: now } : null);
      return;
    }
    const streak = prev && !prev.cleared ? prev : null;
    await writeRecord(dir, {
      refusals: (streak?.refusals || 0) + 1,
      first: streak?.first || now,
      last: now,
      note: String(note || '').slice(0, 500),
      paths: [...new Set(paths || [])].slice(0, PATHS_KEPT),
      ...(prev?.card ? { card: prev.card } : {}),
    });
  } catch {
    /* see above */
  }
}

/** How far the local base trails what this Mac last fetched of origin's, or null. */
export async function commitsBehind(dir, base = 'main') {
  const n = await gitOut(dir, ['rev-list', '--count', `refs/heads/${base}..refs/remotes/origin/${base}`]);
  return n === null || !/^\d+$/.test(n) ? null : Number(n);
}

/** Why this checkout is stuck, or '' when it is not. */
export function stuckWhy(record, behind, { refusals = REFUSALS, spanMs = SPAN_MS, behindLimit = BEHIND } = {}) {
  const r = record && !record.cleared ? record : null;
  const why = [];
  if (r && r.refusals >= refusals && r.last - r.first >= spanMs) {
    why.push(`${r.refusals} fast-forwards in a row were refused, the first ${since(r.first, r.last)} before the latest`);
  }
  if (Number.isFinite(behind) && behind > behindLimit) why.push(`local main is ${behind} commits behind origin`);
  return why.join(', and ');
}

function since(a, b) {
  const h = Math.round((b - a) / 3600000);
  return h >= 48 ? `${Math.round(h / 24)} days` : h >= 1 ? `${h} hour${h === 1 ? '' : 's'}` : 'under an hour';
}

export const stuckTitle = (dir, base = 'main') => `${path.basename(dir)}: ${base} cannot fast-forward to origin/${base} (${dir})`;

export function stuckCard(dir, base, record, behind, why) {
  const r = record && !record.cleared ? record : {};
  const paths = r.paths || [];
  const listed = paths.length
    ? `Git named ${paths.length === 1 ? 'this path' : `these ${paths.length} paths`}:\n\n${paths.map((p) => `- \`${p}\``).join('\n')}\n`
    : 'Git named no paths this time — the reason below is all it said.\n';
  return `## \`${base}\` in \`${dir}\` is stuck behind \`origin/${base}\`

${why[0].toUpperCase()}${why.slice(1)}.${Number.isFinite(behind) && !/behind origin/.test(why) ? ` It is ${behind} commit${behind === 1 ? '' : 's'} behind right now.` : ''}

Every session that branches from, reads or deploys from this checkout is working from an
old tree until it moves. Nothing here clears it for you: files that are byte-identical to
what origin tracks are already removed on their own (bc-i2fse), so what is left differs —
somebody's edit, a generated file, an output that was never committed.

${listed}
${r.note ? `The last refusal, in \`landLocally\`'s words: *${String(r.note).replace(/[*_`]/g, '')}*\n` : ''}
To clear it: in \`${dir}\`, move or commit those files, then \`git merge --ff-only origin/${base}\`.
This card closes itself on the first fast-forward after that, and a later jam files a new one.

\`\`\`decision
question: "${path.basename(dir)}'s ${base} cannot fast-forward. Clear it?"
options:
  - id: noted
    label: Noted — I will clear it
    response: "Noted: the paths will be moved or committed by hand, and the checkout fast-forwarded."
    hint: Closes this; no second card until it fast-forwards
\`\`\`
`;
}

/**
 * File, keep or close this checkout's card. Returns `{ action, card, why }`, where
 * `action` is one of `quiet`, `held` (stuck, card already filed), `filed`, `closed`, or
 * `failed`. Never throws.
 */
export async function watchFastForward(
  bd,
  ws,
  dir,
  { base = 'main', now = Date.now(), refusals = REFUSALS, spanMs = SPAN_MS, behindLimit = BEHIND } = {}
) {
  try {
    const record = await readRecord(dir);
    const behind = await commitsBehind(dir, base);
    const why = stuckWhy(record, behind, { refusals, spanMs, behindLimit });

    if (!why) {
      if (!record?.card) {
        if (record?.cleared) await writeRecord(dir, null);
        return { action: 'quiet', card: null, why: '' };
      }
      // Moved again — or never stuck enough to stay carded. Close it if it is still open.
      const card = record.card;
      try {
        await bd.close(ws, card, `${path.basename(dir)}'s ${base} fast-forwarded again${Number.isFinite(behind) ? ` (${behind} behind origin/${base} now)` : ''}. Nothing needed you.`);
      } catch {
        /* already closed by a tap is as good as closed */
      }
      await writeRecord(dir, record.cleared || !record.refusals ? null : { ...record, card: undefined });
      return { action: 'closed', card, why: '' };
    }

    if (record?.card) return { action: 'held', card: record.card, why };

    // The record is the guard, and a record can be lost (a re-clone, a hand-tidied .git).
    // The title is fixed per checkout, so an open card already filed for it is adopted
    // rather than doubled. One tracker read, and only on a tick that would otherwise file.
    const title = stuckTitle(dir, base);
    const open = ((await bd.listLabel(ws, FF_LABEL).catch(() => [])) || []).find((b) => b?.title === title);
    if (open?.id) {
      await writeRecord(dir, { ...(record || { refusals: 0, first: now, last: now, paths: [] }), card: open.id });
      return { action: 'held', card: open.id, why };
    }

    const { parent } = await homeIn(bd, ws, {});
    const card = await bd.create(ws, {
      title,
      body: stuckCard(dir, base, record, behind, why),
      priority: CARD_PRIORITY,
      type: 'task',
      labels: ['human', CARD_LABEL, FF_LABEL],
      parent,
    });
    if (!card) return { action: 'failed', card: null, why: 'the tracker gave back no id' };
    await writeRecord(dir, { ...(record || { refusals: 0, first: now, last: now, paths: [] }), card });
    return { action: 'filed', card, why };
  } catch (err) {
    return { action: 'failed', card: null, why: String(err?.message || err).split('\n')[0] };
  }
}
