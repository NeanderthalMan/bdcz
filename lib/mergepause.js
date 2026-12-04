/**
 * The merge queue's pause switch — bc-7uw3j.
 *
 * **What it is for.** The queue merges unattended, two a tick, and until this there was
 * no way to tell it to stop short of unloading the daemon — which also stops the inbox,
 * the advocates and the deploys. The moments that want a pause are ordinary ones: `main`
 * is being repaired by hand, a deploy is mid-flight and nobody wants a second merge
 * landing on top of it, a batch of pull requests needs reading together before any of
 * them goes in.
 *
 * **What it holds: everything.** Adam's answer on bc-7uw3j, chosen over "P0 still gets
 * through". A paused queue does not merge, downmerge, open a resolver, or take a card
 * back — `runMergeQueue` in lib/server.js skips `sweepMergeQueue` outright, which is the
 * only place any of those happen. What still runs is the reading: the base watches keep
 * asking whether `main` is red, and the board still lists every entry and its place, so
 * the pause is visible as a pause and not as a queue that has gone quiet for no reason.
 *
 * Adam's own taps are not the queue and are not held: the PR board's Merge button and a
 * `gh pr merge` both still work. The pause is about what happens unattended.
 *
 * **Why a file and not a config key or a commit.** It is read every tick, so it needs no
 * restart to take effect; and it is a short-lived operational state, not a policy, so it
 * does not belong in `config.json` beside the things that are. lib/management.js keeps a
 * commit chain because an auditor reads its on/off history; nobody audits a pause, and
 * paying for that machinery here would be ceremony.
 *
 * **`until` makes a pause that ends on its own.** A pause somebody forgets is a queue
 * that silently stops — the exact failure the board's merge tab was built to make
 * visible (bc-gjlix). So a pause may carry an end time, and a pause past its end reads as
 * not paused without anybody having to write the file again. An open-ended pause is still
 * allowed; the board says how long it has been held.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR } from './config.js';
import { writeJsonAtomic } from './atomic.js';

export const PAUSE_FILE = 'merge-pause.json';

const fileOf = (dir) => path.join(dir || CONFIG_DIR, PAUSE_FILE);

/**
 * `30m`, `2h`, `1d`, or a bare number of minutes, as milliseconds. Null for nothing,
 * and a throw for something that is not a duration — a typo must not become a pause
 * that never ends.
 */
export function parseDuration(text) {
  if (text === undefined || text === null || text === '') return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(m|min|mins|h|hr|hrs|d)?\s*$/i.exec(String(text));
  if (!m) throw new Error(`not a duration: "${text}" (try 30m, 2h or 1d)`);
  const n = Number(m[1]);
  const unit = (m[2] || 'm').toLowerCase()[0];
  const ms = n * (unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : 60_000);
  if (!(ms > 0)) throw new Error(`a pause needs a positive duration, not "${text}"`);
  return ms;
}

/**
 * Pure: what a recorded pause means at `now`.
 *
 * `{ paused, by, at, reason, until }`. A record whose `until` has passed is `paused:
 * false` with `expired: true`, so a screen can say "the pause ended at 14:00" rather than
 * nothing.
 */
export function readPause(record, now = new Date()) {
  if (!record || typeof record !== 'object' || !record.paused) return { paused: false };
  const until = record.until ? new Date(record.until) : null;
  const base = {
    by: record.by || null,
    at: record.at || null,
    reason: record.reason || '',
    until: until && !Number.isNaN(until.getTime()) ? until.toISOString() : null,
  };
  if (base.until && new Date(base.until).getTime() <= now.getTime()) return { paused: false, expired: true, ...base };
  return { paused: true, ...base };
}

/**
 * The pause as it stands. **An unreadable file is a pause**, not an absence: the file only
 * exists because somebody wrote one, and a torn or hand-edited file reading as "go" would
 * resume a queue nobody resumed. The reason says so, so the board shows it.
 */
export function pauseState({ dir = null, now = new Date() } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(fileOf(dir), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { paused: false };
    return { paused: true, by: null, at: null, until: null, reason: `the pause file would not read: ${err.message}` };
  }
  try {
    return readPause(JSON.parse(raw), now);
  } catch (err) {
    return { paused: true, by: null, at: null, until: null, reason: `the pause file is not JSON: ${err.message}` };
  }
}

/** Pause the queue. `for` is a duration (`parseDuration`); omitted, it holds until resumed. */
export function pause({ reason = '', by = null, for: dur = null, dir = null, now = new Date() } = {}) {
  const ms = parseDuration(dur);
  const record = {
    paused: true,
    by: by || null,
    at: now.toISOString(),
    reason: String(reason || '').trim(),
    until: ms ? new Date(now.getTime() + ms).toISOString() : null,
  };
  fs.mkdirSync(dir || CONFIG_DIR, { recursive: true });
  writeJsonAtomic(fileOf(dir), record);
  return readPause(record, now);
}

/**
 * Resume. Removes the file rather than writing `paused: false`, so "no file" stays the
 * one way of saying the queue runs. Resuming a queue that is not paused is not an error.
 */
export function resume({ dir = null } = {}) {
  try {
    fs.unlinkSync(fileOf(dir));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return { paused: false };
}

/** One sentence for a log line or a CLI. */
export function describePause(p, now = new Date()) {
  if (!p?.paused) return p?.expired ? `running — the pause ended at ${p.until}` : 'running';
  const who = p.by ? ` by ${p.by}` : '';
  const when = p.at ? ` at ${p.at}` : '';
  const why = p.reason ? ` — ${p.reason}` : '';
  const till = p.until ? `, until ${p.until}` : ', until resumed';
  return `PAUSED${who}${when}${till}${why}`;
}
