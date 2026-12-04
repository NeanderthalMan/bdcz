import { execFile } from 'node:child_process';
import { mayLaunch } from './launchguard.js';
import { focusSession, sessionReach } from './session.js';

/**
 * Tell Adam, at the Mac, that a window of his has stopped to wait for him.
 *
 * `parkIdle` in lib/advocate.js closes one of Adam's windows — a handoff above all —
 * once it has been quiet for `parkHandIdleMinutes`. That is his rule and it stays: he
 * resumes those by session id. What it left out is the half hour before the close. A
 * handoff successor that finished everything it could and stopped to ask for a decision
 * looked, from across the room, exactly like one still working; nothing said otherwise
 * until the window was gone. Measured on one workspace's bead, 2026-10-22: the successor went
 * quiet at 12:34 with three decisions outstanding, was parked at 13:04, and Adam went
 * looking for a window an hour later and found none.
 *
 * So when one of those windows has been idle for `afterMinutes`, this makes a noise
 * once: a macOS notification with a sound, and — if `focus` is on — the window brought
 * to the front, so the question it is waiting on is the thing on the screen. Once per
 * quiet spell: the key is the session id *and* the moment it went quiet, so a session
 * that is answered, works, and stops again is a new spell and alerts again, while one
 * that simply stays quiet does not ring every tick. `repeatMinutes` re-rings a spell
 * that is still waiting, for anybody who wants nagging; 0, the default, never does.
 *
 * Configurable as `advocates.waitAlert` — see `WAIT_ALERT_DEFAULTS`. Every field is
 * independent: `notify: false, focus: true` raises the window silently, `focus: false`
 * only rings, `enabled: false` is the old behaviour exactly.
 */

/**
 * Each value argued beside it, like `PARK_DEFAULTS` in lib/parked.js.
 */
export const WAIT_ALERT_DEFAULTS = Object.freeze({
  enabled: true,
  /**
   * Which kinds of window ring — the `kind` `launch` registered them under (see
   * `SESSION_KINDS` in lib/reap.js). Handoffs only by default: a worker that stops to
   * ask already files a `human` bead, which reaches the phone, and a chat is a window
   * Adam is usually sitting in. `["*"]` rings for every kind.
   */
  kinds: Object.freeze(['handoff']),
  /**
   * Quiet this long before it rings. Two minutes: long enough that the gap between two
   * turns, or a slow command, is not mistaken for a question; short enough that the
   * answer can come while the session still has its whole context warm.
   */
  afterMinutes: 2,
  /** A macOS notification, with `sound`. */
  notify: true,
  /** A name from /System/Library/Sounds (Glass, Ping, Submarine…), or "" for silence. */
  sound: 'Glass',
  /**
   * Bring the waiting window to the front. It takes the keyboard from whatever you were
   * typing into, which is the point and also the reason it can be turned off.
   */
  focus: true,
  /** Ring the same quiet spell again every this many minutes; 0 rings it once. */
  repeatMinutes: 0,
});

/** The effective settings: the defaults, overlaid by whatever `advocates.waitAlert` sets. */
export function waitAlertOptions(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const D = WAIT_ALERT_DEFAULTS;
  return {
    enabled: o.enabled !== false,
    kinds: Array.isArray(o.kinds) ? o.kinds.map(String) : [...D.kinds],
    afterMinutes: num(o.afterMinutes, 0, 24 * 60, D.afterMinutes),
    notify: o.notify !== false,
    sound: typeof o.sound === 'string' ? o.sound : D.sound,
    focus: o.focus !== false,
    repeatMinutes: num(o.repeatMinutes, 0, 24 * 60, D.repeatMinutes),
  };
}

/**
 * Should this window ring now? A pure function of its arguments, so test/waitalert.mjs
 * can walk every branch with no Mac.
 *
 * `rec` is the open-register row (kind, bead, sessionId), `live` the Claude Code session
 * record (`status`, and `at` — when that status was written, which for `idle` is when it
 * went quiet), `rang` the record of the last ring for this session or undefined.
 * Answers `{ ring: true, spell }` — `spell` is what to store as `rang.spell` — or
 * `{ ring: false, why }`.
 */
export function waitAlertDecision(rec, live, rang, opts, now = new Date()) {
  if (!opts.enabled) return { ring: false, why: 'waitAlert is off' };
  if (!opts.notify && !opts.focus) return { ring: false, why: 'nothing to do — notify and focus are both off' };
  if (!opts.kinds.includes('*') && !opts.kinds.includes(rec?.kind)) {
    return { ring: false, why: `a ${rec?.kind || 'kindless'} window does not ring` };
  }
  if (!live || live.status !== 'idle') return { ring: false, why: 'it is not waiting' };
  const spell = String(live.at || '');
  const quietFor = (now.getTime() - Date.parse(spell)) / 60000;
  if (!Number.isFinite(quietFor)) return { ring: false, why: 'it has not said when it went quiet' };
  if (quietFor < opts.afterMinutes) return { ring: false, why: `quiet for ${Math.round(quietFor)}m of ${opts.afterMinutes}m` };
  if (rang && rang.spell === spell) {
    const since = (now.getTime() - Date.parse(rang.at || '')) / 60000;
    if (!(opts.repeatMinutes > 0) || !(since >= opts.repeatMinutes)) {
      return { ring: false, why: 'already rang for this quiet spell' };
    }
  }
  return { ring: true, spell };
}

/** What the notification says. */
export function waitAlertText(rec, title = '') {
  const what = rec?.bead || rec?.title || 'A session';
  const kind = rec?.kind === 'handoff' ? 'Handoff' : 'Session';
  return {
    title: `${kind} ${what} is waiting on you`,
    message: `${title || rec?.title || what} — it has stopped for a decision. Answer it before it is parked.`,
  };
}

// argv rather than string-building, so a bead title's quotes cannot break the script.
const NOTIFY_SCRIPT = [
  'on run argv',
  'if (item 3 of argv) is "" then',
  'display notification (item 2 of argv) with title (item 1 of argv)',
  'else',
  'display notification (item 2 of argv) with title (item 1 of argv) sound name (item 3 of argv)',
  'end if',
  'end run',
];

/** Post a macOS notification. Resolves true/false; never rejects — a ring is best-effort. */
export function notifyMac({ title, message, sound = '' }, { timeout = 5000, platform = process.platform } = {}) {
  // No osascript off macOS: resolve false (a ring is best-effort) rather than spawning a
  // binary that is not there on every tick. ntfy is the channel on such a host.
  if (platform !== 'darwin') return Promise.resolve(false);
  const args = NOTIFY_SCRIPT.flatMap((l) => ['-e', l]).concat([title, message, sound]);
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', args, { timeout }, (err) => resolve(!err));
  });
}

/**
 * The real ring: the notification, then the window. The default `ring` that
 * `createAdvocates` is handed, and refused inside a suite by `mayLaunch` exactly as a
 * window-opening door is — a test that ticked must not make Adam's Mac chime or steal his
 * keyboard. Resolves `{ notified, focused, why? }`; never rejects.
 */
export async function ringMac({ live, text, opts, platform = process.platform }) {
  if (!mayLaunch()) return { notified: false, focused: false, why: 'refused inside a suite' };
  if (platform !== 'darwin') {
    // One stated reason, no work: the desktop notification is macOS-only. The phone (ntfy)
    // ring is a separate path and is unaffected.
    return { notified: false, focused: false, why: `no desktop notification on ${platform}; ntfy only` };
  }
  const notified = opts.notify ? await notifyMac({ ...text, sound: opts.sound }) : false;
  let focused = false;
  let why;
  if (opts.focus && live?.pid) {
    try {
      const reach = await sessionReach(live.pid);
      if (reach?.can && reach.tty) focused = Boolean(await focusSession(reach.tty, { front: true }));
      else why = reach?.why || 'that window could not be reached';
    } catch (err) {
      why = err.message;
    }
  }
  return { notified, focused, why };
}

/* ------------------------------------------------ waiting, for another machine (bc-d2ope)
 *
 * A host with no desktop — studio — can ring nothing but the phone. Since bc-d2ope a
 * personal handoff opened from the laptop comes up *there*, in tmux, so "a handoff is
 * waiting on you" has to reach the laptop's screen some other way. The ring records what
 * it rang for here; `GET /api/waiting` serves it; the laptop's watcher (lib/remotewait.js)
 * polls that and opens an iTerm window attached to the very tmux window.
 *
 * Kept from the ring until the session is no longer waiting — busy again, or gone — so a
 * watcher that was down at the moment of the ring still sees it on its next poll.
 */
const waiting = new Map();

/** Record a waiting window. `sessionId` is the key; a new spell replaces the old. */
export function noteWaiting(entry) {
  if (entry?.sessionId) waiting.set(entry.sessionId, { ...entry });
}

/** It is not waiting any more. */
export function clearWaiting(sessionId) {
  waiting.delete(sessionId);
}

/** Everything waiting now, oldest spell first. */
export function waitingNow() {
  return [...waiting.values()].sort((a, b) => String(a.spell).localeCompare(String(b.spell)));
}

/** Test seam: forget everything. */
export function resetWaiting() {
  waiting.clear();
}

/**
 * Where a waiting session sits in tmux, for `noteWaiting`: `{ tty, pane, window, session }`
 * or `{}` — never rejects, because a ring must not fail for want of a pane id. `reach`
 * and `locate` are injected so a suite needs neither a pid nor a tmux server.
 */
export async function tmuxPlace(pid, { reach = sessionReach, locate } = {}) {
  try {
    const r = await reach(pid);
    if (!r?.tty) return {};
    const find = locate || (await import('./termbackend-tmux.js')).locateTty;
    return { tty: r.tty, ...((await find(r.tty)) || {}) };
  } catch {
    return {};
  }
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * The one shell line that shows a waiting window on another machine: ssh to the host and
 * open a **grouped** tmux session on the workspace's — so the viewer has its own current
 * window and selecting the waiting one does not move anybody else's view — which is
 * destroyed when the viewer detaches or the window is closed. Measured on studio's tmux
 * 3.4, 2026-11-22: the grouped session selected `@365` while `bc-ada_log` stayed on
 * `@362`. Pure; every argument is quoted for the local shell, and the tmux separators are
 * `\;` so they survive the remote shell too.
 */
export function attachCommand({ ssh, session, window, socket = null, name }) {
  if (!ssh || !session) return null;
  const sock = socket ? (String(socket).includes('/') ? `-S ${shq(socket)} ` : `-L ${shq(socket)} `) : '';
  const view = String(name || `view-${Date.now().toString(36)}`).replace(/[^A-Za-z0-9_-]/g, '_');
  const parts = [`tmux ${sock}new-session -t ${shq(session)} -s ${shq(view)}`, `set-option destroy-unattached on`];
  if (window) parts.push(`select-window -t ${shq(`${view}:${window}`)}`);
  return `ssh -t ${shq(ssh)} ${shq(parts.join(' \\; '))}`;
}

/**
 * The view session a workspace watch runs in: one fixed name per tmux session, so "is this
 * workspace already attached" is a question tmux itself can answer (`has-session`), and
 * `destroy-unattached` makes closing the iTerm window the thing that answers it "no".
 */
export const watchViewName = (session) => `watch-${String(session).replace(/[^A-Za-z0-9_-]/g, '_')}`;

/**
 * iTerm's tmux integration (`-CC`) on a grouped view of a whole tmux session (bc-xl7n.248):
 * one iTerm window with a tab per tmux window, tabs appearing as the advocate opens windows
 * and going as it closes them. Grouped (`new-session -t`) for the same reason `attachCommand`
 * is — the laptop's window size must not resize studio's own panes, which the advocate
 * reads for prompts. `destroy-unattached`: closing the window leaves studio's sessions
 * running and the view gone. Null when there is nowhere to attach.
 */
export function watchCommand({ ssh, session, socket = null }) {
  if (!ssh || !session) return null;
  const sock = socket ? (String(socket).includes('/') ? `-S ${shq(socket)} ` : `-L ${shq(socket)} `) : '';
  const parts = [`tmux ${sock}-CC new-session -t ${shq(session)} -s ${shq(watchViewName(session))}`, `set-option destroy-unattached on`];
  return `ssh -t ${shq(ssh)} ${shq(parts.join(' \\; '))}`;
}

/**
 * The ssh line that asks whether a view session exists (exit 0) — the already-attached check.
 * `view` defaults to the workspace watch's name; the wait watcher passes its `view-<sid8>`.
 */
export function hasViewCommand({ ssh, session, socket = null, view = null }) {
  const sock = socket ? (String(socket).includes('/') ? `-S ${shq(socket)} ` : `-L ${shq(socket)} `) : '';
  return ['ssh', '-o', 'BatchMode=yes', ssh, `tmux ${sock}has-session -t ${shq(`=${view || watchViewName(session)}`)}`];
}
