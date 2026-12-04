/**
 * A worker window stuck on a Claude usage limit — bc-xl7n.251.
 *
 * On 2026-11-23 the advocate opened a window on a bead whose very first API call came back
 * "You've hit your weekly limit · resets 9am (America/Halifax)". Claude Code queued an
 * automatic continue, later cancelled it ("Automatic continue stopped · your login changed
 * or ended · send a prompt to continue"), and the window then sat for 15 hours holding the
 * bead's claim and doing nothing. Nothing in `reconcile` could tell it from a window that
 * was thinking: the session is `idle`, but an idle worker is read as *finished*, and a
 * finished one is only closed when it also delivered or handed back.
 *
 * The evidence is in the transcript (`~/.claude/projects/<dir>/<session>.jsonl`), and it has
 * a precise shape — an assistant entry whose `message.model` is `<synthetic>` and whose
 * text is the limit sentence, optionally followed by a `system` entry carrying the
 * "Automatic continue stopped" notice. This module is the pure half: read those lines,
 * decide whether the window *ends* on one, and say when the limit resets. lib/advocate.js
 * owns the effects (close the window, release the claim, comment, hold the workspace).
 *
 * **Ends on, not contains.** A session that worked for an hour and then hit the limit mid-
 * turn also ends on one, and is just as dead. But a transcript that merely *mentions* the
 * sentence (a worker editing this very file) or one where the user typed something after it
 * has recovered, and must stay live. So only the last meaningful entry counts.
 */
import fs from 'node:fs';

const clean = (v) => String(v ?? '').trim();

/** "You've hit your weekly limit · resets 9am (America/Halifax)", "…your usage limit…", "…session limit…". */
const LIMIT_RE = /you['’]ve hit your (?:[a-z0-9 -]{0,30}?)limit/i;
const STOPPED_RE = /automatic continue stopped/i;

/** Bookkeeping entry types that are never part of the conversation. */
const NOISE = new Set(['last-prompt', 'cost-state', 'mode', 'file-history-snapshot', 'summary', 'queue-operation', 'attachment']);

const textOf = (entry) => {
  const c = entry?.message?.content ?? entry?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text : '')).join('\n');
  return '';
};

/**
 * The wall-clock instant `y-m-d h:mi` in an IANA zone, as a Date. Two passes of the
 * offset correction, which is exact except across a DST gap — and an hour of error on a
 * reset time is harmless here.
 */
function zonedToDate(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo, d, h, mi);
  const offsetAt = (t) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(new Date(t));
    const g = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
    return Date.UTC(g.year, g.month - 1, g.day, g.hour, g.minute) - t;
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t);
  return new Date(t);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * When a limit message says the limit resets, or null if it does not say.
 *
 * `text` is the message ("… resets 9am (America/Halifax)", "… resets Nov 27, 3:30pm (UTC)",
 * "… resets 9am"), `from` is when it was written — the reference the time-of-day is the
 * *next* occurrence after. No zone means this machine's own.
 */
export function resetAtFrom(text, from = new Date()) {
  const m = /resets?\s+(?:(?:on\s+)?([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b(?:\s*\(([^)]+)\))?/i.exec(
    clean(text)
  );
  if (!m) return null;
  let h = Number(m[3]) % 12;
  if (m[5].toLowerCase() === 'pm') h += 12;
  const mi = Number(m[4] || 0);
  const base = new Date(from);
  if (Number.isNaN(base.getTime())) return null;
  let tz = clean(m[6]);
  try {
    if (tz) new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    tz = '';
  }
  const local = (y, mo, d) => (tz ? zonedToDate(y, mo, d, h, mi, tz) : new Date(y, mo, d, h, mi));
  // The reference date as the zone sees it, so "9am" means 9am where the message was written.
  const seen = tz
    ? Object.fromEntries(
        new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' })
          .formatToParts(base)
          .map((p) => [p.type, Number(p.value)])
      )
    : { year: base.getFullYear(), month: base.getMonth() + 1, day: base.getDate() };

  if (m[1]) {
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    if (mo < 0) return null;
    let at = local(seen.year, mo, Number(m[2]));
    if (at.getTime() < base.getTime() - 24 * 3600e3) at = local(seen.year + 1, mo, Number(m[2]));
    return at;
  }
  let at = local(seen.year, seen.month - 1, seen.day);
  if (at.getTime() <= base.getTime()) at = local(seen.year, seen.month - 1, seen.day + 1);
  return at;
}

/** Parse the lines of a transcript, skipping any that are not whole JSON — the tail starts mid-line. */
export function parseTranscript(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a half line at the start of a tail, or one still being written */
    }
  }
  return out;
}

/**
 * Does this transcript end on a usage limit?
 *
 * Returns `null` when it does not, otherwise `{ message, at, stopped, resetAt }`:
 * `message` the limit sentence, `at` when it was written, `stopped` whether Claude Code
 * then cancelled its automatic continue, `resetAt` a Date or null when the sentence names
 * no parseable time.
 */
export function usageLimitIn(entries) {
  const list = (entries || []).filter((e) => e && typeof e === 'object' && !NOISE.has(e.type));
  let stopped = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    const text = textOf(e);
    if (e.type === 'system') {
      if (STOPPED_RE.test(text)) {
        stopped = true;
        continue;
      }
      // Any other notice (compaction, a hook's output) says nothing either way.
      if (e.subtype === 'informational' || e.subtype === 'warning') continue;
      return null;
    }
    if (e.type === 'assistant' && LIMIT_RE.test(text)) {
      const at = e.timestamp ? new Date(e.timestamp) : null;
      return {
        message: text.split('\n').find((l) => LIMIT_RE.test(l)).trim(),
        at: at && !Number.isNaN(at.getTime()) ? at : null,
        stopped,
        resetAt: resetAtFrom(text, at || new Date()),
      };
    }
    // Anything else — a tool call, a reply, a prompt somebody typed — means it went on.
    return null;
  }
  return null;
}

/** The last `bytes` of a file, parsed. A missing or unreadable file reads as no entries. */
export function readTranscriptTail(file, bytes = 256 * 1024) {
  let fd;
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.toString('utf8');
    // Dropping the first line when the window began mid-file: it is almost certainly cut.
    return parseTranscript(size > len ? text.slice(text.indexOf('\n') + 1) : text);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Assumed when a limit names no reset time: long enough to stop a launch loop, short enough to retry today. */
export const FALLBACK_HOLD_HOURS = 5;

/**
 * The verdict on one window's transcript.
 *
 * `{ stuck: false }`, or `{ stuck: true, holdUntil, resetKnown, message, stopped }` where
 * `holdUntil` is a Date — the stated reset, or a fallback when none was stated — and is
 * `null` once it has already passed (the limit is over; the window is still dead, but
 * nothing needs to be held).
 */
export function usageLimitVerdict(entries, { now = new Date() } = {}) {
  const hit = usageLimitIn(entries);
  if (!hit) return { stuck: false };
  const resetKnown = Boolean(hit.resetAt);
  const until = hit.resetAt || new Date((hit.at || now).getTime() + FALLBACK_HOLD_HOURS * 3600e3);
  return {
    stuck: true,
    resetKnown,
    stopped: hit.stopped,
    message: hit.message,
    holdUntil: until.getTime() > now.getTime() ? until : null,
  };
}

/** The sentence left on the bead when the window is closed and its claim released. */
export function usageLimitComment(verdict, { sessionId = '' } = {}) {
  const when = verdict.holdUntil
    ? `no window will be opened on this workspace before ${verdict.holdUntil.toISOString()}${verdict.resetKnown ? '' : ' (the message names no reset time, so this is a guess)'}`
    : 'the stated reset time has already passed, so nothing is being held';
  return (
    `The worker window${sessionId ? ` (session ${String(sessionId).slice(0, 8)})` : ''} was stuck on a Claude usage limit and did no work: ` +
    `"${verdict.message}"${verdict.stopped ? ' — and Claude Code then cancelled its automatic continue' : ''}. ` +
    `Closed it and put the bead back in the queue with no attempt charged; ${when}.`
  );
}
