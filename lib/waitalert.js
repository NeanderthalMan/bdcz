import { execFile, spawn } from 'node:child_process';
import { constants as fsc } from 'node:fs';
import { open as fsOpen } from 'node:fs/promises';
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
 * The OSC 9 escape that asks iTerm to post a notification of its own. Pure. Control
 * characters are stripped, so a bead title cannot end the sequence early or smuggle
 * another one in.
 */
export function osc9(title, message) {
  const clean = (s) => String(s || '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim();
  const body = [clean(title), clean(message)].filter(Boolean).join(' — ');
  return `\x1b]9;${body}\x07`;
}

/**
 * Post the notification *through iTerm*, by writing OSC 9 to the tty of the iTerm session
 * it is about. `display notification` from osascript belongs to Script Editor, so
 * clicking it opened Script Editor; a notification iTerm posts belongs to the session that
 * emitted it, and clicking it brings that very tab to the front. iTerm posts these only
 * with its profile's Terminal ▸ "Send escape sequence-generated alerts" on (the default).
 *
 * The bytes go to the terminal, not to the program reading the tty, so the session's
 * input is untouched. Non-blocking: a tty whose output is stopped (^S) refuses rather
 * than hanging the tick. Resolves true/false; never rejects.
 */
export async function notifyIterm(tty, { title, message, sound = '' }, { platform = process.platform } = {}) {
  if (platform !== 'darwin' || !/^\/dev\/ttys\d+$/.test(String(tty || ''))) return false;
  let fh;
  try {
    fh = await fsOpen(tty, fsc.O_WRONLY | fsc.O_NOCTTY | fsc.O_NONBLOCK);
    await fh.write(osc9(title, message));
  } catch {
    return false;
  } finally {
    await fh?.close().catch(() => {});
  }
  // OSC 9 carries no sound; play the one `display notification` would have.
  if (sound && /^[A-Za-z0-9 _-]+$/.test(sound)) {
    try {
      spawn('/usr/bin/afplay', [`/System/Library/Sounds/${sound}.aiff`], { stdio: 'ignore', detached: true })
        .on('error', () => {})
        .unref();
    } catch {
      /* best-effort */
    }
  }
  return true;
}

/**
 * The real ring: the notification, then the window. The default `ring` that
 * `createAdvocates` is handed, and refused inside a suite by `mayLaunch` exactly as a
 * window-opening door is — a test that ticked must not make Adam's Mac chime or steal his
 * keyboard. The notification is iTerm's, posted from the waiting session's own tty, so
 * clicking it opens that session; `display notification` only when the session is not in
 * an iTerm window this Mac can reach. Resolves `{ notified, focused, why? }`; never rejects.
 */
export async function ringMac({ live, text, opts, platform = process.platform }) {
  if (!mayLaunch()) return { notified: false, focused: false, why: 'refused inside a suite' };
  if (platform !== 'darwin') {
    // One stated reason, no work: the desktop notification is macOS-only. The phone (ntfy)
    // ring is a separate path and is unaffected.
    return { notified: false, focused: false, why: `no desktop notification on ${platform}; ntfy only` };
  }
  let reach = null;
  let why;
  if (live?.pid) {
    try {
      reach = await sessionReach(live.pid);
      if (!reach?.can || !reach.tty) why = reach?.why || 'that window could not be reached';
    } catch (err) {
      why = err.message;
    }
  }
  const tty = reach?.can ? reach.tty : null;
  let notified = false;
  if (opts.notify) {
    notified = tty ? await notifyIterm(tty, { ...text, sound: opts.sound }) : false;
    if (!notified) notified = await notifyMac({ ...text, sound: opts.sound });
  }
  let focused = false;
  if (opts.focus && tty) {
    try {
      focused = Boolean(await focusSession(tty, { front: true }));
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
export function watchCommand({ ssh, session, socket = null, window = null }) {
  if (!ssh || !session) return null;
  const sock = socket ? (String(socket).includes('/') ? `-S ${shq(socket)} ` : `-L ${shq(socket)} `) : '';
  const view = watchViewName(session);
  const parts = [`tmux ${sock}-CC new-session -t ${shq(session)} -s ${shq(view)}`, `set-option destroy-unattached on`];
  // With a window, the watch comes up with that tab in front (bc-su2xm).
  if (window) parts.push(`select-window -t ${shq(`${view}:${window}`)}`);
  return `ssh -t ${shq(ssh)} ${shq(parts.join(' \\; '))}`;
}

/**
/**
 * The ssh argv that brings one window to the front of a workspace watch that is already
 * attached (bc-su2xm): `select-window` on the watch view, which iTerm's `-CC` client hears
 * as the view's current window changing and answers by selecting that tab. No new iTerm
 * window: the tab is already there. Null when there is nowhere to select.
 */
export function selectWatchedCommand({ ssh, session, window, socket = null }) {
  if (!ssh || !session || !window) return null;
  const sock = socket ? (String(socket).includes('/') ? `-S ${shq(socket)} ` : `-L ${shq(socket)} `) : '';
  return ['ssh', '-o', 'BatchMode=yes', ssh, `tmux ${sock}select-window -t ${shq(`${watchViewName(session)}:${window}`)}`];
}

/**
 * The ssh line that asks whether a view session exists (exit 0) — the already-attached check.
 * `view` defaults to the workspace watch's name; a caller may name another view.
 */
export function hasViewCommand({ ssh, session, socket = null, view = null }) {
  const sock = socket ? (String(socket).includes('/') ? `-S ${shq(socket)} ` : `-L ${shq(socket)} `) : '';
  return ['ssh', '-o', 'BatchMode=yes', ssh, `tmux ${sock}has-session -t ${shq(`=${view || watchViewName(session)}`)}`];
}
