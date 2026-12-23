#!/usr/bin/env node
/**
 * Desktop notifications from the web app (bc-s8o5m).
 *
 *     node test/desknotify.mjs
 *
 * macOS 27 will not let the ad-hoc signed menu bar icon notify, and its osascript
 * fallback was credited to Script Editor — a click opened Script Editor. The web app
 * posts the icon's notes instead. What is worth holding:
 *
 * 1. **The diff is the icon's.** Same notes for the same two pictures — finished,
 *    delivered, retrying, stuck, needs a look, merged, live — and nothing for the
 *    first picture or a failed read.
 * 2. **One window posts.** Every open window runs the file; a Web Lock elects one.
 * 3. **Off until asked**, and asked only from a click: Chrome refuses a permission
 *    prompt that is not answering one.
 * 4. **The icon no longer reaches for osascript.**
 *
 * The behavioural half runs the real public/desknotify.js in a vm.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
/** deepEqual across the vm boundary: arrays made inside it carry the vm's prototypes. */
const eq = (a, b, msg) =>
  assert.deepEqual(JSON.parse(JSON.stringify(a)), b, msg);

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran++;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(
      `  FAIL ${name}\n       ${err.message.split("\n").join("\n       ")}`,
    );
  }
}

/** Load the real file into a fake window. */
function load({
  permission = "granted",
  stored = null,
  locks = true,
  native = false,
} = {}) {
  const store = new Map(stored ? [["beadcause.desknotify", stored]] : []);
  store.set("beadcause.token", "tok");
  const posted = [];
  const fetched = [];
  const lockCalls = [];
  const timers = [];
  class Notification {
    static permission = permission;
    static async requestPermission() {
      Notification.asked = (Notification.asked || 0) + 1;
      Notification.permission = "granted";
      return "granted";
    }
    constructor(title, opts) {
      this.title = title;
      this.opts = opts;
      posted.push(this);
    }
    close() {}
  }
  const win = {
    Notification,
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
    },
    navigator: locks
      ? { locks: { request: (name, fn) => (lockCalls.push(name), fn()) } }
      : {},
    location: {
      origin: "http://h",
      pathname: "/",
      search: "",
      hash: "",
      href: "http://h/",
    },
    addEventListener() {},
    focus() {},
    open() {},
    fetch: async (p, init) => {
      fetched.push({ p, token: init?.headers?.["x-beadcause-token"] });
      return { ok: true, json: async () => win.payload[p] };
    },
    setTimeout: (fn) => (timers.push(fn), timers.length),
    clearTimeout() {},
    payload: {},
  };
  if (native) win.BeadcauseNative = {};
  win.window = win;
  vm.createContext(win);
  vm.runInContext(read("public/desknotify.js"), win);
  return {
    win,
    api: win.beadcause.desknotify,
    posted,
    fetched,
    lockCalls,
    timers,
    store,
  };
}

const now = Date.parse("2026-12-17T12:00:00Z");
const iso = (minsAgo) => new Date(now - minsAgo * 60000).toISOString();
const work = (workers, sessions = []) => ({
  workspaces: [{ name: "bc", sessions }],
  advocates: [{ workspace: "bc", workers }],
});
const queues = (merge = [], release = []) => ({
  repos: [{ workspace: "bc", merge, release }],
});

await check("the first picture and a failed read notify nothing", () => {
  const { api } = load({ stored: "off" });
  const pic = api.parse(
    work([{ id: "bc-1", title: "One", at: iso(5) }]),
    queues(),
  );
  assert.equal(api.changes(null, pic, now).length, 0);
  assert.equal(
    api.parse(null, null),
    null,
    "a failed read is null, and the caller keeps its last picture",
  );
  assert.equal(api.changes(pic, null, now).length, 0);
});

await check(
  "a worker that ends is finished, or delivered when its bead is in the merge queue",
  () => {
    const { api } = load({ stored: "off" });
    const before = api.parse(
      work([
        { id: "bc-1", title: "One", at: iso(5) },
        { id: "bc-2", title: "Two", at: iso(5) },
      ]),
      queues(),
    );
    const after = api.parse(
      work([]),
      queues([
        {
          bead: "bc-2",
          number: 9,
          title: "Two",
          stage: "checks",
          stageLabel: "Checks running",
          url: "https://gh/9",
        },
      ]),
    );
    const notes = api.changes(before, after, now);
    eq(
      notes.map((n) => n.title),
      ["Worker finished bc-1", "Delivered bc-2 — #9"],
    );
    assert.equal(notes[0].path, "/#bc%2Fbc-1", "a click opens the bead");
    assert.equal(
      notes[1].url,
      "https://gh/9",
      "and a delivery opens its pull request",
    );
  },
);

await check("a retry, and a worker newly stuck, are each said once", () => {
  const { api } = load({ stored: "off" });
  const a = api.parse(
    work([{ id: "bc-1", title: "One", at: iso(5), attempt: 1 }]),
    queues(),
  );
  const b = api.parse(
    work([{ id: "bc-1", title: "One", at: iso(5), attempt: 2 }]),
    queues(),
  );
  eq(
    api.changes(a, b, now).map((n) => n.title),
    ["Retrying bc-1 — attempt 2"],
  );
  const fresh = api.parse(
    work([{ id: "bc-1", title: "One", at: iso(40), pid: 7 }]),
    queues(),
  );
  const long = api.parse(
    work([{ id: "bc-1", title: "One", at: iso(50), pid: 7 }]),
    queues(),
  );
  const stuck = api.changes(fresh, long, now);
  assert.equal(stuck.length, 1);
  assert.match(stuck[0].title, /^bc-1 may be stuck — running/);
  assert.equal(stuck[0].path, "/session?pid=7");
  assert.equal(
    api.changes(long, long, now).length,
    0,
    "still stuck is not news",
  );
});

await check("a pull request in trouble, merged, and live", () => {
  const { api } = load({ stored: "off" });
  const row = (stage) => ({
    number: 4,
    title: "PR",
    stage,
    stageLabel: stage,
    url: "https://gh/4",
  });
  const queued = api.parse(work([]), queues([row("checks")]));
  const conflicted = api.parse(work([]), queues([row("conflicts")]));
  eq(
    api.changes(queued, conflicted, now).map((n) => n.title),
    ["#4 needs a look — conflicts"],
  );
  const merged = api.parse(work([]), queues([], [row("merged")]));
  eq(
    api.changes(queued, merged, now).map((n) => n.title),
    ["Merged #4"],
  );
  const live = api.parse(work([]), queues([], [row("live")]));
  eq(
    api.changes(merged, live, now).map((n) => n.title),
    ["Live: #4 bc"],
  );
});

await check(
  "off until turned on, and on only after Chrome said yes",
  async () => {
    const t = load({ permission: "default" });
    assert.equal(t.api.enabled(), false);
    assert.equal(t.fetched.length, 0, "nothing is polled while it is off");
    assert.match(t.api.describe(), /^Off/);
    assert.equal(await t.api.toggle(), "on");
    assert.equal(
      t.win.Notification.asked,
      1,
      "permission asked from the toggle — the click",
    );
    assert.equal(t.store.get("beadcause.desknotify"), "on");
    assert.match(t.api.describe(), /^On/);
    assert.equal(await t.api.toggle(), "off");
    assert.equal(t.store.get("beadcause.desknotify"), "off");
  },
);

await check(
  "a turned-on window takes the lock, polls with the token, and posts what moved",
  async () => {
    const t = load({ stored: "on" });
    t.win.payload = {
      "/api/work": work([{ id: "bc-1", title: "One", at: iso(1) }]),
      "/api/queues": queues(),
    };
    await new Promise((r) => setImmediate(r));
    eq(
      t.lockCalls,
      ["beadcause-desknotify"],
      "one Web Lock elects the window that posts",
    );
    eq([...new Set(t.fetched.map((f) => f.p))].sort(), [
      "/api/queues",
      "/api/work",
    ]);
    assert.ok(t.fetched.every((f) => f.token === "tok"));
    assert.equal(t.posted.length, 0, "the first picture is a baseline");
    t.win.payload = { "/api/work": work([]), "/api/queues": queues() };
    await t.timers.at(-1)();
    eq(
      t.posted.map((n) => n.title),
      ["Worker finished bc-1"],
    );
    assert.equal(
      t.posted[0].opts.tag,
      "beadcause:Worker finished bc-1",
      "a tag, so a duplicate replaces itself",
    );
  },
);

await check("the Android app is left to its own channels", () => {
  const t = load({ stored: "on", native: true });
  assert.equal(t.api.supported(), false);
  assert.equal(t.fetched.length, 0);
});

await check(
  "wired: the shell loads it, the cache holds it, Settings turns it on",
  () => {
    assert.match(
      read("public/index.html"),
      /<script src="\/desknotify\.js"><\/script>/,
    );
    assert.match(read("public/sw.js"), /'\/desknotify\.js',/);
    const cfg = read("public/config.js");
    assert.match(cfg, /data-desk-notify/);
    assert.match(
      cfg,
      /desknotify\?\.toggle\?\.\(\)/,
      "the toggle is called from the click handler",
    );
  },
);

await check("the menu bar icon no longer falls back to osascript", () => {
  const src = read("macos/BeadcauseTray.swift");
  const notifier = src.slice(
    src.indexOf("final class Notifier"),
    src.indexOf("/// What the HUD view watches"),
  );
  assert.ok(notifier.length > 0);
  assert.doesNotMatch(notifier, /osascript|display notification/);
});

console.log(
  failures
    ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m`
    : `\n\x1b[32m${ran} passed\x1b[0m`,
);
process.exit(failures ? 1 : 0);
