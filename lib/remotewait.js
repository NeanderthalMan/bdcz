/**
 * A handoff on another machine has stopped to wait for you — show it here (bc-d2ope).
 *
 * Since bc-d2ope a personal handoff opened from the laptop comes up on studio, in tmux,
 * where nobody is looking. Studio's wait alert (lib/waitalert.js) still notices it has
 * gone quiet, but on a host with no desktop it can only ring the phone. So this, on the
 * Mac: every `intervalMs` it asks each remote daemon that has an `ssh` destination in
 * `remoteWorkspaces` for `GET /api/waiting`, and for each waiting window it has not shown
 * yet — keyed by session *and* quiet spell, so an answered-then-waiting-again session
 * shows again — it posts a notification and opens an iTerm window running
 * `ssh -t <host> tmux new-session -t bc-<ws> …`, attached to that very window
 * (`attachCommand`). Detach (or close the window) and the viewer session is gone; the
 * agent keeps running on studio.
 *
 * Active backend only, like the reaper: a standby must not open windows too.
 */
import { execFile } from 'node:child_process';
import { mayLaunch } from './launchguard.js';
import { remoteWorkspaces } from './remotews.js';
import { attachCommand, hasViewCommand, notifyIterm, notifyMac, watchCommand } from './waitalert.js';

export const REMOTE_WAIT_INTERVAL_MS = 30_000;

/**
 * The daemons worth asking: one per url that some workspace gives an `ssh` for, with the
 * workspaces that ssh covers. A url no entry gives an `ssh` is skipped — there would be
 * no way to attach to what it said. Pure.
 */
export function attachTargets(cfg) {
  const by = new Map();
  for (const [name, r] of Object.entries(remoteWorkspaces(cfg).remote)) {
    if (!r.ssh) continue;
    const t = by.get(r.url) || { url: r.url, token: r.token || cfg?.token || null, ssh: r.ssh, workspaces: new Set() };
    t.workspaces.add(name);
    by.set(r.url, t);
  }
  return [...by.values()];
}

/** The key one showing is remembered by: daemon, session and quiet spell — a new spell is a new key. */
export const spellKey = (target, row) => `${target.url} ${row.sessionId}@${row.spell}`;

/** The rows of one daemon's answer that belong to a workspace `target` covers. Pure. */
export function covered(target, body) {
  const rows = Array.isArray(body?.rows) ? body.rows : [];
  return rows.filter((r) => r?.sessionId && r.spell && target.workspaces.has(r.workspace));
}

/** The tmux view session a waiting row is shown in: one fixed name per Claude session. */
export const waitViewName = (row) => `view-${String(row.sessionId).slice(0, 8)}`;

/** The shell line for one waiting row, or null when it carries nowhere to attach. */
export function commandFor(target, body, row) {
  return attachCommand({
    ssh: target.ssh,
    session: row.session || null,
    window: row.window || null,
    socket: body?.socket || null,
    name: waitViewName(row),
  });
}

// argv, so a command's quotes cannot break the AppleScript.
const ITERM_SCRIPT = [
  'on run argv',
  'tell application "iTerm2"',
  'set w to (create window with default profile)',
  'tell current session of w to write text (item 1 of argv)',
  'activate',
  'end tell',
  'end run',
];

/**
 * Open a new iTerm window typing `command`. Resolves true/false; never rejects. Refused
 * inside a suite (`mayLaunch`) and off a Mac.
 */
export function openInIterm(command, { platform = process.platform, timeout = 10_000 } = {}) {
  if (!mayLaunch() || platform !== 'darwin' || !command) return Promise.resolve(false);
  const args = ITERM_SCRIPT.flatMap((l) => ['-e', l]).concat([command]);
  return new Promise((resolve) => execFile('/usr/bin/osascript', args, { timeout }, (err) => resolve(!err)));
}

/**
 * The tty of the iTerm session on this Mac whose ssh is attached to tmux view `view`, or
 * null. Read off `ps`: the ssh line carries the view name (`-s 'view-…'`), and its tty is
 * the iTerm session's. Never rejects.
 */
export function viewTty(view, { platform = process.platform } = {}) {
  if (platform !== 'darwin' || !view) return Promise.resolve(null);
  return new Promise((resolve) =>
    execFile('/bin/ps', ['-ax', '-o', 'tty=,command='], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(null);
      for (const line of String(out || '').split('\n')) {
        const m = line.trim().match(/^(ttys\d+)\s+(\S*ssh)\s(.*)$/);
        if (m && m[3].includes(`'${view}'`)) return resolve(`/dev/${m[1]}`);
      }
      resolve(null);
    })
  );
}

/**
 * The notification for a waiting remote window: posted through the iTerm session attached
 * to its view (lib/waitalert.js `notifyIterm`), so clicking it brings that window up
 * rather than Script Editor. A window just opened needs a moment for its ssh to start, so
 * the tty is looked for a few times; `display notification` if it never turns up.
 */
export async function notifyRemote({ title, message, sound = '', view = null }, { tries = 6, gapMs = 500, find = viewTty } = {}) {
  for (let i = 0; view && i < tries; i++) {
    const tty = await find(view);
    if (tty && (await notifyIterm(tty, { title, message, sound }))) return true;
    if (i < tries - 1) await new Promise((r) => setTimeout(r, gapMs));
  }
  return notifyMac({ title, message, sound });
}

/**
 * One poll of every target. `seen` is mutated: shown keys are added, and keys a daemon
 * no longer lists are dropped, so it never grows. A daemon that does not answer leaves
 * its keys alone — "could not ask" is not "nothing is waiting".
 */
export async function pollRemoteWaiting({
  cfg,
  seen,
  fetchImpl = globalThis.fetch,
  open = openInIterm,
  notify = notifyRemote,
  log = console,
  timeoutMs = 8000,
  attached = (target, row, socket) => viewAttached(target, row.session, socket, { view: waitViewName(row) }),
}) {
  const opened = [];
  for (const target of attachTargets(cfg)) {
    let body;
    try {
      const res = await fetchImpl(`${target.url}/api/waiting`, {
        headers: { 'x-beadcause-token': target.token || '' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) continue;
      body = await res.json();
    } catch {
      continue;
    }
    const rows = covered(target, body);
    const listed = new Set(rows.map((r) => spellKey(target, r)));
    for (const k of [...seen]) if (k.startsWith(`${target.url} `) && !listed.has(k)) seen.delete(k);
    for (const row of rows) {
      if (seen.has(spellKey(target, row))) continue;
      const cmd = commandFor(target, body, row);
      if (!cmd) continue; // no tmux place yet — the next poll, once studio has found it
      seen.add(spellKey(target, row));
      const what = row.bead || row.title || row.sessionId.slice(0, 8);
      // bc-dr874: `seen` is in memory and keyed per spell, so a daemon restart or a new
      // spell would open a second window on a viewer that is still up — and tmux refuses it
      // (`duplicate session`), leaving a dead window. Ask tmux; a closed window's view is
      // gone (destroy-unattached), so that one does open again.
      if (await attached(target, row, body?.socket || null)) {
        await notify({ title: `Handoff ${what} is waiting on you`, message: `${row.title || what} — on ${body.host || target.ssh}. Its window is already open.`, sound: 'Glass', view: waitViewName(row) });
        log.log?.(`[remotewait] ${row.workspace}/${what} waiting on ${target.ssh} — its window is already open`);
        opened.push({ workspace: row.workspace, bead: row.bead, command: cmd, ok: true, already: true });
        continue;
      }
      // Opened first, so the notification can come from the window it is about (a
      // `display notification` click opened Script Editor).
      const ok = await open(cmd);
      await notify({ title: `Handoff ${what} is waiting on you`, message: `${row.title || what} — on ${body.host || target.ssh}. ${ok ? 'Opened it here.' : 'Could not open a window for it.'}`, sound: 'Glass', view: ok ? waitViewName(row) : null });
      log.log?.(`[remotewait] ${row.workspace}/${what} waiting on ${target.ssh} — ${ok ? 'opened a window attached to it' : 'could not open a window'}`);
      opened.push({ workspace: row.workspace, bead: row.bead, command: cmd, ok });
    }
  }
  return opened;
}

/** Start the watcher; returns the interval, or null when nothing has an `ssh`. */
export function startRemoteWaitWatcher(cfg, { intervalMs = REMOTE_WAIT_INTERVAL_MS, platform = process.platform } = {}) {
  if (platform !== 'darwin' || !attachTargets(cfg).length) return null;
  const seen = new Set();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await pollRemoteWaiting({ cfg, seen });
    } catch (err) {
      console.error(`[remotewait] ${err.message}`);
    } finally {
      busy = false;
    }
  };
  const t = setInterval(tick, intervalMs);
  t.unref?.();
  return t;
}

/**
 * The live sessions on this host, as the menu bar icon lists them (bc-vvpvs, the tray's
 * "Live sessions" submenu). `rows` are `collectSessionRows`' rows; only the `live` ones
 * with a pid survive, newest transcript first. On a tmux host `place` is `tmuxPlace`,
 * and each row carries the tmux `session`/`window` its pid runs in — what a Mac needs to
 * open a window attached to it (`attachCommand`). A session outside tmux, or any session
 * on a Mac, carries nulls there. Never rejects: `place` failing is "not in tmux".
 */
export async function liveSessionRows(rows, { place = null } = {}) {
  const live = (Array.isArray(rows) ? rows : []).filter(
    (r) => r?.status === 'live' && Number.isInteger(r.pid) && r.pid > 0
  );
  live.sort((a, b) => String(b.transcriptAt || '').localeCompare(String(a.transcriptAt || '')));
  return Promise.all(
    live.map(async (r) => {
      const where = place ? await Promise.resolve(place(r.pid)).catch(() => ({})) : {};
      return {
        pid: r.pid,
        sessionId: r.sessionId || null,
        name: r.name || '',
        workspace: r.workspace || null,
        bead: r.bead || null,
        dir: r.dir || null,
        transcriptAt: r.transcriptAt || null,
        transcriptAge: r.transcriptAge || null,
        session: where?.session || null,
        window: where?.window || null,
      };
    })
  );
}

const bare = (u) => String(u || '').replace(/\/+$/, '');

/**
 * Open a window on this Mac attached to one live session on another machine — the tray's
 * click on a remote row. Asks that daemon's `GET /api/live-sessions` for where the
 * session is *now* (a window number the menu read a minute ago may have moved), then
 * builds the same grouped-session `attachCommand` the wait watcher uses and opens it in
 * iTerm. Answers `{ ok, status, error?, command? }`; never rejects.
 */
export async function attachRemoteSession({
  cfg,
  url,
  sessionId,
  fetchImpl = globalThis.fetch,
  open = openInIterm,
  timeoutMs = 8000,
}) {
  if (!url || !sessionId) return { ok: false, status: 400, error: 'name a daemon url and a sessionId' };
  const target = attachTargets(cfg).find((t) => bare(t.url) === bare(url));
  if (!target) {
    return { ok: false, status: 404, error: `no remoteWorkspaces entry for ${bare(url)} gives an ssh destination` };
  }
  let body;
  try {
    const res = await fetchImpl(`${bare(target.url)}/api/live-sessions`, {
      headers: { 'x-beadcause-token': target.token || '' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, status: 502, error: `${bare(target.url)} answered ${res.status}` };
    body = await res.json();
  } catch (err) {
    return { ok: false, status: 502, error: `${bare(target.url)} did not answer: ${err.message}` };
  }
  const row = (body?.rows || []).find((r) => r?.sessionId === sessionId);
  if (!row) return { ok: false, status: 404, error: 'that session is no longer live there' };
  const command = commandFor(target, body, row);
  if (!command) {
    return { ok: false, status: 409, error: `that session is not running inside tmux on ${body?.host || 'that host'}` };
  }
  const opened = await open(command);
  return opened ? { ok: true, status: 200, command } : { ok: false, status: 500, error: 'iTerm did not open', command };
}

/** Does `ssh <host> tmux has-session` say the view exists? Resolves true/false; never rejects. */
export function viewAttached(target, session, socket, { run = execFile, timeout = 8000, view = null } = {}) {
  const [cmd, ...args] = hasViewCommand({ ssh: target.ssh, session, socket, view });
  return new Promise((resolve) => run(cmd, args, { timeout }, (err) => resolve(!err)));
}

/**
 * Open one iTerm window on this Mac watching a whole workspace on another machine
 * (bc-xl7n.248): a `tmux -CC` attach per tmux session that workspace's live sessions run
 * in (normally just `bc-<workspace>`), which iTerm shows as a window with a tab per tmux
 * window. A session already watched is skipped — asked of tmux, so a window closed by
 * hand counts as not watched. Answers `{ ok, status, error?, opened[], already[] }`;
 * never rejects. `409` when nothing of that workspace is inside tmux there.
 */
export async function watchRemoteWorkspace({
  cfg,
  url,
  workspace,
  fetchImpl = globalThis.fetch,
  open = openInIterm,
  attached = viewAttached,
  timeoutMs = 8000,
}) {
  if (!url || !workspace) return { ok: false, status: 400, error: 'name a daemon url and a workspace' };
  const target = attachTargets(cfg).find((t) => bare(t.url) === bare(url));
  if (!target) {
    return { ok: false, status: 404, error: `no remoteWorkspaces entry for ${bare(url)} gives an ssh destination` };
  }
  if (!target.workspaces.has(workspace)) {
    return { ok: false, status: 404, error: `${workspace} is not a workspace ${bare(url)} serves` };
  }
  let body;
  try {
    const res = await fetchImpl(`${bare(target.url)}/api/live-sessions`, {
      headers: { 'x-beadcause-token': target.token || '' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, status: 502, error: `${bare(target.url)} answered ${res.status}` };
    body = await res.json();
  } catch (err) {
    return { ok: false, status: 502, error: `${bare(target.url)} did not answer: ${err.message}` };
  }
  const sessions = [...new Set((body?.rows || []).filter((r) => r?.workspace === workspace && r.session).map((r) => r.session))];
  if (!sessions.length) {
    return { ok: false, status: 409, error: `no ${workspace} session is running inside tmux on ${body?.host || 'that host'}` };
  }
  const opened = [];
  const already = [];
  for (const session of sessions) {
    if (await attached(target, session, body?.socket || null)) {
      already.push(session);
      continue;
    }
    const command = watchCommand({ ssh: target.ssh, session, socket: body?.socket || null });
    if (command && (await open(command))) opened.push(session);
    else return { ok: false, status: 500, error: 'iTerm did not open', opened, already };
  }
  return { ok: true, status: 200, opened, already };
}
