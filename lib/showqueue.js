/**
 * Which other machines are watching this daemon, and the windows waiting to be shown on
 * one of them (bc-9z15f).
 *
 * The terminal sheet (public/ctxterm.js) opens a discussion session on a card's bead in
 * tmux on this host. "On this host" is not where you are sitting when this host is
 * studio and you are at the M4: so the sheet offers every machine connected to this
 * daemon as well, and choosing one opens the session here, as before, and asks that
 * machine to show it.
 *
 * **Connected means polling.** A Mac whose `remoteWorkspaces` names this daemon with an
 * `ssh` already asks `GET /api/waiting` every 30 seconds (lib/remotewait.js) and can show
 * any tmux window of this host as a tab of the workspace's `-CC` watch
 * (`showRemoteWindow`). Since bc-9z15f it says who it is (`?host=`) when it asks, and the
 * answer carries the show requests addressed to it. So there is no new connection, no
 * inbound port on the Mac and no second credential: a host is listed when it has asked
 * within `CONNECTED_MS`, and a request reaches it on its next poll.
 *
 * In memory on purpose. Both halves refill within one poll interval — a backend swap
 * costs at most one 30-second gap in the host list — and a show request nobody collects
 * within `PENDING_MS` is a window you stopped waiting for; the session itself is still in
 * tmux, and the sheet already printed the attach line for it.
 */

export const CONNECTED_MS = 2 * 60_000;
export const PENDING_MS = 10 * 60_000;
const MAX_PENDING = 20;

/** A host is lib/handsession.js `localHost()`'s shape: lower-case, digits and dashes. */
export const validHostName = (h) => typeof h === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(h);

export function createShowQueue({ now = () => Date.now() } = {}) {
  const seen = new Map(); // host -> { at, platform }
  const pending = new Map(); // host -> [{ ...item, at }]

  const fresh = (list) => list.filter((x) => now() - x.at < PENDING_MS);

  return {
    /** A host asked. Returns false (and records nothing) for a name that is not a host name. */
    note(host, { platform = null } = {}) {
      if (!validHostName(host)) return false;
      seen.set(host, { at: now(), platform: platform ? String(platform).slice(0, 16) : null });
      return true;
    },

    /** The hosts that asked within `CONNECTED_MS`, most recent first, never `except`. */
    connected({ except = null } = {}) {
      const out = [];
      for (const [host, s] of seen) {
        if (host === except) continue;
        if (now() - s.at < CONNECTED_MS) out.push({ host, seenAt: new Date(s.at).toISOString(), platform: s.platform });
      }
      return out.sort((a, b) => b.seenAt.localeCompare(a.seenAt));
    },

    isConnected(host) {
      const s = seen.get(host);
      return Boolean(s && now() - s.at < CONNECTED_MS);
    },

    /** Address a window to `host`'s next poll. The oldest drops past `MAX_PENDING`. */
    enqueue(host, item) {
      if (!validHostName(host)) return false;
      const list = fresh(pending.get(host) || []);
      list.push({ ...item, at: now() });
      pending.set(host, list.slice(-MAX_PENDING));
      return true;
    },

    /** Everything addressed to `host` that has not gone stale, handed over once. */
    take(host) {
      const list = fresh(pending.get(host) || []);
      pending.delete(host);
      return list.map(({ at, ...item }) => ({ ...item, queuedAt: new Date(at).toISOString() }));
    },
  };
}

/** The daemon's one queue. */
export const showQueue = createShowQueue();
