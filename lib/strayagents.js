/**
 * The backstop for agent windows nothing else will ever close (bc-o6wvm).
 *
 * **What the ordinary close rests on.** `parkIdle` in lib/advocate.js parks and closes a
 * window that has gone quiet, but it walks the `opened` register only, and only the rows
 * of a workspace that has an advocate. A window outside that walk stays on screen for good.
 * Measured on studio, 2026-12-18: 63 live `claude` processes, 38 of them idle for 1–4 days
 * and closed by hand: 22 review windows, 5 scion handoffs and the rest. Three ways in, all
 * found in the state history and the daemon log:
 *
 * - the row was registered and then dropped by the park sweep before the window's first
 *   session record existed (#644's reviewer, 2026-12-14; fixed by bc-88zsk on 2026-12-16);
 * - the row was registered in a workspace with no advocate (scion's handoffs), so no
 *   `parkIdle` ever read it;
 * - the window was parked, its row dropped and its close queued in memory, and then the
 *   daemon stalled and the router replaced it before the close list reached the disk
 *   (#705's and #706's reviewers, 2026-12-19 00:19Z and 00:36Z). The park was on disk,
 *   the row was gone, and no tick would ever look at that window again.
 *
 * **So this does not trust any one door.** It looks at every live session on the host that
 * an agent launched (its argv carries `--permission-mode`, which no hand-typed `claude`
 * does here) and that no advocate's register walk covers, and once its last turn is an
 * hour old it parks it, resumably, and closes it. **Every time it fires is a bug in a
 * launch path**, so it never closes silently: the caller logs each one as a registration
 * miss, naming the window's kind and name.
 *
 * **Idle is read from the transcript, never from a file's mtime.** Claude Code rewrites a
 * live session's transcript twelve hours after the process started (measured: every idle
 * window on studio had an mtime of exactly `startedAt + 12h`, whatever its last turn), so
 * an mtime says when the process was born, not when it last spoke. The last `timestamp` in
 * the `.jsonl` is when the conversation actually moved. No transcript, no close.
 *
 * Hand-opened windows are never touched: no `--permission-mode`, no candidate.
 *
 * Pure except `lastTurnAt`, which reads the tail of one file.
 */
import fs from 'node:fs';

import { KINDS } from './tokenspend.js';

/** How long an unregistered agent window must be quiet before the backstop closes it. */
export const STRAY_DEFAULTS = Object.freeze({ parkStrayIdleMinutes: 60 });

/**
 * Was this process started by an agent? A `claude` whose argv names a permission mode.
 * Every door in lib/session.js passes one (`--permission-mode <mode>`), and so does
 * bin/open-handoff's fallback; a window Adam opens by typing `claude` does not.
 */
export function agentLaunched(args) {
  const text = String(args || '');
  return /(^|[\s/])claude(\s|$)/.test(text) && /(^|\s)--permission-mode(\s|=)/.test(text);
}

const UNANCHORED = KINDS.map(([kind, re]) => [kind, new RegExp(re.source.replace(/^\^/, ''), re.flags)]);
// lib/tokenspend.js names them after the transcript's brief; the register's kinds are
// SESSION_KINDS in lib/reap.js. Only the ones that differ.
const AS_SESSION_KIND = { worker: 'work', 'effort-worker': 'plan', 'conflict-resolve': 'conflict' };

/** Which kind of window, read off the brief on its command line, or `'agent'` when none matches. */
export function kindFromArgs(args) {
  // Unanchored, because the brief sits after the flags, so the earliest match wins: a brief
  // quotes other briefs' openings further down, never above its own first line.
  const text = String(args || '');
  let best = null;
  for (const [kind, re] of UNANCHORED) {
    const m = re.exec(text);
    if (m && (best === null || m.index < best.at)) best = { kind, at: m.index };
  }
  return best ? AS_SESSION_KIND[best.kind] || best.kind : 'agent';
}

/**
 * The time of the last line in a transcript that carries one, as epoch ms, or null.
 * Reads the last 256 KB: a turn's final lines are small, and a tool result large enough
 * to push every timestamp out of that window still ends in a line that carries one.
 */
export function lastTurnAt(file, { bytes = 256 * 1024 } = {}) {
  if (!file) return null;
  let fd;
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.toString('utf8');
    const re = /"timestamp"\s*:\s*"([^"]+)"/g;
    let best = null;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const t = Date.parse(m[1]);
      if (Number.isFinite(t) && (best === null || t > best)) best = t;
    }
    return best;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * What to do about one live session. Pure.
 *
 * - `args` — its command line (null when `ps` could not see it: then nothing is done).
 * - `row` — its `opened` register row, or null.
 * - `advocated` — does the row's workspace have an advocate here, i.e. will `parkIdle` read it.
 * - `held` — does an advocate already hold it (a worker slot, or the closing list).
 * - `lastAt` — epoch ms of its last turn, from `lastTurnAt`.
 *
 * Answers `{ act: 'skip' | 'wait' | 'close', why, idleFor? }`; `why` on a close is the
 * registration miss in words, for the log line.
 */
export function strayDecision(
  session,
  { args = null, row = null, advocated = false, held = false, lastAt = null, idleMinutes = 60, now = Date.now() } = {}
) {
  if (!session?.sessionId) return { act: 'skip', why: 'no session id' };
  if (args == null) return { act: 'skip', why: 'its command line could not be read' };
  if (!agentLaunched(args)) return { act: 'skip', why: 'opened by hand' };
  if (held) return { act: 'skip', why: 'an advocate holds it' };
  if (row && advocated) return { act: 'skip', why: 'registered — the park sweep owns it' };
  if (session.status === 'busy') return { act: 'wait', why: 'it is working' };
  if (!Number.isFinite(lastAt)) return { act: 'wait', why: 'its last turn could not be read' };
  const idleFor = (now - lastAt) / 60000;
  if (idleFor < idleMinutes) return { act: 'wait', why: `quiet for ${Math.round(idleFor)}m of ${idleMinutes}m`, idleFor };
  const miss = row
    ? `registered in ${row.workspace || 'no workspace'}, which has no advocate, so no park sweep reads its row`
    : 'not in the open register — the launch path that opened it never registered it, or its row was lost';
  return { act: 'close', why: miss, idleFor };
}
