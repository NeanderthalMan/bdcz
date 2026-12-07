/**
 * The orphan guard's clock — how long the router has *really* been silent. bc-s7nxp.
 *
 * bin/beadcause.js exits a backend that has heard nothing from its router for
 * `ORPHAN_MS`, because a backend stranded by a SIGKILLed router still holds a poller and
 * the replacement router starts another (see the guard there). The silence it measures
 * used to be plain wall-clock time since the last authenticated control call, and that
 * is wrong in exactly one way: **a backend whose own event loop is stalled hears nothing
 * either.** The router's heartbeat is sitting in the socket, unread, because the loop
 * that would read it is busy.
 *
 * Measured on 2026-11-12: a Mac swapping hard (12.5GB of swap, load 58) made every
 * synchronous spawn and fs call on the loop 10–100× slower, `GET /api/sessions` held the
 * loop for 58–265s at a stretch, and when it let go the guard's timer ran before the poll
 * phase that would have read the queued heartbeats — so it saw a minute of "silence",
 * exited 0, and the router started a replacement with every cache cold, which stalled
 * again. A crash loop every 3–6 minutes for nine hours, with the router alive the whole
 * time and the merge queue going nowhere.
 *
 * So only time the loop was available counts. Each tick knows when the previous one ran;
 * whatever a tick is late by beyond its own interval is time the loop was not ours, and
 * the silence clock is pushed forward by that much. A router that really is gone is still
 * caught: once the loop is free again, its silence accrues at the normal rate and the
 * guard fires `ORPHAN_MS` of *responsive* time later.
 */

/**
 * `{ heard(now), tick(now) }` — call `heard` on every router contact and `tick` from the
 * interval. `tick` answers `{ orphaned, silentMs, stalledMs }`, where `stalledMs` is how
 * much of the wait since the previous tick the loop was unavailable for (0 on a tick that
 * ran on time).
 */
export function orphanClock({ orphanMs, intervalMs, now = Date.now() }) {
  let lastContact = now;
  let lastTick = now;
  return {
    heard(at = Date.now()) {
      lastContact = at;
    },
    tick(at = Date.now()) {
      const late = Math.max(0, at - lastTick - intervalMs);
      lastTick = at;
      // Slack of one interval: a timer that fires a few hundred ms late is just a timer,
      // and only a stall that ate a whole interval is evidence the loop was not ours.
      const stalledMs = late > intervalMs ? late : 0;
      if (stalledMs) lastContact = Math.min(at, lastContact + stalledMs);
      const silentMs = at - lastContact;
      return { orphaned: silentMs >= orphanMs, silentMs, stalledMs };
    },
  };
}
