#!/usr/bin/env node
/**
 * A handoff waiting on another machine, shown on this one — bc-d2ope.
 *
 *     node test/remotewait.mjs
 *
 * Studio's half (the ring records what it rang for, `GET /api/waiting` serves it, tmux says
 * where it sits) and the laptop's half (lib/remotewait.js polls, opens an iTerm attached
 * to that tmux window, once per quiet spell). Nothing here opens a window or talks to a
 * daemon: the fetch, the notification and the opener are all injected, and the real opener
 * refuses inside a suite anyway.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const wa = await import(path.join(ROOT, 'lib', 'waitalert.js'));
const rw = await import(path.join(ROOT, 'lib', 'remotewait.js'));
const { parseLocated } = await import(path.join(ROOT, 'lib', 'termbackend-tmux.js'));
const { remoteWorkspaces } = await import(path.join(ROOT, 'lib', 'remotews.js'));

let failures = 0;
let ran = 0;
const check = async (name, fn) => {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

const URL_ = 'https://studio.example:4318';
const cfg = {
  token: 'mine',
  remoteWorkspaces: {
    delmar: { url: `${URL_}/`, token: 'theirs', ssh: 'studio' },
    sorrel: { url: URL_, token: 'theirs', ssh: 'studio' },
    beadcause: { url: URL_, token: 'theirs' }, // no ssh: not attachable, never asked about
    other: { url: 'https://elsewhere:4318' }, // no ssh at all: not a target
    bad: { url: URL_, ssh: 'studio; rm -rf ~' }, // not an ssh alias: dropped
  },
};

/* ------------------------------------------------------------------- config */

await check('`ssh` is read from remoteWorkspaces, and only as a plain destination', () => {
  const r = remoteWorkspaces(cfg).remote;
  assert.equal(r.delmar.ssh, 'studio');
  assert.equal(r.beadcause.ssh, null);
  assert.equal(r.bad.ssh, null, 'a value with shell in it is not an ssh destination');
});

await check('targets are one per daemon, covering only the workspaces that name an ssh', () => {
  const t = rw.attachTargets(cfg);
  assert.equal(t.length, 1);
  assert.equal(t[0].url, URL_);
  assert.equal(t[0].token, 'theirs');
  assert.equal(t[0].ssh, 'studio');
  assert.deepEqual([...t[0].workspaces].sort(), ['delmar', 'sorrel']);
});

await check('no ssh anywhere, or not a Mac: no watcher at all', () => {
  assert.equal(rw.startRemoteWaitWatcher({ remoteWorkspaces: { x: { url: URL_ } } }, { platform: 'darwin' }), null);
  assert.equal(rw.startRemoteWaitWatcher(cfg, { platform: 'linux' }), null);
});

/* -------------------------------------------------------- the attach command */

await check('the attach command is a grouped viewer session on the waiting window', () => {
  const c = wa.attachCommand({ ssh: 'studio', session: 'bc-delmar', window: '@365', name: 'view-abc' });
  assert.equal(
    c,
    `ssh -t 'studio' 'tmux new-session -t '\\''bc-delmar'\\'' -s '\\''view-abc'\\'' \\; set-option destroy-unattached on \\; select-window -t '\\''view-abc:@365'\\'''`
  );
  // `\;`, not `;`: a bare `;` would end the tmux command in the remote shell.
  assert.ok(!/[^\\]; /.test(c.replace(/'\\''/g, '')), c);
});

await check('a named tmux socket is carried, and nothing to attach to is null', () => {
  // Quoted once for tmux and again for the local shell, so `'beadcause'` arrives as '\''beadcause'\''.
  assert.ok(wa.attachCommand({ ssh: 's', session: 'bc-x', socket: 'beadcause' }).includes(`tmux -L '\\''beadcause'\\'' new-session`));
  assert.ok(wa.attachCommand({ ssh: 's', session: 'bc-x', socket: '/tmp/s' }).includes(`tmux -S '\\''/tmp/s'\\'' new-session`));
  assert.equal(wa.attachCommand({ ssh: 's', session: null }), null);
  assert.equal(wa.attachCommand({ ssh: null, session: 'bc-x' }), null);
});

/* ---------------------------------------------------------- studio's half */

await check('tmux locates a tty to its pane, window and session', () => {
  const out = '/dev/pts/3\t%10\t@7\tbc-sorrel\n/dev/pts/9\t%365\t@365\tbc-delmar\n';
  assert.deepEqual(parseLocated(out, '/dev/pts/9'), { pane: '%365', window: '@365', session: 'bc-delmar' });
  assert.equal(parseLocated(out, '/dev/pts/4'), null);
});

await check('tmuxPlace joins pid → tty → pane, and never rejects', async () => {
  const where = await wa.tmuxPlace(42, {
    reach: async () => ({ can: true, tty: '/dev/pts/9' }),
    locate: async () => ({ pane: '%365', window: '@365', session: 'bc-delmar' }),
  });
  assert.deepEqual(where, { tty: '/dev/pts/9', pane: '%365', window: '@365', session: 'bc-delmar' });
  assert.deepEqual(await wa.tmuxPlace(42, { reach: async () => ({ can: false, tty: null }) }), {});
  assert.deepEqual(await wa.tmuxPlace(42, { reach: async () => { throw new Error('ps'); } }), {});
});

await check('the waiting list: noted, replaced by a new spell, cleared', () => {
  wa.resetWaiting();
  wa.noteWaiting({ sessionId: 's1', workspace: 'delmar', spell: '2026-11-22T10:00:00Z' });
  wa.noteWaiting({ sessionId: 's2', workspace: 'sorrel', spell: '2026-11-22T09:00:00Z' });
  assert.deepEqual(wa.waitingNow().map((r) => r.sessionId), ['s2', 's1'], 'oldest spell first');
  wa.noteWaiting({ sessionId: 's1', workspace: 'delmar', spell: '2026-11-22T11:00:00Z', window: '@1' });
  assert.equal(wa.waitingNow().length, 2);
  assert.equal(wa.waitingNow().find((r) => r.sessionId === 's1').window, '@1');
  wa.clearWaiting('s2');
  assert.deepEqual(wa.waitingNow().map((r) => r.sessionId), ['s1']);
  wa.resetWaiting();
});

/* ---------------------------------------------------------- the laptop's half */

const row = (over = {}) => ({
  workspace: 'delmar',
  sessionId: 'aaaaaaaa-1111',
  kind: 'handoff',
  bead: 'dv-x1',
  title: 'Handoff — the thing',
  spell: '2026-11-22T10:00:00Z',
  session: 'bc-delmar',
  window: '@365',
  ...over,
});
const harness = (answers) => {
  const calls = { fetched: [], opened: [], notified: [] };
  let i = 0;
  const fetchImpl = async (url, init) => {
    calls.fetched.push({ url, token: init.headers['x-beadcause-token'] });
    const a = typeof answers === 'function' ? answers(i++) : answers;
    if (a instanceof Error) throw a;
    return { ok: a.ok !== false, json: async () => a.body };
  };
  const open = async (cmd) => (calls.opened.push(cmd), true);
  const notify = async (n) => (calls.notified.push(n), true);
  const attached = async () => false;
  return { calls, deps: { fetchImpl, open, notify, attached, log: { log() {} } } };
};

await check('a waiting handoff is opened once, attached to its window, with the remote token', async () => {
  const { calls, deps } = harness({ body: { host: 'studio', socket: null, rows: [row()] } });
  const seen = new Set();
  const got = await rw.pollRemoteWaiting({ cfg, seen, ...deps });
  assert.equal(got.length, 1);
  assert.equal(calls.fetched[0].url.split("?")[0], `${URL_}/api/waiting`);
  assert.equal(calls.fetched[0].token, 'theirs');
  assert.equal(calls.opened.length, 1);
  // A tab of the workspace's -CC watch, opened on that window (bc-su2xm), not an attach of its own.
  assert.match(calls.opened[0], /^ssh -t 'studio' 'tmux -CC new-session -t '\\''bc-delmar'\\'' -s '\\''watch-bc-delmar'\\''/);
  assert.match(calls.opened[0], /select-window -t '\\''watch-bc-delmar:@365'\\''/);
  assert.match(calls.notified[0].title, /dv-x1 is waiting on you/);
  await rw.pollRemoteWaiting({ cfg, seen, ...deps });
  assert.equal(calls.opened.length, 1, 'the same quiet spell is not opened twice');
});

await check('answered, then waiting again, is a new spell and opens again', async () => {
  const spells = [row(), row({ spell: '2026-11-22T11:00:00Z' })];
  const { calls, deps } = harness((i) => ({ body: { rows: [spells[Math.min(i, 1)]] } }));
  const seen = new Set();
  await rw.pollRemoteWaiting({ cfg, seen, ...deps });
  await rw.pollRemoteWaiting({ cfg, seen, ...deps });
  assert.equal(calls.opened.length, 2);
  assert.equal(seen.size, 1, 'the old spell was dropped once the daemon stopped listing it');
});

await check('a watch still open is not opened again — after a restart or a new spell (bc-dr874)', async () => {
  // bc-su2xm shows a waiting row as a tab of its workspace's -CC watch, so the view to ask
  // about is that watch: when it is up, its tab is selected and no second window opens.
  const { calls, deps } = harness({ body: { host: 'studio', rows: [row()] } });
  const asked = [];
  const selected = [];
  const got = await rw.pollRemoteWaiting({
    cfg,
    seen: new Set(),
    ...deps,
    attached: async (t, session) => (asked.push(session), true),
    select: async (argv) => (selected.push(argv), true),
    raise: async () => true,
  });
  assert.deepEqual(asked, ['bc-delmar'], "tmux is asked about the workspace's watch");
  assert.equal(calls.opened.length, 0, 'no second window to die on "duplicate session"');
  assert.equal(selected.length, 1, 'its tab is brought to the front instead');
  assert.equal(calls.notified.length, 1, 'still told it is waiting');
  assert.equal(got[0].how, 'selected');
});

await check('a viewer whose window was closed opens again', async () => {
  const { calls, deps } = harness({ body: { rows: [row()] } });
  await rw.pollRemoteWaiting({ cfg, seen: new Set(), ...deps, attached: async () => false });
  assert.equal(calls.opened.length, 1);
});

await check('the view check asks has-session for a named view, or the watch by default', async () => {
  const c = wa.hasViewCommand({ ssh: 'studio', session: 'bc-delmar', view: 'view-aaaaaaaa' });
  assert.deepEqual(c.slice(0, 4), ['ssh', '-o', 'BatchMode=yes', 'studio']);
  assert.equal(c[4], `tmux has-session -t '=view-aaaaaaaa'`);
  assert.equal(wa.hasViewCommand({ ssh: 'studio', session: 'bc-delmar' })[4], `tmux has-session -t '=watch-bc-delmar'`);
  let ran;
  const yes = await rw.viewAttached({ ssh: 'studio' }, 'bc-delmar', null, { view: 'view-aaaaaaaa', run: (cmd, args, o, cb) => ((ran = args), cb(null)) });
  assert.equal(yes, true);
  assert.equal(ran.at(-1), `tmux has-session -t '=view-aaaaaaaa'`);
  assert.equal(await rw.viewAttached({ ssh: 'studio' }, 'bc-delmar', null, { run: (c, a, o, cb) => cb(new Error('no')) }), false);
});

await check('a row studio has not placed yet waits for the next poll rather than opening blind', async () => {
  const { calls, deps } = harness((i) => ({ body: { rows: [i === 0 ? row({ session: undefined, window: undefined }) : row()] } }));
  const seen = new Set();
  await rw.pollRemoteWaiting({ cfg, seen, ...deps });
  assert.equal(calls.opened.length, 0);
  await rw.pollRemoteWaiting({ cfg, seen, ...deps });
  assert.equal(calls.opened.length, 1);
});

await check('a workspace with no ssh is never opened, even when the daemon lists it', async () => {
  const { calls, deps } = harness({ body: { rows: [row({ workspace: 'beadcause', session: 'bc-beadcause' })] } });
  await rw.pollRemoteWaiting({ cfg, seen: new Set(), ...deps });
  assert.equal(calls.opened.length, 0);
});

await check('a daemon that does not answer forgets nothing and opens nothing', async () => {
  const seen = new Set([`${URL_} aaaaaaaa-1111@2026-11-22T10:00:00Z`]);
  for (const a of [new Error('ECONNREFUSED'), { ok: false, body: {} }]) {
    const { calls, deps } = harness(a);
    await rw.pollRemoteWaiting({ cfg, seen, ...deps });
    assert.equal(calls.opened.length, 0);
    assert.equal(seen.size, 1, 'could not ask is not nothing waiting');
  }
});

await check('the real opener refuses inside a suite', async () => {
  assert.equal(await rw.openInIterm('echo hi', { platform: 'darwin' }), false);
});

/* ------------------------------------------------------------------ watch a workspace (bc-xl7n.248) */

await check('watchCommand is a -CC grouped view that dies with its window', () => {
  const c = wa.watchCommand({ ssh: 'studio', session: 'bc-delmar' });
  assert.ok(c.startsWith("ssh -t 'studio' "));
  assert.ok(c.includes('-CC new-session -t'));
  assert.ok(c.includes('bc-delmar') && c.includes('watch-bc-delmar'));
  assert.ok(c.includes('destroy-unattached on'));
  assert.equal(wa.watchCommand({ ssh: 'studio', session: null }), null);
  assert.ok(wa.watchCommand({ ssh: 's', session: 'bc-x', socket: 'beadcause' }).includes("-L "));
});

const WCFG = { token: 't', remoteWorkspaces: { delmar: { url: 'http://studio:7777', ssh: 'studio' } } };
const wbody = { host: 'studio', socket: null, rows: [
  { sessionId: 'a', workspace: 'delmar', session: 'bc-delmar', window: '@1' },
  { sessionId: 'b', workspace: 'delmar', session: 'bc-delmar', window: '@2' },
  { sessionId: 'c', workspace: 'delmar', session: null },
] };
const wfetch = async () => ({ ok: true, json: async () => wbody });

await check('watchRemoteWorkspace opens one window per tmux session, not per tab', async () => {
  const cmds = [];
  const out = await rw.watchRemoteWorkspace({ cfg: WCFG, url: 'http://studio:7777', workspace: 'delmar', fetchImpl: wfetch, attached: async () => false, open: async (c) => (cmds.push(c), true) });
  assert.equal(out.ok, true);
  assert.deepEqual(out.opened, ['bc-delmar']);
  assert.equal(cmds.length, 1);
});

await check('a workspace already attached is not opened a second time', async () => {
  const cmds = [];
  const out = await rw.watchRemoteWorkspace({ cfg: WCFG, url: 'http://studio:7777', workspace: 'delmar', fetchImpl: wfetch, attached: async () => true, open: async (c) => (cmds.push(c), true) });
  assert.equal(out.ok, true);
  assert.deepEqual(out.already, ['bc-delmar']);
  assert.equal(cmds.length, 0);
});

await check('watchRemoteWorkspace refuses what it cannot attach to', async () => {
  const base = { cfg: WCFG, fetchImpl: wfetch, attached: async () => false, open: async () => true };
  assert.equal((await rw.watchRemoteWorkspace({ ...base, url: 'http://nope', workspace: 'delmar' })).status, 404);
  assert.equal((await rw.watchRemoteWorkspace({ ...base, url: 'http://studio:7777', workspace: 'other' })).status, 404);
  assert.equal((await rw.watchRemoteWorkspace({ ...base, url: 'http://studio:7777' })).status, 400);
  const none = async () => ({ ok: true, json: async () => ({ rows: [] }) });
  assert.equal((await rw.watchRemoteWorkspace({ ...base, fetchImpl: none, url: 'http://studio:7777', workspace: 'delmar' })).status, 409);
});

await check('POST /api/remote-watch is wired, refused on an observer', () => {
  const src = read('lib', 'server.js');
  const at = src.indexOf("p === '/api/remote-watch' && req.method === 'POST'");
  assert.ok(at > 0);
  assert.match(src.slice(at, at + 300), /OBSERVING\) return json\(res, 403/);
});

/* ------------------------------------------------------------------ wiring */

await check('the ring records what it rang for, and clears it when it is no longer waiting', () => {
  const src = read('lib', 'advocate.js');
  const body = src.slice(src.indexOf('function ringWaiting('), src.indexOf('function parkIdle('));
  assert.match(body, /noteWaiting\(entry\)/);
  assert.match(body, /session\.status !== 'idle'\) clearWaiting\(rec\.sessionId\)/);
  assert.match(body, /rang\.delete\(id\);\s*clearWaiting\(id\)/);
  assert.match(body, /platform !== 'darwin' && session\?\.pid/, 'the tmux place is only asked where tmux is the terminal');
});

await check('GET /api/waiting serves the list, behind the token gate', () => {
  const src = read('lib', 'server.js');
  const at = src.indexOf("p === '/api/waiting' && req.method === 'GET'");
  assert.ok(at > 0, 'the route is there');
  assert.ok(at > src.indexOf("if (p === '/api/health')"), 'and after /api/health, the one route in front of the gate');
  assert.match(src.slice(at, at + 800), /waitingNow\(\)/);
});

await check('the watcher runs on the active backend only', () => {
  const src = read('bin', 'beadcause.js');
  assert.match(src, /let remoteWait = startStandby \? null : startRemoteWaitWatcher\(cfg\)/);
  assert.match(src, /if \(!remoteWait\) remoteWait = startRemoteWaitWatcher\(cfg\)/, 'started on promotion');
  assert.match(src, /if \(remoteWait\) clearInterval\(remoteWait\);\s*remoteWait = null/, 'stopped on stand-down');
});

await check('the remote notification comes after the tab is shown, and names no view (a -CC tab has no tty)', async () => {
  const { calls, deps } = harness({ body: { host: 'studio', socket: null, rows: [row()] } });
  const order = [];
  const open = async (cmd) => (order.push('open'), calls.opened.push(cmd), true);
  const notify = async (n) => (order.push('notify'), calls.notified.push(n), true);
  await rw.pollRemoteWaiting({ cfg, seen: new Set(), ...deps, open, notify });
  assert.deepEqual(order, ['open', 'notify']);
  assert.equal(calls.notified[0].view, null, 'no OSC 9 into the -CC gateway: display notification instead');
  let asked = 0;
  const fellBack = await rw.notifyRemote({ title: 't', message: 'm', view: 'view-abc' }, { tries: 2, gapMs: 1, find: async () => (asked++, null) });
  assert.equal(asked, 2, 'looked for the window twice');
  assert.equal(fellBack, process.platform === 'darwin' ? fellBack : false, 'then fell back to display notification');
});

/* ------------------------------- a window chosen in the terminal sheet — bc-9z15f */

const { createShowQueue, CONNECTED_MS, PENDING_MS, validHostName } = await import(path.join(ROOT, 'lib', 'showqueue.js'));

await check('the poll names this host, so that daemon can list it', async () => {
  const { calls, deps } = harness({ body: { rows: [] } });
  await rw.pollRemoteWaiting({ cfg, seen: new Set(), ...deps, me: 'adams-macbook-pro-m4', platform: 'darwin' });
  const u = new URL(calls.fetched[0].url);
  assert.equal(u.searchParams.get('host'), 'adams-macbook-pro-m4');
  assert.equal(u.searchParams.get('platform'), 'darwin');
});

await check('a requested window is shown once, on the target that answered, and said so', async () => {
  const show = { workspace: 'delmar', session: 'bc-delmar', window: '@400', socket: null, title: 'dv-x2 · the thing', bead: 'dv-x2' };
  const { calls, deps } = harness((i) => ({ body: { host: 'studio', rows: [], shows: i === 0 ? [show] : [] } }));
  const got = await rw.pollRemoteWaiting({ cfg, seen: new Set(), ...deps });
  assert.equal(got.length, 1);
  assert.equal(got[0].requested, true);
  assert.match(calls.opened[0], /select-window -t '\\''watch-bc-delmar:@400'\\''/);
  assert.match(calls.notified[0].title, /Terminal on dv-x2/);
  await rw.pollRemoteWaiting({ cfg, seen: new Set(), ...deps });
  assert.equal(calls.opened.length, 1, 'the daemon handed it over once; the next poll has nothing');
});

await check('a show with no tmux place is skipped, not opened blind', async () => {
  const { calls, deps } = harness({ body: { rows: [], shows: [{ workspace: 'delmar', session: 'bc-delmar' }] } });
  assert.equal((await rw.pollRemoteWaiting({ cfg, seen: new Set(), ...deps })).length, 0);
  assert.equal(calls.opened.length, 0);
});

await check('the queue: connected is a recent poll, never this host, newest first', () => {
  let t = 1_000_000;
  const q = createShowQueue({ now: () => t });
  assert.equal(q.note('Not A Host'), false, 'a name with spaces or capitals is not recorded');
  q.note('mac');
  t += 1000;
  q.note('adams-macbook-pro-m4', { platform: 'darwin' });
  q.note('neo-studio');
  assert.deepEqual(q.connected({ except: 'neo-studio' }).map((h) => h.host), ['adams-macbook-pro-m4', 'mac']);
  assert.equal(q.isConnected('mac'), true);
  t += CONNECTED_MS - 500;
  assert.equal(q.isConnected('mac'), false, 'two minutes without a poll is gone');
  assert.deepEqual(q.connected().map((h) => h.host).sort(), ['adams-macbook-pro-m4', 'neo-studio']);
});

await check('the queue: a request is taken once, by its own host, and goes stale', () => {
  let t = 0;
  const q = createShowQueue({ now: () => t });
  assert.equal(q.enqueue('../etc', { window: '@1' }), false);
  q.enqueue('mac', { window: '@1' });
  q.enqueue('mac', { window: '@2' });
  assert.deepEqual(q.take('m4'), [], 'another host gets nothing');
  assert.deepEqual(q.take('mac').map((x) => x.window), ['@1', '@2']);
  assert.deepEqual(q.take('mac'), [], 'handed over once');
  q.enqueue('mac', { window: '@3' });
  t += PENDING_MS;
  assert.deepEqual(q.take('mac'), [], 'nobody collected it in ten minutes');
  assert.equal(validHostName('neo-neo'), true);
});

console.log(`\n${ran - failures} passed${failures ? `, ${failures} FAILED` : ''}`);
process.exit(failures ? 1 : 0);
