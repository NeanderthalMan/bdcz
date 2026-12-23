/* Desktop notifications from the web app (bc-s8o5m).

   The menu bar icon (macos/BeadcauseTray.swift) told you when a worker finished or
   delivered, started another attempt or looked stuck, and when a pull request hit
   trouble, merged or went live. It cannot any more, on macOS 27 at least: the icon is
   built on the Mac and ad-hoc signed, and macOS refuses notification permission to such
   an app before it ever asks — "Notifications are not allowed for this application",
   so Beadcause never even appears in System Settings to be turned on. Self-signing it
   and launching it from ~/Applications were both refused the same way. What it fell
   back to, osascript's `display notification`, is credited to Script Editor, so a click
   opened Script Editor.

   The web app, installed from Chrome, *is* allowed to notify — it is Chrome posting —
   and a click on one of its notifications lands in beadcause. So the notes are posted
   from here, and the icon no longer posts any of its own.

   **The same diff as the icon's `changes(from:to:)`, ported.** Two pictures of
   `/api/work` + `/api/queues`, twenty seconds apart (the icon's own cadence, which this
   replaces — so the daemon is asked nothing it was not already asked). The first
   picture after a start is a baseline, never a burst of everything already running; a
   failed read keeps the last picture and notifies nothing.

   **One window posts, however many are open.** Every beadcause tab and window runs this
   file, and five of them diffing the same daemon would post every note five times. A
   Web Lock elects one: the rest queue on it, and the next takes over the moment the
   holder closes. The `tag` on each note is the second guard — the same note posted twice
   replaces itself rather than stacking.

   Opt-in, per browser, from Settings ▸ Notifications: Chrome only asks for permission in
   answer to a click, and a phone has its own channels through the Android app.
*/
(() => {
  "use strict";

  const KEY = "beadcause.desknotify";
  const LOCK = "beadcause-desknotify";
  const EVERY_MS = 20000;
  /** lib/queues.js MERGE_STAGES that need a person, or at least a look. */
  const TROUBLE = new Set(["conflicts", "issues", "held"]);
  /** The icon's `Stuck`: idle this long, or running this long, is worth a look. */
  const IDLE_AFTER_MS = 10 * 60 * 1000;
  const LONG_AFTER_MS = 45 * 60 * 1000;

  const ms = (s) => {
    const t = Date.parse(s || "");
    return Number.isFinite(t) ? t : null;
  };
  const ago = (t, now) => {
    const m = Math.max(0, Math.round((now - t) / 60000));
    return m < 60
      ? `${m}m`
      : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
  };

  /** Why a running worker is worth a look, or null — the icon's `HudWorker.concern`. */
  function concern(w, now) {
    if (w.ended) return null;
    if (w.attempt >= 2) return `attempt ${w.attempt}`;
    const quiet = w.statusAt ?? w.at;
    if (w.status === "idle" && quiet != null && now - quiet >= IDLE_AFTER_MS)
      return `idle ${ago(quiet, now)}`;
    if (w.at != null && now - w.at >= LONG_AFTER_MS)
      return `running ${ago(w.at, now)}`;
    return null;
  }

  /**
   * The part of the icon's `Activity.parse` the diff reads. Pure. `null` for a read that
   * failed — the caller keeps its last picture.
   */
  function parse(work, queues) {
    if (!work || !Array.isArray(work.workspaces)) return null;
    const statusAt = new Map();
    for (const row of work.workspaces) {
      for (const s of row.sessions || [])
        if (Number.isInteger(s.pid)) statusAt.set(s.pid, ms(s.at));
    }
    const workers = [];
    for (const adv of work.advocates || []) {
      const ws = adv.workspace || "?";
      for (const w of adv.workers || []) {
        const pid = Number.isInteger(w.pid) ? w.pid : null;
        workers.push({
          workspace: ws,
          bead: w.id || "?",
          title: w.title || "",
          attempt: Number.isInteger(w.attempt) ? w.attempt : 1,
          ended: Boolean(w.ended),
          status: w.sessionStatus || null,
          at: ms(w.at),
          statusAt: pid != null ? (statusAt.get(pid) ?? null) : null,
          pid,
        });
      }
    }
    const merge = [];
    const releases = new Map();
    for (const repo of queues?.repos || []) {
      for (const kind of ["merge", "release"]) {
        for (const q of repo[kind] || []) {
          const row = {
            workspace: q.workspace || repo.workspace || "?",
            number: Number.isInteger(q.number) ? q.number : null,
            title: q.title || "",
            stage: q.stageLabel || q.stage || "",
            stageId: q.stage || "",
            url: q.url || "",
            bead: q.bead || null,
          };
          row.key = `${row.workspace}#${row.number ?? row.bead ?? row.title}`;
          if (kind === "merge") merge.push(row);
          else releases.set(row.key, row);
        }
      }
    }
    return { workers, merge, releases };
  }

  const beadPath = (ws, id) => `/#${encodeURIComponent(`${ws}/${id}`)}`;

  /**
   * What moved between two pictures, as notes `{ title, body, path | url }`. Pure, and
   * the icon's `changes(from:to:)` line for line: nothing when either side is missing.
   */
  function changes(old, cur, now = Date.now()) {
    if (!old || !cur) return [];
    const out = [];
    const running = new Map(
      cur.workers
        .filter((w) => !w.ended)
        .map((w) => [`${w.workspace}/${w.bead}`, w]),
    );
    for (const w of old.workers) {
      if (w.ended) continue;
      const n = running.get(`${w.workspace}/${w.bead}`);
      if (n) {
        if (n.attempt > w.attempt) {
          out.push({
            title: `Retrying ${w.bead} — attempt ${n.attempt}`,
            body: w.title,
            path: beadPath(w.workspace, w.bead),
          });
        } else {
          const c = concern(n, now);
          if (c && !concern(w, now) && n.attempt < 2) {
            out.push({
              title: `${w.bead} may be stuck — ${c}`,
              body: w.title,
              path:
                n.pid != null
                  ? `/session?pid=${n.pid}`
                  : beadPath(w.workspace, w.bead),
            });
          }
        }
        continue;
      }
      const q = cur.merge.find((m) => m.bead === w.bead);
      if (q) {
        out.push({
          title: `Delivered ${w.bead}${q.number != null ? ` — #${q.number}` : ""}`,
          body: `${w.title}\nIn the merge queue: ${q.stage}`,
          url: q.url,
        });
      } else {
        out.push({
          title: `Worker finished ${w.bead}`,
          body: `${w.title} (${w.workspace})`,
          path: beadPath(w.workspace, w.bead),
        });
      }
    }
    const curMerge = new Map(cur.merge.map((m) => [m.key, m]));
    for (const q of old.merge) {
      const label = q.number != null ? `#${q.number}` : q.bead || "";
      const n = curMerge.get(q.key);
      if (n) {
        if (n.stageId !== q.stageId && TROUBLE.has(n.stageId)) {
          out.push({
            title: `${label} needs a look — ${n.stage}`,
            body: `${n.title} (${n.workspace})`,
            url: n.url,
          });
        }
      } else if (cur.releases.has(q.key)) {
        out.push({
          title: `Merged ${label}`,
          body: `${q.title} (${q.workspace})`,
          url: q.url,
        });
      }
    }
    for (const [key, r] of cur.releases) {
      const was = old.releases.get(key);
      if (r.stageId === "live" && was && was.stageId !== "live") {
        out.push({
          title: `Live: ${r.number != null ? `#${r.number}` : ""} ${r.workspace}`,
          body: r.title,
          url: r.url,
        });
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ the browser */

  const storage = {
    get: () => {
      try {
        return localStorage.getItem(KEY) === "on";
      } catch {
        return false;
      }
    },
    set: (on) => {
      try {
        localStorage.setItem(KEY, on ? "on" : "off");
      } catch {
        /* a private window: on for this page only */
      }
    },
  };

  /** Not in the Android app (it has its own channels), and not where there is no API. */
  const supported = () =>
    typeof window.Notification === "function" &&
    typeof window.BeadcauseNative === "undefined";
  const permission = () =>
    supported() ? Notification.permission : "unsupported";
  const enabled = () =>
    supported() && storage.get() && Notification.permission === "granted";

  const token = () => {
    try {
      return localStorage.getItem("beadcause.token") || "";
    } catch {
      return "";
    }
  };

  async function read(path) {
    try {
      const res = await fetch(path, {
        headers: { "x-beadcause-token": token() },
        cache: "no-store",
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  function post(note) {
    try {
      const n = new Notification(note.title, {
        body: note.body || "",
        tag: `beadcause:${note.title}`,
        icon: "/icon-180.png",
      });
      n.onclick = (e) => {
        e.preventDefault();
        n.close();
        if (note.url) {
          window.open(note.url, "_blank", "noopener");
          return;
        }
        window.focus();
        if (note.path) {
          const target = new URL(note.path, location.origin);
          if (
            target.pathname === location.pathname &&
            target.search === location.search
          )
            location.hash = target.hash;
          else location.href = target.href;
        }
      };
    } catch {
      /* a notification that cannot be shown is a missed buzz, never a broken page */
    }
  }

  let stop = null; // resolves the lock holder's promise, releasing the lock
  let running = false;

  /**
   * Hold the lock and diff until turned off. A window without Web Locks runs it anyway:
   * a duplicate note is better than none, and the tag folds most of them together.
   */
  function start() {
    if (running || !enabled()) return;
    running = true;
    const loop = async () => {
      let last = null;
      let release;
      const done = new Promise((r) => (release = r));
      stop = release;
      const tick = async () => {
        if (!enabled()) return release();
        const [work, queues] = await Promise.all([
          read("/api/work"),
          read("/api/queues"),
        ]);
        const pic = parse(work, queues);
        if (pic) {
          for (const note of changes(last, pic)) post(note);
          last = pic;
        }
        timer = setTimeout(tick, EVERY_MS);
      };
      let timer = null;
      tick();
      await done;
      clearTimeout(timer);
    };
    const run = navigator.locks?.request
      ? navigator.locks.request(LOCK, loop)
      : loop();
    Promise.resolve(run)
      .catch(() => {})
      .finally(() => {
        running = false;
        stop = null;
      });
  }

  /**
   * Turn it on (asking Chrome, which needs this to be inside a click) or off. Resolves
   * the state it ended in: 'on', 'off', 'denied' or 'unsupported'.
   */
  async function toggle() {
    if (!supported()) return "unsupported";
    if (storage.get() && Notification.permission === "granted") {
      storage.set(false);
      stop?.();
      return "off";
    }
    const p =
      Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
    if (p !== "granted") return "denied";
    storage.set(true);
    start();
    return "on";
  }

  /** The words Settings shows beside the row. */
  function describe() {
    const p = permission();
    if (p === "unsupported")
      return "Not in this app — the Android app has its own channels";
    if (p === "denied")
      return "Blocked by the browser — allow notifications for this site in its settings";
    if (storage.get() && p === "granted")
      return "On — workers finishing or stuck, deliveries, merges, releases. Tap to turn off";
    return "Off — tap to be told when workers finish and pull requests merge";
  }

  window.beadcause = window.beadcause || {};
  window.beadcause.desknotify = {
    toggle,
    describe,
    enabled,
    supported,
    parse,
    changes,
    concern,
  };
  // Another window turning it on or off: follow it.
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    if (enabled()) start();
    else stop?.();
  });
  start();
})();
