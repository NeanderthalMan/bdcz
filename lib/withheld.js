/**
 * An advocate that launches nothing because every bead is withheld — bc-ip8t0.89.
 *
 * One workspace's advocate opened no window from 2026-12-19 22:01 UTC to 2026-12-21 13:37 UTC.
 * Its tick note said the same thing the whole time: "nothing ready · 13 waiting on their
 * children · 112 with nothing decided above them · 13 waiting for acceptance criteria".
 * Nothing reached a phone. The stall detector stayed quiet, as it was built to:
 * lib/stalled.js measures only time an advocate *could* have launched, and a queue every
 * bead of which a rule has withheld is an empty queue, which counts as quiet on request.
 *
 * That is right for the stall detector and wrong for the person. Each of those holds
 * waits on somebody doing something (adopting a bead under an epic, writing acceptance,
 * answering a card) and nothing told them. This module is the report that does.
 *
 * ## Kept apart from lib/stalled.js
 *
 * The stall detector files a P0 and treats capacity as a fault worth one. This report is
 * a P2 card at most once a day, and it counts only holds a person can clear. Four of the
 * holds below cannot be cleared that way and carry `clearable: false`: a session already
 * open on the bead (`heldByLive`), a lease held by another machine (`heldByLease`), files
 * another session is editing (`heldByClaim`) and a merged bead whose close is retrying
 * (`heldByOwed`). Each of them ends on its own. The line still names them, after the
 * others, but they are left out of the total that is compared with the floor, so a
 * workspace whose only ready beads have live sessions raises no card. It reads no
 * capacity at all: `heldByDept` (a department at its window count) and `heldBySurface` (a
 * same-tick collision whose winner is opening) are not on the list below, and neither is
 * `givenUp`, whose beads are still *in* the queue and are therefore lib/stalled.js's and
 * lib/retiredcard.js's to report.
 *
 * ## The clock
 *
 * `seconds` accrues only on ticks where the advocate was free to launch (not paused, not
 * in quiet hours, not draining, not in the maintenance window), had nothing in its queue
 * and held at least `floor` beads back. A tick in one of the asked-for silences freezes
 * it rather than resetting it, so "12 hours" means twelve hours outside quiet hours, the
 * way the bead asked. A launch, a non-empty queue or a withheld count under the floor
 * resets it, and closes the card if one is open: the condition it reported is over.
 *
 * ## The card
 *
 * One `human` + `card` bead per workspace, labelled `withheld-report`, amended in place,
 * and touched at most once per `REPORT_EVERY_MS`. Filed the first time; after that the
 * day's line goes on as a comment and the body is rewritten to match, so a phone sees one
 * card with a history rather than a stack. It closes itself when the advocate launches
 * again. The record is persisted with the rest of the advocate (`withheldReport` in
 * advocates.json) for lib/stalled.js's reason: the daemon restarts several times a day,
 * and a clock that reset on boot would never reach twelve hours.
 *
 * ## The summary file
 *
 * `bd ready` showed 212 for that same workspace while the advocate said "nothing ready",
 * so a session checking `bd ready` to see whether a bead is queued gets the wrong answer.
 * The daemon writes each advocate's note, queue and per-bead hold reason to
 * `withheld.json` in CONFIG_DIR (when it changes, and every few minutes regardless, so its
 * `at` tells a running daemon from a dead one), and `b7e-withheld` reads it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './atomic.js';
import { CONFIG_DIR } from './config.js';

export const WITHHELD_LABEL = 'withheld-report';
export const DEFAULT_REPORT_HOURS = 12;
export const DEFAULT_REPORT_FLOOR = 3;
export const REPORT_EVERY_MS = 24 * 60 * 60 * 1000;
export const SUMMARY_PATH = path.join(CONFIG_DIR, 'withheld.json');

/**
 * Every hold list the report names, in the order the line names them, with what the
 * count is and what fixes it. The keys are the advocate record's own field names.
 * `clearable: false` marks a hold that ends without anybody acting on it. Those are
 * named on the line but not counted toward the floor (see the header).
 */
export const HOLD_REASONS = [
  { key: 'heldByNoRoot', says: 'not under an epic', fix: 'adopt under an epic or close' },
  { key: 'heldByAcceptance', says: 'need acceptance', fix: 'answer the acceptance card' },
  { key: 'heldByChildren', says: 'waiting on children', fix: 'finish or close the children' },
  { key: 'heldByAdam', says: 'waiting on your move', fix: 'answer their cards' },
  { key: 'heldByUndecided', says: 'childless epics with no shape', fix: 'decide what each breaks into' },
  { key: 'heldByUndeclared', says: 'with no files declared', fix: 'declare their files' },
  { key: 'heldByPause', says: 'under a paused epic', fix: 'resume the epic' },
  { key: 'heldByPr', says: 'in an open pull request', fix: 'merge or close the pull request' },
  { key: 'heldByRepo', says: 'naming no usable checkout', fix: 'fix the repo label or the approved list' },
  { key: 'heldByTwin', says: 'duplicating work under way', fix: 'close the duplicate' },
  { key: 'heldByLive', says: 'with a session already open', fix: 'finish or close that window', clearable: false },
  { key: 'heldByLease', says: 'claimed by another machine', fix: 'ask that machine to release them', clearable: false },
  { key: 'heldByClaim', says: 'whose files another session is editing', fix: 'wait for that session', clearable: false },
  { key: 'heldByOwed', says: 'merged, close retrying', fix: 'nothing; it clears itself', clearable: false },
];

/**
 * Holds `b7e-withheld` can name for a bead but the report never counts: both are about
 * capacity or a same-tick collision, which lib/stalled.js's header keeps out on purpose.
 */
export const OTHER_HOLDS = [
  { key: 'heldByDept', says: 'its department is at its window count', fix: 'wait for a window in that department to end' },
  { key: 'heldBySurface', says: 'its files collide with a sibling opening this tick', fix: 'wait for that sibling' },
];
const ALL_HOLDS = [...HOLD_REASONS, ...OTHER_HOLDS];

/** `[{ key, says, fix, count }]` for every reason with at least one bead, in list order. */
export function withheldCounts(record) {
  return HOLD_REASONS.map((r) => ({ ...r, count: (record?.[r.key] || []).length })).filter((r) => r.count > 0);
}

/** How many held beads a person could clear: the number compared with the floor. */
export const withheldTotal = (counts) => counts.reduce((n, c) => n + (c.clearable === false ? 0 : c.count), 0);

/** Why this bead is held back, as `{ key, says, fix, why }`, or null when no rule holds it. */
export function reasonFor(record, id) {
  for (const r of ALL_HOLDS) {
    const hit = (record?.[r.key] || []).find((h) => h?.id === id);
    if (hit) return { key: r.key, says: r.says, fix: r.fix, why: hit.why || '' };
  }
  return null;
}

/**
 * "acme: no launch in 39h. 112 not under an epic (adopt under an epic or close), ….
 * Also held, clearing on their own: 2 with a session already open." The second sentence
 * appears only when a `clearable: false` hold has beads.
 */
export function reportLine(workspace, hours, counts) {
  const part = (c) => `${c.count} ${c.says} (${c.fix})`;
  const yours = counts.filter((c) => c.clearable !== false).map(part);
  const own = counts.filter((c) => c.clearable === false).map((c) => `${c.count} ${c.says}`);
  const when = Number.isFinite(hours) ? `no launch in ${Math.max(0, Math.floor(hours))}h` : 'no launch on record';
  const said = [`${workspace}: ${when}.`];
  if (yours.length) said.push(`${yours.join(', ')}.`);
  if (own.length) said.push(`Also held, clearing on their own: ${own.join(', ')}.`);
  return said.join(' ');
}

export const reportTitle = (workspace) =>
  `${workspace}: the advocate is launching nothing because every ready bead is withheld`;

export function reportBody({ workspace, line, threshold }) {
  return [
    line,
    '',
    `The ${workspace} advocate has been free to launch for over ${threshold}h outside quiet hours, with nothing in its ` +
      'queue, because a rule holds back every ready bead. Each count above says what clears it. The stall detector does not ' +
      'report this: the queue is empty, so to it the advocate is quiet by request.',
    '',
    'This card is amended at most once a day while that stays true, and closes itself the next time the advocate opens a ' +
      `window. \`b7e-withheld -w ${workspace} -b <bead>\` says why a given bead is held.`,
    '',
    '```decision',
    `question: Seen the ${workspace} withheld-work report?`,
    'options:',
    '  - id: seen',
    '    label: Seen',
    '    hint: Closes this card; it comes back tomorrow if nothing has launched',
    '    response: "Seen. I will clear the holds named on this card."',
    '    recommended: true',
    '```',
  ].join('\n');
}

const secsSince = (iso, now) => {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? Math.max(0, (now - t) / 1000) : Infinity;
};

/**
 * One workspace, one tick. Returns `{ act, record, line? }`, where `act` is one of
 * `off`, `blind`, `frozen`, `reset`, `close`, `accrue`, `wait`, `unknown`, `file`,
 * `comment`.
 *
 * - `spec.blind` — true when this tick's survey failed (`a.error` set). Each survey filter
 *   empties its own `heldBy*` list before it does its work, so a survey that threw partway
 *   leaves some lists empty and the rest stale. Their total says nothing, and read as one
 *   it could fall under the floor, zero the clock and close an open card. So a blind tick
 *   returns the record untouched, as `sweepRetiredCards` skips a tick it cannot read.
 *
 * - `spec.dispatching` — false while paused, quiet, draining or under maintenance.
 * - `spec.queue` — how many beads are queued; `spec.held` — the advocate's record (the
 *   `heldBy*` lists are read off it); `spec.lastLaunchAt` — iso or null.
 * - `spec.record` — the persisted `{ id, seconds, tickAt, launch, reportedAt }`, or null.
 * - adapters: `status(id)` (null when it cannot be read), `file(issue)`, `update(id,
 *   fields)`, `comment(id, text)`, `close(id, reason)`, `log(text)`.
 */
export async function sweepWithheld(
  { workspace, dispatching, queue, held, lastLaunchAt = null, record = null, blind = false, hours = DEFAULT_REPORT_HOURS, floor = DEFAULT_REPORT_FLOOR, now = Date.now() },
  { status = async () => null, file, update, comment, close, log = () => {} } = {}
) {
  const rec = {
    id: record?.id || null,
    seconds: Number(record?.seconds) || 0,
    tickAt: record?.tickAt || null,
    launch: record?.launch ?? null,
    reportedAt: record?.reportedAt || null,
  };
  const stamp = new Date(now).toISOString();
  if (!(hours > 0)) return { act: 'off', record: { ...rec, seconds: 0, tickAt: stamp, launch: lastLaunchAt ?? null } };
  if (blind) return { act: 'blind', record: rec };

  const counts = withheldCounts(held);
  const total = withheldTotal(counts);
  const launched = (lastLaunchAt ?? null) !== rec.launch;

  if (launched || queue > 0 || total < floor) {
    const next = { ...rec, id: null, seconds: 0, tickAt: stamp, launch: lastLaunchAt ?? null };
    if (rec.id) {
      const why = launched || queue > 0 ? 'it has work in its queue again' : 'it is holding back fewer beads than the floor';
      await close(rec.id, `The ${workspace} advocate is no longer stuck with everything withheld: ${why}.`);
      log(`closed ${rec.id}: ${why}`);
      return { act: 'close', record: next };
    }
    return { act: 'reset', record: next };
  }

  // Paused, quiet hours, draining or maintenance: silence was asked for. Freeze the clock
  // (move tickAt so the frozen stretch is never counted) and say nothing.
  if (!dispatching) return { act: 'frozen', record: { ...rec, tickAt: stamp } };

  const step = rec.tickAt ? Math.min(secsSince(rec.tickAt, now), 15 * 60) : 0;
  rec.seconds += step;
  rec.tickAt = stamp;
  if (rec.seconds < hours * 3600) return { act: 'accrue', record: rec };
  if (rec.reportedAt && now - Date.parse(rec.reportedAt) < REPORT_EVERY_MS) return { act: 'wait', record: rec };

  const since = lastLaunchAt ? secsSince(lastLaunchAt, now) : rec.seconds;
  const line = reportLine(workspace, since / 3600, counts);
  const body = reportBody({ workspace, line, threshold: hours });

  if (rec.id) {
    const st = await Promise.resolve(status(rec.id)).catch(() => null);
    if (st === null || st === undefined) return { act: 'unknown', record: rec };
    if (st !== 'closed') {
      await update(rec.id, { description: body });
      await comment(rec.id, line);
      rec.reportedAt = stamp;
      log(`reported on ${rec.id}: ${line}`);
      return { act: 'comment', record: rec, line };
    }
    rec.id = null;
  }
  const id = await file({
    title: reportTitle(workspace),
    type: 'task',
    priority: 2,
    body,
    // No `unendorsed`, for lib/stalled.js's reason: this is the daemon reporting on itself.
    labels: ['human', 'card', WITHHELD_LABEL],
  });
  rec.id = id || null;
  rec.reportedAt = stamp;
  log(`filed ${id}: ${line}`);
  return { act: 'file', record: rec, line };
}

/* ------------------------------------------------------------ summary file */

/** What a session needs to know about one advocate's tick, without the daemon's API. */
export function summaryOf(record, { workspace, note = '', at = new Date().toISOString(), givenUp = [] } = {}) {
  const beads = {};
  for (const r of ALL_HOLDS) {
    for (const h of record?.[r.key] || []) if (h?.id && !beads[h.id]) beads[h.id] = { reason: r.key, why: h.why || '' };
  }
  return {
    workspace,
    at,
    note: note || '',
    queue: (record?.queue || []).map((b) => (typeof b === 'string' ? b : b?.id)).filter(Boolean),
    lastLaunchAt: record?.lastLaunchAt || null,
    paused: Boolean(record?.paused),
    quiet: Boolean(record?.quiet),
    counts: Object.fromEntries(withheldCounts(record).map((c) => [c.key, c.count])),
    beads,
    // The advocate's `givenUp` list (lib/advocate.js), passed in because only the daemon can
    // work it out. A bead at `maxAttemptsPerBead` stays in `queue`, but no window opens on it.
    givenUp: Object.fromEntries(
      (givenUp || []).filter((g) => g?.id).map((g) => [g.id, { attempts: g.attempts || 0, why: g.why || '' }])
    ),
  };
}

/**
 * How often the daemon rewrites `withheld.json` when nothing in it changed, and how old
 * its `at` may get before `b7e-withheld` calls it stale — bc-ip8t0.90.1. Writing only on a
 * change left `at` hours old on an advocate repeating one note, so a quiet daemon and a
 * dead one printed the same warning. The stale line sits at twice the heartbeat, so one
 * slow tick does not trip it.
 */
export const SUMMARY_HEARTBEAT_MS = 5 * 60 * 1000;
export const SUMMARY_STALE_MS = 2 * SUMMARY_HEARTBEAT_MS;

/**
 * Whether this tick should rewrite the file: the summaries changed (anything but `at`),
 * or the last write is a heartbeat old. `lastWriteMs` is 0 before the first write.
 */
export function summaryDue({ shape, lastShape, lastWriteMs = 0, nowMs = Date.now() }) {
  return shape !== lastShape || !(nowMs - lastWriteMs < SUMMARY_HEARTBEAT_MS);
}

/** Minutes since `at`, and whether that is past the stale line; `ageMin` is null when `at` is unreadable. */
export function summaryAge(summary, nowMs = Date.now()) {
  const t = Date.parse(summary?.at || '');
  if (!Number.isFinite(t)) return { ageMin: null, stale: false };
  return { ageMin: Math.round((nowMs - t) / 60000), stale: nowMs - t > SUMMARY_STALE_MS };
}

export function readSummaries(file = SUMMARY_PATH) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/** Write every advocate's summary at once. `at` is left out of the comparison by the caller. */
export function writeSummaries(all, file = SUMMARY_PATH) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, all);
    return true;
  } catch {
    return false;
  }
}

/**
 * What `b7e-withheld` prints for one bead: `{ state, says, fix?, why? }`, where `state`
 * is `given-up`, `withheld`, `queued` or `absent`.
 *
 * The queue is read last (bc-ip8t0.90.3). A bead retired at the attempt cap and a bead
 * its department is holding both stay in `queue`, so a place there does not mean a
 * window will open. A bead is queued only when nothing else names it.
 */
export function beadVerdict(summary, id) {
  const gone = summary?.givenUp?.[id];
  if (gone) {
    return {
      state: 'given-up',
      says: `given up at the attempt cap after ${gone.attempts} window(s); no window will open on it`,
      fix: 'press Forget attempts on it (or on the attempt-cap card) to re-arm it',
      why: gone.why,
    };
  }
  const hit = summary?.beads?.[id];
  if (hit) {
    const r = ALL_HOLDS.find((x) => x.key === hit.reason);
    return { state: 'withheld', says: r ? r.says : hit.reason, fix: r?.fix || '', why: hit.why };
  }
  const pos = (summary?.queue || []).indexOf(id);
  if (pos > -1) return { state: 'queued', says: `queued, ${pos + 1} of ${summary.queue.length}` };
  return {
    state: 'absent',
    says:
      'not queued and no hold rule names it, so it never reached the advocate: most likely closed, blocked, ' +
      'deferred, or excluded by a label such as human or unendorsed (bd show it to see which)',
  };
}
