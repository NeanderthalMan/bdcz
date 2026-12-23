#!/usr/bin/env node
/**
 * The menu bar icon's "Live sessions" submenu — its daemon half.
 *
 *     node test/livesessions.mjs
 *
 * `GET /api/live-sessions` (lib/remotewait.js `liveSessionRows`) and the remote click,
 * `POST /api/remote-attach` (`attachRemoteSession`), plus the source wiring in
 * lib/server.js and macos/BeadcauseTray.swift. Nothing here opens a window or talks to a
 * daemon: fetch and the opener are injected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const rw = await import(path.join(ROOT, 'lib', 'remotewait.js'));

let failures = 0;
let ran = 0;
const check = async (name, fn) => {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${err.message}`);
  }
};
const ok = (cond, msg) => {
  if (!cond) throw new Error(msg || 'expected true');
};

const ROWS = [
  { status: 'closed', pid: 11, sessionId: 'aaaa', transcriptAt: '2026-11-22T10:00:00Z' },
  { status: 'live', pid: 22, sessionId: 'old-one', name: 'older', transcriptAt: '2026-11-22T09:00:00Z', workspace: 'delmar' },
  { status: 'live', pid: 33, sessionId: 'new-one', name: 'newer', transcriptAt: '2026-11-22T11:00:00Z', transcriptAge: '1 minute ago' },
  { status: 'live', pid: null, sessionId: 'no-pid' },
];

await check('only live rows with a pid, newest transcript first', async () => {
  const rows = await rw.liveSessionRows(ROWS);
  ok(rows.map((r) => r.sessionId).join() === 'new-one,old-one', JSON.stringify(rows));
  ok(rows[0].session === null && rows[0].window === null, 'no place asked → nulls');
  ok(rows[0].transcriptAge === '1 minute ago' && rows[1].workspace === 'delmar');
});

await check('on a tmux host each row carries its tmux session and window', async () => {
  const place = async (pid) => (pid === 22 ? { tty: '/dev/pts/3', pane: '%9', window: '@40', session: 'bc-delmar' } : {});
  const rows = await rw.liveSessionRows(ROWS, { place });
  const old = rows.find((r) => r.pid === 22);
  ok(old.session === 'bc-delmar' && old.window === '@40', JSON.stringify(old));
  ok(rows.find((r) => r.pid === 33).session === null, 'a session outside tmux carries null');
});

await check('a place lookup that throws is "not in tmux", never a failed route', async () => {
  const rows = await rw.liveSessionRows(ROWS, { place: () => Promise.reject(new Error('tmux gone')) });
  ok(rows.length === 2 && rows.every((r) => r.session === null));
});

const CFG = {
  token: 'local-token',
  remoteWorkspaces: {
    delmar: { url: 'https://studio.example:4318/', token: 'remote-token', ssh: 'studio' },
    nossh: { url: 'https://other.example:4318', token: 'x' },
  },
};
const answer = (body, status = 200) => async (url, opts) => {
  answer.last = { url, opts };
  return { ok: status === 200, status, json: async () => body };
};

await check('remote attach: asks that daemon where the session is now, then opens the -CC watch on its tab', async () => {
  const opened = [];
  const fetchImpl = answer({ host: 'studio', socket: null, rows: [{ sessionId: 'abcdef1234', session: 'bc-delmar', window: '@40' }] });
  const out = await rw.attachRemoteSession({
    cfg: CFG,
    url: 'https://studio.example:4318',
    sessionId: 'abcdef1234',
    fetchImpl,
    attached: async () => false,
    open: async (c) => (opened.push(c), true),
  });
  ok(out.ok && out.status === 200, JSON.stringify(out));
  ok(answer.last.url === 'https://studio.example:4318/api/live-sessions', answer.last.url);
  ok(answer.last.opts.headers['x-beadcause-token'] === 'remote-token', 'the remote token, not the local one');
  ok(opened.length === 1 && opened[0].startsWith("ssh -t 'studio' "), opened[0]);
  ok(opened[0].includes('-CC new-session') && opened[0].includes('watch-bc-delmar:@40'), opened[0]);
});

await check('remote attach refuses a url with no ssh, a gone session, a session outside tmux', async () => {
  const open = async () => {
    throw new Error('must not open');
  };
  const a = await rw.attachRemoteSession({ cfg: CFG, url: 'https://other.example:4318', sessionId: 's', fetchImpl: answer({ rows: [] }), open });
  ok(a.status === 404 && /ssh/.test(a.error), JSON.stringify(a));
  const b = await rw.attachRemoteSession({ cfg: CFG, url: 'https://studio.example:4318', sessionId: 's', fetchImpl: answer({ rows: [] }), open });
  ok(b.status === 404 && /no longer live/.test(b.error), JSON.stringify(b));
  const c = await rw.attachRemoteSession({
    cfg: CFG,
    url: 'https://studio.example:4318',
    sessionId: 's',
    fetchImpl: answer({ host: 'studio', rows: [{ sessionId: 's', session: null }] }),
    open,
  });
  ok(c.status === 409 && /tmux/.test(c.error), JSON.stringify(c));
  const d = await rw.attachRemoteSession({ cfg: CFG, url: '', sessionId: 's', open });
  ok(d.status === 400);
});

await check('remote attach: a daemon that does not answer is a 502, not a throw', async () => {
  const out = await rw.attachRemoteSession({
    cfg: CFG,
    url: 'https://studio.example:4318',
    sessionId: 's',
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  ok(out.status === 502 && /ECONNREFUSED/.test(out.error), JSON.stringify(out));
});

await check('the real opener refuses inside a suite', async () => {
  const out = await rw.attachRemoteSession({
    cfg: CFG,
    url: 'https://studio.example:4318',
    sessionId: 's',
    fetchImpl: answer({ rows: [{ sessionId: 's', session: 'bc-x', window: '@1' }] }),
  });
  ok(!out.ok && out.status === 500, JSON.stringify(out));
});

await check('server wiring: both routes, and the raise action leaves the window its size', async () => {
  const s = read('lib', 'server.js');
  ok(s.includes("p === '/api/live-sessions' && req.method === 'GET'"));
  ok(s.includes("p === '/api/remote-attach' && req.method === 'POST'"));
  const at = s.indexOf("body.action === 'raise'");
  const raise = s.slice(at, s.indexOf('raised: true', at));
  ok(raise.includes('focusSession(reach.tty, { front: true })') && !raise.includes('bringUp'), raise);
});

await check('tray wiring: polls /api/live-sessions and routes both clicks through this Mac', async () => {
  const s = read('macos', 'BeadcauseTray.swift');
  ok(s.includes('"/api/live-sessions"'));
  ok(s.includes('post("/api/session-focus", ["pid": pid, "action": "raise"])'));
  ok(s.includes('post("/api/remote-attach"'));
  ok(s.includes('(not in tmux)') && s.includes('(no ssh in config)'));
});

console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m` : `\n\x1b[32mall ${ran} checks passed\x1b[0m`);
process.exit(failures ? 1 : 0);
