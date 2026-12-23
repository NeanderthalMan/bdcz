#!/usr/bin/env node
/**
 * Talk to the advocate, and one tmux -CC window per workspace — bc-su2xm.
 *
 *     node test/advocatechat.mjs
 *
 * The menu bar icon's **Talk to the advocate ▸ <workspace>** (`POST /api/advocate-session`,
 * lib/session.js `openAdvocateChat`, lib/remotewait.js `openRemoteAdvocate`) and the change
 * under it: a remote session is shown as a tab of its workspace's `-CC` watch
 * (`showRemoteWindow`) rather than a plain attach in a window of its own. Nothing here
 * opens a window, runs ssh or talks to a daemon: the fetch, the opener, the attached check,
 * the select and the raise are all injected, and the real ones refuse inside a suite.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const wa = await import(path.join(ROOT, 'lib', 'waitalert.js'));
const rw = await import(path.join(ROOT, 'lib', 'remotewait.js'));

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

/* ------------------------------------------------------------------ the commands */

await check('watchCommand with a window comes up on that tab', () => {
  const c = wa.watchCommand({ ssh: 'studio', session: 'bc-delmar', window: '@40' });
  assert.ok(c.includes('-CC new-session -t'));
  assert.ok(c.includes('destroy-unattached on'));
  assert.ok(c.includes("select-window -t '\\''watch-bc-delmar:@40'\\''"), c);
  assert.ok(!wa.watchCommand({ ssh: 'studio', session: 'bc-delmar' }).includes('select-window'), 'no window, no select');
});

await check('selectWatchedCommand selects on the watch view, never the workspace session itself', () => {
  const argv = wa.selectWatchedCommand({ ssh: 'studio', session: 'bc-delmar', window: '@40' });
  assert.deepEqual(argv.slice(0, 4), ['ssh', '-o', 'BatchMode=yes', 'studio']);
  assert.equal(argv[4], "tmux select-window -t 'watch-bc-delmar:@40'");
  assert.ok(wa.selectWatchedCommand({ ssh: 's', session: 'bc-x', window: '@1', socket: 'beadcause' })[4].includes("-L 'beadcause'"));
  assert.equal(wa.selectWatchedCommand({ ssh: 's', session: 'bc-x', window: null }), null);
});

/* ------------------------------------------------------------------ showRemoteWindow */

const TARGET = { url: 'http://studio:7777', ssh: 'studio', token: 't', workspaces: new Set(['delmar']) };
const spies = ({ attached = false, selects = true } = {}) => {
  const calls = { opened: [], selected: [], raised: 0 };
  return {
    calls,
    deps: {
      attached: async () => attached,
      open: async (c) => (calls.opened.push(c), true),
      select: async (argv) => (calls.selected.push(argv), selects),
      raise: async () => ((calls.raised += 1), true),
    },
  };
};

await check('a watch already attached: the tab is selected and iTerm raised, nothing opened', async () => {
  const { calls, deps } = spies({ attached: true });
  const out = await rw.showRemoteWindow({ target: TARGET, session: 'bc-delmar', window: '@40', ...deps });
  assert.deepEqual(out, { ok: true, how: 'selected' });
  assert.equal(calls.opened.length, 0);
  assert.equal(calls.selected.length, 1);
  assert.match(calls.selected[0][4], /watch-bc-delmar:@40/);
  assert.equal(calls.raised, 1);
});

await check('no watch: it is opened on that window', async () => {
  const { calls, deps } = spies({ attached: false });
  const out = await rw.showRemoteWindow({ target: TARGET, session: 'bc-delmar', window: '@40', ...deps });
  assert.equal(out.how, 'opened');
  assert.equal(calls.selected.length, 0);
  assert.equal(calls.opened.length, 1);
  assert.match(calls.opened[0], /-CC new-session/);
  assert.match(calls.opened[0], /watch-bc-delmar:@40/);
});

await check('a watch that went between the check and the select is opened again', async () => {
  const { calls, deps } = spies({ attached: true, selects: false });
  const out = await rw.showRemoteWindow({ target: TARGET, session: 'bc-delmar', window: '@40', ...deps });
  assert.equal(out.how, 'opened');
  assert.equal(calls.opened.length, 1);
  assert.equal(calls.raised, 0);
});

await check('nowhere to show is not ok, and touches nothing', async () => {
  const { calls, deps } = spies();
  assert.equal((await rw.showRemoteWindow({ target: TARGET, session: 'bc-delmar', window: null, ...deps })).ok, false);
  assert.equal((await rw.showRemoteWindow({ target: { ssh: null }, session: 'bc-delmar', window: '@1', ...deps })).ok, false);
  assert.equal(calls.opened.length + calls.selected.length, 0);
});

await check('the real attached check, select and raise refuse inside a suite', async () => {
  assert.equal(await rw.viewAttached(TARGET, 'bc-delmar', null), false);
  assert.equal(await rw.selectWatched(['ssh', 'studio', 'true']), false);
  assert.equal(await rw.raiseIterm({ platform: 'darwin' }), false);
});

/* ------------------------------------------------------------------ openRemoteAdvocate */

const CFG = { token: 'local', remoteWorkspaces: { delmar: { url: 'http://studio:7777/', token: 'theirs', ssh: 'studio' }, nossh: { url: 'http://other:1' } } };
const answer = (body, status = 200) => {
  const f = async (url, init) => {
    f.last = { url, init };
    return { ok: status === 200, status, json: async () => body };
  };
  return f;
};

await check('asks the remote to open it, with the remote token, then shows it as a watch tab', async () => {
  const fetchImpl = answer({ ok: true, host: 'studio', session: 'bc-delmar', window: '@77', socket: null });
  const { calls, deps } = spies({ attached: false });
  const out = await rw.openRemoteAdvocate({ cfg: CFG, url: 'http://studio:7777', workspace: 'delmar', fetchImpl, ...deps });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.window, '@77');
  assert.equal(fetchImpl.last.url, 'http://studio:7777/api/advocate-session');
  assert.equal(fetchImpl.last.init.method, 'POST');
  assert.equal(fetchImpl.last.init.headers['x-beadcause-token'], 'theirs');
  assert.deepEqual(JSON.parse(fetchImpl.last.init.body), { workspace: 'delmar' });
  assert.match(calls.opened[0], /watch-bc-delmar:@77/);
});

await check('openRemoteAdvocate refuses what it cannot reach or show', async () => {
  const { deps } = spies();
  const ok = answer({ session: 'bc-delmar', window: '@1' });
  assert.equal((await rw.openRemoteAdvocate({ cfg: CFG, url: '', workspace: 'delmar', fetchImpl: ok, ...deps })).status, 400);
  assert.equal((await rw.openRemoteAdvocate({ cfg: CFG, url: 'http://other:1', workspace: 'nossh', fetchImpl: ok, ...deps })).status, 404);
  assert.equal((await rw.openRemoteAdvocate({ cfg: CFG, url: 'http://studio:7777', workspace: 'other', fetchImpl: ok, ...deps })).status, 404);
  const refused = await rw.openRemoteAdvocate({ cfg: CFG, url: 'http://studio:7777', workspace: 'delmar', fetchImpl: answer({ error: 'openSessions is disabled in config' }, 403), ...deps });
  assert.equal(refused.status, 502);
  assert.match(refused.error, /openSessions is disabled/, 'the remote\'s own sentence comes through');
  const down = await rw.openRemoteAdvocate({ cfg: CFG, url: 'http://studio:7777', workspace: 'delmar', fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, ...deps });
  assert.equal(down.status, 502);
  const iterm = await rw.openRemoteAdvocate({ cfg: CFG, url: 'http://studio:7777', workspace: 'delmar', fetchImpl: answer({ host: 'mac', session: null, window: null }), ...deps });
  assert.equal(iterm.status, 409);
});

/* ------------------------------------------------------------------ the window itself */

await check('the brief: not mid-survey, real foundation, a person at the keyboard, start with where it stands', async () => {
  const { advocateChatPromptFor } = await import(path.join(ROOT, 'lib', 'session.js'));
  const b = advocateChatPromptFor('delmar', 'Adam');
  assert.match(b, /advocate for\s+the \*\*delmar\*\* workspace/);
  assert.match(b, /not doing your job right now/);
  assert.match(b, /real foundation/);
  assert.match(b, /Adam is at the keyboard/);
  assert.match(b, /bd ready/);
  assert.ok(!b.startsWith('-'), 'a brief beginning with a dash would be read as a flag');
});

await check('openAdvocateChat goes through launch as the advocate, a chat window, in manual mode', () => {
  const s = read('lib', 'session.js');
  const body = s.slice(s.indexOf('export async function openAdvocateChat('), s.indexOf('The brief for a session opened to *land*'));
  assert.match(body, /await launch\(/);
  assert.match(body, /kind: 'chat'/);
  assert.match(body, /agent: 'advocate'/);
  assert.match(body, /permissionMode: 'manual'/);
  assert.match(s, /const mode = permissionMode \?\? f\.permissionMode \?\? cfg\.sessionPermissionMode;/, 'the override wins');
  assert.match(s, /window: window \|\| null,/, 'launch hands the tmux window back');
});

await check('POST /api/advocate-session: refused on an observer, remote by url, local behind openSessions', () => {
  const s = read('lib', 'server.js');
  const at = s.indexOf("p === '/api/advocate-session' && req.method === 'POST'");
  assert.ok(at > 0);
  const route = s.slice(at, at + 2200);
  assert.ok(route.indexOf('OBSERVING') < route.indexOf('readBody'), 'the observer is refused before anything');
  assert.match(route, /if \(body\.url\)[\s\S]*openRemoteAdvocate/);
  assert.ok(route.indexOf("cfg.openSessions === false") < route.indexOf('openAdvocateChat(cfg, ws)'));
  assert.match(route, /session: tmux \? sessionName\(ws\.name\) : null/);
});

await check('the tray lists every workspace per daemon and posts the click to this Mac', () => {
  const s = read('macos', 'BeadcauseTray.swift');
  assert.match(s, /private func advocateMenu\(_ inst: Instance, _ spaces: \[Space\]\)/);
  assert.match(s, /for sp in spaces \{ for w in sp\.workspaces/);
  assert.match(s, /post\("\/api\/advocate-session", \["workspace": pair\[1\]\]\)/);
  assert.match(s, /post\("\/api\/advocate-session", \["url": pair\[0\], "workspace": pair\[1\]\]\)/);
  assert.match(s, /\(no ssh in config\)/);
});

console.log(`\n${ran - failures} passed${failures ? `, ${failures} FAILED` : ''}`);
process.exit(failures ? 1 : 0);
