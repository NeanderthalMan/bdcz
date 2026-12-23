/**
 * Adam's own Claude windows that have gone quiet — listed, never closed by us (bc-i4mr3).
 *
 * beadcause closes the windows it opened (lib/reap.js, `parkIdle` in lib/advocate.js,
 * and bc-o6wvm's backstop for agent windows). It must never close a window Adam opened
 * himself: he closes those, and he decides when. On 2026-12-18 a dozen of them had sat
 * idle for one to four days across three repos. So this does the one
 * thing that makes his own close easy: it lists them on the Advocates console, with a
 * Close button per row, and a close happens only when that button is pressed.
 *
 * **Whose window it is.** A live `~/.claude/sessions` record (`liveSessions` in
 * lib/claude.js) whose process was launched *without* `--permission-mode` — every door
 * beadcause opens passes one (`sessionCommand` in lib/session.js) — and whose session is
 * not in the `opened` register beadcause keeps for the windows it launched
 * (`registerOpen` in lib/parked.js). A pid `ps` has no line for is unknown, and unknown is
 * never listed: offering to kill a process whose command line nobody has read is the
 * one mistake this must not make.
 *
 * **How long it has been idle.** From the last `timestamp` inside the transcript, never
 * from the file's mtime: bc-o6wvm found every transcript's mtime bumped to the same day,
 * including sessions with no turn in four days. A transcript with no timestamp in its
 * tail, or none on disk, has no measurable idleness and is not listed.
 *
 * **How a close works.** SIGTERM, which Claude Code exits on cleanly, so the conversation
 * is still there for `claude --resume`. `closeIdleWindow` re-checks everything above
 * against the machine at the moment of the press — the row on the phone may be minutes
 * old, and a window Adam has since typed into is no longer idle.
 */
import fs from 'node:fs';
import { signal as sendSignal } from './reap.js';
import { transcriptFile } from './transcript.js';

/** Idle for longer than this to be listed: a day. */
export const IDLE_HAND_MS = 24 * 60 * 60 * 1000;

/** `--permission-mode x`, `--permission-mode=x`. Agent launches all pass it. */
const PERMISSION_MODE_RE = /(^|\s)--permission-mode(\s|=)/;

/** The program on the command line is `claude` (bare, or by path). */
const CLAUDE_RE = /^\s*(\S*\/)?claude(\s|$)/;

/**
 * Is this command line a window Adam opened by hand? `null` for no command line at all:
 * not ours to guess about.
 */
export function handLaunched(args) {
  if (typeof args !== 'string' || !args.trim()) return null;
  if (!CLAUDE_RE.test(args)) return false;
  return !PERMISSION_MODE_RE.test(args);
}

/**
 * The last `timestamp` in a transcript, as epoch ms, or null.
 *
 * Reads the file backwards in chunks until it finds a line carrying one, so a long
 * conversation costs a few kilobytes rather than its whole size. Lines that are not JSON
 * (a half-written last line, a chunk boundary) are skipped. `maxBytes` bounds the walk.
 */
export function lastTimestamp(file, { chunk = 64 * 1024, maxBytes = 4 * 1024 * 1024 } = {}) {
  if (!file) return null;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    let end = size;
    let carry = '';
    let read = 0;
    while (end > 0 && read < maxBytes) {
      const start = Math.max(0, end - chunk);
      const buf = Buffer.alloc(end - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      read += buf.length;
      const text = buf.toString('utf8') + carry;
      const lines = text.split('\n');
      // The first piece may be the tail of a line that starts in the previous chunk.
      carry = start > 0 ? lines.shift() : '';
      for (let i = lines.length - 1; i >= 0; i--) {
        const at = stampOf(lines[i]);
        if (at != null) return at;
      }
      end = start;
    }
    if (carry) return stampOf(carry);
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function stampOf(line) {
  if (!line || !line.includes('"timestamp"')) return null;
  try {
    const t = Date.parse(JSON.parse(line)?.timestamp);
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

/** The project a row is labelled with: the workspace, else the directory's last part. */
const projectOf = (s) => s.workspace || s.where || s.cwd || '';

/**
 * Every hand-opened window idle longer than `idleMs`, idlest first.
 *
 * Pure but for `lastAt`, which is injected: `sessions` is `liveSessions(cfg)`, `lines` is
 * `liveProcessLines()`, `opened` is `state.opened`, and `lastAt(session)` answers the
 * transcript's last timestamp (epoch ms) or null.
 */
export function idleHandWindows({ sessions = [], lines = [], opened = {}, lastAt, now = Date.now(), idleMs = IDLE_HAND_MS } = {}) {
  const argsOf = new Map(lines.map((l) => [Number(l.pid), String(l.args || '')]));
  const ours = opened || {};
  const rows = [];
  for (const s of sessions) {
    if (!s?.pid || !s.sessionId) continue;
    if (handLaunched(argsOf.get(Number(s.pid))) !== true) continue;
    if (Object.prototype.hasOwnProperty.call(ours, String(s.sessionId))) continue;
    const at = lastAt(s);
    if (!Number.isFinite(at)) continue;
    const idle = now - at;
    if (idle <= idleMs) continue;
    rows.push({
      pid: s.pid,
      sessionId: s.sessionId,
      name: s.name || '',
      project: projectOf(s),
      workspace: s.workspace || null,
      cwd: s.cwd || '',
      lastAt: new Date(at).toISOString(),
      idleMs: idle,
    });
  }
  return rows.sort((a, b) => b.idleMs - a.idleMs);
}

/** The injected reads, bound to the real machine. */
export function transcriptLastAt(cfg) {
  return (s) => lastTimestamp(transcriptFile(cfg, { cwd: s.cwd, sessionId: s.sessionId }));
}

/**
 * Close one listed window, at Adam's press. Re-derives the list from the machine now
 * and refuses anything no longer on it — gone, a different conversation under that pid,
 * a window beadcause opened, or one that has had a turn since.
 *
 * `{ ok: true, row }` once SIGTERM is sent; `{ ok: false, status, error }` otherwise.
 */
export function closeIdleWindow({ pid, sessionId, sessions, lines, opened, lastAt, now = Date.now(), idleMs = IDLE_HAND_MS, signal = sendSignal } = {}) {
  const want = Number(pid);
  if (!Number.isInteger(want) || want <= 0) return { ok: false, status: 400, error: 'no window named' };
  const live = (sessions || []).find((s) => s.pid === want);
  if (!live) return { ok: false, status: 404, error: `no session running as pid ${want}` };
  if (sessionId && String(live.sessionId) !== String(sessionId)) {
    return { ok: false, status: 409, error: `pid ${want} is on a different conversation now` };
  }
  const row = idleHandWindows({ sessions: [live], lines, opened, lastAt, now, idleMs })[0];
  if (!row) {
    return {
      ok: false,
      status: 409,
      error: `pid ${want} is not a hand-opened window idle over a day any more — left open`,
    };
  }
  if (!signal(want, 'SIGTERM')) return { ok: false, status: 404, error: `pid ${want} had already exited` };
  return { ok: true, row };
}
