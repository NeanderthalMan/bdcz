#!/usr/bin/env node
/**
 * The Claude Code status line segment (bc-i2np7): who owns `statusLine`, and what the
 * segment paints from a cache.
 *
 *   node test/statusline.mjs
 *
 * The first half is lib/statusline.js on objects and on a temporary settings file —
 * above all that a status line of somebody's own is never replaced, and that a file
 * which does not parse is never written. The second half runs scripts/statusline.sh for
 * real against a hand-made cache in a temporary TMPDIR and config dir, with the freshness
 * window pushed out so no paint starts a refresh, and reads the text with the escapes
 * stripped — plus the link targets, because ⌘-click is half of what it is for.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  commandFor,
  embedLineFor,
  isOurs,
  planInstall,
  planUninstall,
  readSettings,
  writeSettings,
  settingsPath,
} from '../lib/statusline.js';
import { removeTreeSync } from './helpers/tmp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'statusline.sh');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-statusline-'));
process.on('exit', () => removeTreeSync(tmp));

let passed = 0;
const test = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

/* ------------------------------------------------------------------ planning */

const R = '/home/x/beadcause';
const OURS = commandFor(R);

test('no status line: ours is set, every other key kept', () => {
  const p = planInstall({ model: 'opus', hooks: { Stop: [] } }, R);
  assert.equal(p.action, 'set');
  assert.deepEqual(p.settings, { model: 'opus', hooks: { Stop: [] }, statusLine: { type: 'command', command: OURS } });
});

test('a status line of your own is kept, and the embed line is offered', () => {
  const mine = { statusLine: { type: 'command', command: '~/.claude/statusline-cost.sh' } };
  const p = planInstall(mine, R);
  assert.equal(p.action, 'keep');
  assert.equal(p.settings, mine);
  assert.equal(p.note, embedLineFor(R));
  // Segment only: the status line it is pasted into draws its own session lines.
  assert.match(p.note, /\$input" \| BEADCAUSE_STATUSLINE_SESSION=0 bash /);
});

test('a wrapper that merely embeds the segment is not ours', () => {
  const wrap = { type: 'command', command: `bash -c 'x; bash "${R}/scripts/statusline.sh" --segment'` };
  assert.equal(isOurs(wrap), false);
  assert.equal(planInstall({ statusLine: wrap }, R).action, 'keep');
});

test('ours from a moved checkout is pointed at this one, padding kept', () => {
  const old = { statusLine: { type: 'command', command: commandFor('/old/beadcause'), padding: 1 } };
  const p = planInstall(old, R);
  assert.equal(p.action, 'update');
  assert.deepEqual(p.settings.statusLine, { type: 'command', command: OURS, padding: 1 });
});

test('ours from this checkout is left as it is', () => {
  assert.equal(planInstall({ statusLine: { type: 'command', command: OURS } }, R).action, 'current');
});

test('a checkout path with spaces round-trips through isOurs', () => {
  assert.equal(isOurs({ command: commandFor('/Users/a b/beadcause') }), true);
});

test('uninstall removes only ours', () => {
  assert.deepEqual(planUninstall({ model: 'x', statusLine: { command: OURS } }), { action: 'remove', settings: { model: 'x' } });
  assert.equal(planUninstall({ statusLine: { command: '~/mine.sh' } }).action, 'keep');
  assert.equal(planUninstall({}).action, 'none');
});

/* ------------------------------------------------------------------ files */

test('settings path honours CLAUDE_CONFIG_DIR', () => {
  assert.equal(settingsPath({ CLAUDE_CONFIG_DIR: '/c' }), '/c/settings.json');
  assert.match(settingsPath({}), /\.claude\/settings\.json$/);
});

test('missing, empty, broken and valid settings files', () => {
  const f = path.join(tmp, 'settings.json');
  assert.deepEqual(readSettings(f), { settings: {}, missing: true });
  fs.writeFileSync(f, '  \n');
  assert.deepEqual(readSettings(f), { settings: {} });
  fs.writeFileSync(f, '{"model": "opus",');
  assert.match(readSettings(f).error, /not valid JSON/);
  fs.writeFileSync(f, '[1]');
  assert.match(readSettings(f).error, /not a JSON object/);
  writeSettings(f, { model: 'opus' });
  assert.deepEqual(readSettings(f), { settings: { model: 'opus' } });
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.endsWith('.tmp')), []);
});

test('the CLI writes ours into a fresh config dir and leaves a broken file alone', () => {
  const dir = path.join(tmp, 'claude-cli');
  const cli = (...args) =>
    spawnSync(process.execPath, [path.join(ROOT, 'lib', 'statusline.js'), ...args], {
      env: { PATH: process.env.PATH, HOME: tmp, CLAUDE_CONFIG_DIR: dir },
      encoding: 'utf8',
    });
  let r = cli('install', R);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^set the Claude Code status line/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).statusLine.command, OURS);
  r = cli('uninstall');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), {});
  fs.writeFileSync(path.join(dir, 'settings.json'), '{oops');
  r = cli('install', R);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^warn .*left untouched/);
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), '{oops');
});

/* ------------------------------------------------------------------ painting */

const cfgDir = path.join(tmp, 'cfg');
const tmpDir = path.join(tmp, 'tmpdir');
fs.mkdirSync(cfgDir, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });
// Port 9 (discard): nothing answers, so a stray refresh could only fail fast.
fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ port: 9, token: 't' }));
const CACHE = path.join(tmpDir, 'beadcause-status-9.json');
const now = Math.floor(Date.now() / 1000);
const healthy = {
  at: now, url: 'http://127.0.0.1:9', up: true, poisoned: null, stale: false, serving: true,
  quiet: [], ask: 7, sessions: 16, queue: 3, stuck: 0, redBases: [], queuePartial: false,
  current: { number: 312, label: 'Gate tests', url: 'https://github.com/o/r/pull/312', since: now - 14 * 60 - 5 },
};

const strip = (s) => s.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, '').replace(/\x1b\[[0-9;]*m/g, '');
const links = (s) => [...s.matchAll(/\x1b\]8;;([^\x1b]+)\x1b\\/g)].map((m) => m[1]);
function paint(cache, { args = [], env = {} } = {}) {
  if (cache === null) fs.rmSync(CACHE, { force: true });
  else fs.writeFileSync(CACHE, JSON.stringify(cache));
  const r = spawnSync('bash', [SCRIPT, ...args], {
    input: '{"session_id":"s"}',
    // The segment's own tests: the session lines (bc-5req8) have theirs at the bottom.
    env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmpDir, BEADCAUSE_CONFIG_DIR: cfgDir, BEADCAUSE_STATUS_FRESH: '100000', BEADCAUSE_STATUSLINE_SESSION: '0', ...env },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('healthy: the light, the queue, the current pull request and its time, asks, sessions', () => {
  const out = paint(healthy);
  assert.equal(strip(out), '● ⏳3 · #312 Gate tests 14m · ✋7 · ⚙16');
  assert.deepEqual(links(out), ['http://127.0.0.1:9', 'http://127.0.0.1:9/prs', 'https://github.com/o/r/pull/312', 'http://127.0.0.1:9']);
  assert.match(out, /\x1b\[92m●/);
});

test('--segment paints the same without reading stdin', () => {
  assert.equal(strip(paint(healthy, { args: ['--segment'] })), '● ⏳3 · #312 Gate tests 14m · ✋7 · ⚙16');
});

test('stuck, partial, quiet and a red base all show; the light goes amber', () => {
  const out = paint({ ...healthy, stuck: 1, queuePartial: true, quiet: ['Personal'], redBases: ['sorrel'], current: null });
  assert.equal(strip(out), '● main red: sorrel 🌙 ⏳3? (1 stuck) · ✋7 · ⚙16');
  assert.match(out, /\x1b\[33m●/);
});

test('a red base with nothing to say where links to the PRs board; (N stuck) is its own link', () => {
  const out = paint({ ...healthy, stuck: 1, redBases: ['sorrel'], current: null });
  // dot, sorrel, ⏳, (1 stuck), ✋ — the stuck link beside ⏳, never nested inside it.
  assert.deepEqual(links(out), ['http://127.0.0.1:9', 'http://127.0.0.1:9/prs', 'http://127.0.0.1:9/prs', 'http://127.0.0.1:9/prs', 'http://127.0.0.1:9']);
});

test('each red base is a link to where its trouble is written down', () => {
  const out = paint({
    ...healthy, current: null, redBases: ['sorrel', 'heron'],
    redLinks: [
      { workspace: 'sorrel', url: 'https://github.com/o/sorrel/actions/runs/42' },
      { workspace: 'heron', url: 'http://127.0.0.1:9/v/heron/hn-1' },
    ],
  });
  assert.equal(strip(out), '● main red: sorrel, heron ⏳3 · ✋7 · ⚙16');
  assert.deepEqual(links(out).slice(1, 3), ['https://github.com/o/sorrel/actions/runs/42', 'http://127.0.0.1:9/v/heron/hn-1']);
});

test('a poisoned build is amber, says so, and links to the releases page', () => {
  const out = paint({ ...healthy, poisoned: 'abc123' });
  assert.match(strip(out), /^● stale build /);
  assert.equal(links(out)[1], 'http://127.0.0.1:9/#releases');
});

test('down: red, and nothing else claimed', () => {
  const out = paint({ ...healthy, up: false });
  assert.equal(strip(out), '● beadcause down');
  assert.match(out, /\x1b\[91m●/);
});

test('hours on a rung read as hours', () => {
  assert.match(strip(paint({ ...healthy, current: { ...healthy.current, since: now - 4 * 3600 - 13 * 60 } })), /#312 Gate tests 4h13m/);
});

test('no cache yet: a grey circle, not a guess', () => {
  // Its own port, so its own cache file: with no cache a paint rightly starts a refresh,
  // and that refresh — failing against a port nobody answers — would otherwise land
  // `up: false` in the cache the tests after this one write and read.
  const own = path.join(tmp, 'cfg-nocache');
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, 'config.json'), JSON.stringify({ port: 8, token: 't' }));
  assert.equal(strip(paint(null, { env: { BEADCAUSE_CONFIG_DIR: own } })), '○ beadcause …');
});

test('the off switch, and no config at all, print nothing', () => {
  assert.equal(paint(healthy, { env: { BEADCAUSE_STATUSLINE: '0' } }), '');
  assert.equal(paint(healthy, { env: { BEADCAUSE_CONFIG_DIR: path.join(tmp, 'nowhere') } }), '');
});

/* ------------------------------------------------------------------ the bead */

const withBeads = {
  ...healthy,
  prefixes: { bc: { ws: 'beadcause', dir: '/x/.beads' }, cl: { ws: 'work', dir: '/y/.beads' } },
  beads: { s: 'cl-4f2', other: 'bc-9' },
};
const beadCache = (id, body) => fs.writeFileSync(path.join(tmpDir, `beadcause-bead-9-${id}.json`), JSON.stringify(body));
// Fresh bead caches, so no paint spawns a ticket lookup.
const BEAD_ENV = { BEADCAUSE_BEAD_FRESH: '100000' };

test('as the whole status line: the session bead and its ticket, then the daemon', () => {
  beadCache('cl-4f2', { id: 'cl-4f2', ws: 'work', jira: 'JIRA-6721', jiraUrl: 'https://j.example/browse/JIRA-6721' });
  const out = paint(withBeads, { env: BEAD_ENV });
  assert.equal(strip(out), '🔖 cl-4f2 · 🎫 JIRA-6721  |  ● ⏳3 · #312 Gate tests 14m · ✋7 · ⚙16');
  assert.deepEqual(links(out).slice(0, 2), ['http://127.0.0.1:9/v/work/cl-4f2', 'https://j.example/browse/JIRA-6721']);
});

test('--bead --session paints only the bead part, for that session', () => {
  beadCache('bc-9', { id: 'bc-9', ws: 'beadcause', jira: null, jiraUrl: null });
  assert.equal(strip(paint(withBeads, { args: ['--bead', '--session', 'other'], env: BEAD_ENV })), '🔖 bc-9');
});

test('a ticket with no link still shows its key', () => {
  beadCache('cl-4f2', { id: 'cl-4f2', ws: 'work', jira: 'JIRA-1', jiraUrl: null });
  const out = paint(withBeads, { args: ['--bead', '--session', 's'], env: BEAD_ENV });
  assert.equal(strip(out), '🔖 cl-4f2 · 🎫 JIRA-1');
  assert.deepEqual(links(out), ['http://127.0.0.1:9/v/work/cl-4f2']);
});

test('a session with no bead shows no bead part at all', () => {
  assert.equal(strip(paint(withBeads, { args: ['--bead', '--session', 'nobody'], env: BEAD_ENV })), '');
  assert.equal(strip(paint(healthy, { env: BEAD_ENV })), '● ⏳3 · #312 Gate tests 14m · ✋7 · ⚙16');
});

/* ------------------------------------------------------------------ a refresh */

/*
 * The refresh against a fake daemon. Its jq is the part that can fail silently — a
 * program that throws writes no cache, and every paint after reads the old one — so it
 * is run for real here: sessions with and without beads (a bead-less row is the one
 * that once threw), a bare JIRA key in a row's bead field, names carrying ids of known
 * and unknown prefixes, and a queue with an entry part-way up the ladder.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';

const wsDir = path.join(tmp, 'ws-bc', '.beads');
fs.mkdirSync(wsDir, { recursive: true });
fs.writeFileSync(path.join(wsDir, 'metadata.json'), JSON.stringify({ dolt_database: 'bc' }));
const at = new Date(Date.now() - 5 * 60_000).toISOString();
const ROUTES = {
  '/api/health': { ok: true },
  '/internal/router/state': { router: { pid: 1 }, poisoned: null, stale: false, serving: true },
  '/api/spaces': { spaces: [{ name: 'Personal', count: 4, quiet: true }, { name: 'Work', count: 3 }] },
  '/api/questions': { summary: { sessions: 2 } },
  '/api/sessions': {
    rows: [
      { sessionId: 'a', name: 'human.bc-x1y.the-thing', bead: null },
      { sessionId: 'b', name: 'Work - HEALTH-223 status check', bead: 'HEALTH-223' },
      { sessionId: 'c', name: 'no bead here', bead: null },
      { sessionId: 'd', name: 'zz-abc is not ours, bc-q9z.2 is', bead: null },
      { sessionId: 'e', name: '', bead: 'bc-r00' },
    ],
  },
  '/api/queues': {
    repos: [{ merge: [
      { number: 7, stage: 'queued', position: 1, attempts: 0 },
      { number: 5, stage: 'gate', stageLabel: 'Gate tests', position: 0, attempts: 3, at, url: 'https://gh/p/5' },
    ] }],
    orphans: [],
    bases: [
      { workspace: 'sorrel', state: 'red' },                            // no slug anywhere: the PRs board
      { workspace: 'beadcause', state: 'green' },
      { workspace: 'heron', key: 'heron', state: 'red', holdBead: 'hn-9', runId: 1, sha: 'aa' }, // hold bead wins
      { workspace: 'fern', key: 'fern', state: 'red', runId: 77, sha: 'bb' },                  // slug from /api/queues
      { workspace: 'moss', key: 'moss', state: 'red', runId: null, sha: 'cc' },                // slug from its checkout
    ],
    errors: [],
  },
};
// fern has its slug on /api/queues (a repo entry with nothing queued), so its failing run is named.
ROUTES['/api/queues'].repos.push({ key: 'fern', workspace: 'fern', repo: 'o/fern', merge: [] });
// moss has nothing queued, so its slug comes off <projectRoot>/moss's origin.
const projRoot = path.join(tmp, 'proj');
fs.mkdirSync(path.join(projRoot, 'moss'), { recursive: true });
spawnSync('git', ['init', '-q'], { cwd: path.join(projRoot, 'moss') });
spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:o/moss.git'], { cwd: path.join(projRoot, 'moss') });
const server = http.createServer((req, res) => {
  const body = ROUTES[new URL(req.url, 'http://x').pathname];
  res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body || { error: 'no' }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const cfg2 = path.join(tmp, 'cfg2');
fs.mkdirSync(cfg2, { recursive: true });
fs.writeFileSync(path.join(cfg2, 'config.json'), JSON.stringify({ port, token: 't', projectRoot: projRoot, workspaces: [{ name: 'beadcause', dir: wsDir }] }));
const code = await new Promise((resolve) => {
  const child = spawn('bash', [SCRIPT, '--refresh'], {
    env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmpDir, BEADCAUSE_CONFIG_DIR: cfg2 },
    stdio: 'ignore',
  });
  child.on('exit', resolve);
});
server.close();

test('a refresh writes the cache, and leaves no lock behind', () => {
  assert.equal(code, 0);
  const file = path.join(tmpDir, `beadcause-status-${port}.json`);
  assert.ok(fs.existsSync(file), 'no cache written — the jq threw');
  assert.equal(fs.existsSync(`${file}.lock`), false);
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(c.up, true);
  assert.equal(c.ask, 7);
  assert.deepEqual(c.quiet, ['Personal']);
  assert.equal(c.sessions, 2);
  assert.equal(c.queue, 2);
  assert.equal(c.stuck, 1);
  assert.deepEqual(c.redBases, ['sorrel', 'heron', 'fern', 'moss']);
  assert.deepEqual(c.redLinks, [
    { workspace: 'sorrel', url: `http://127.0.0.1:${port}/prs` },
    { workspace: 'heron', url: `http://127.0.0.1:${port}/v/heron/hn-9` },
    { workspace: 'fern', url: 'https://github.com/o/fern/actions/runs/77' },
    { workspace: 'moss', url: 'https://github.com/o/moss/commit/cc/checks' },
  ]);
  assert.equal(c.current.number, 5);
  assert.equal(c.current.label, 'Gate tests');
  assert.ok(Math.abs(Date.now() / 1000 - 300 - c.current.since) < 5);
  assert.deepEqual(c.prefixes, { bc: { ws: 'beadcause', dir: wsDir } });
  // Ours from the name; a bare JIRA key in the bead field is not a bead; an unknown
  // prefix is passed over for a known one; the row field wins when it is ours.
  assert.deepEqual(c.beads, { a: 'bc-x1y', d: 'bc-q9z.2', e: 'bc-r00' });
});

test('the refresh keeps a per-workspace queue beside the total', () => {
  const c = JSON.parse(fs.readFileSync(path.join(tmpDir, `beadcause-status-${port}.json`), 'utf8'));
  assert.equal(c.byws.fern.queue, 0);
  assert.equal(c.byws.fern.redBases.length, 1);
  assert.deepEqual(c.byws.fern.redLinks, [{ workspace: 'fern', url: 'https://github.com/o/fern/actions/runs/77' }]);
});

/* ------------------------------------------------- the folder's own workspace (bc-os9pt) */

// ⏳ is the queue of the workspace the session's folder belongs to. A workspace in
// remoteWorkspaces is read from the daemon that serves it — here a second server playing
// studio, which only answers with the right token.
const remoteSeen = [];
const studio = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  remoteSeen.push({ p, token: req.headers['x-beadcause-token'] });
  const body = p === '/api/health' ? { ok: true }
    : p === '/api/queues' && req.headers['x-beadcause-token'] === 'rt' ? {
      repos: [
        { workspace: 'pebble', key: 'pebble', merge: [{ number: 41, stage: 'gate', stageLabel: 'Gate tests', at, url: 'https://gh/p/41' }] },
        { workspace: 'other', key: 'other', merge: [{ number: 1, stage: 'queued' }, { number: 2, stage: 'queued' }] },
      ],
      orphans: [], bases: [{ workspace: 'other', state: 'red' }], errors: [],
    } : null;
  res.writeHead(body ? 200 : 401, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body || { error: 'no' }));
});
await new Promise((r) => studio.listen(0, '127.0.0.1', r));
const studioUrl = `http://127.0.0.1:${studio.address().port}`;
const cfg3 = path.join(tmp, 'cfg3');
const proj3 = path.join(tmp, 'proj3');
const climRoot = path.join(tmp, 'clim');
fs.mkdirSync(cfg3, { recursive: true });
fs.mkdirSync(path.join(proj3, 'pebble', 'sub'), { recursive: true });
fs.mkdirSync(path.join(climRoot, 'arch'), { recursive: true });
fs.writeFileSync(path.join(cfg3, 'config.json'), JSON.stringify({
  port: 9, token: 't', projectRoot: proj3,
  repos: { arch: { root: climRoot } },
  workspaces: [{ name: 'arch', dir: path.join(climRoot, 'arch', '.beads') }],
  remoteWorkspaces: { pebble: { url: `${studioUrl}/`, token: 'rt' } },
}));
const remoteFile = path.join(tmpDir, 'beadcause-queue-pebble.json');
const rcode = await new Promise((resolve) => {
  const child = spawn('bash', [SCRIPT, '--refresh-remote', 'pebble'], {
    env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmpDir, BEADCAUSE_CONFIG_DIR: cfg3 },
    stdio: 'ignore',
  });
  child.on('exit', resolve);
});
studio.close();

test('a remote refresh reads that workspace alone, from the daemon that serves it', () => {
  assert.equal(rcode, 0);
  const c = JSON.parse(fs.readFileSync(remoteFile, 'utf8'));
  assert.equal(c.up, true);
  assert.equal(c.queue, 1, 'only pebble, not other');
  assert.equal(c.current.number, 41);
  assert.deepEqual(c.redBases, [], "other's red base is not pebble's");
  assert.equal(c.url, studioUrl, 'trailing slash trimmed');
  assert.ok(remoteSeen.some((s) => s.p === '/api/queues' && s.token === 'rt'), JSON.stringify(remoteSeen));
  assert.equal(fs.existsSync(`${remoteFile}.lock`), false);
});

const paint3 = (cwd, cache = { ...healthy, byws: { arch: { queue: 5, stuck: 0, redLinks: [], current: null } } }) =>
  paint(cache, { args: ['--segment', '--cwd', cwd], env: { BEADCAUSE_CONFIG_DIR: cfg3 } });

test('a folder in a remote workspace shows that workspace queue, linked to its daemon', () => {
  const out = paint3(path.join(proj3, 'pebble', 'sub'));
  assert.match(strip(out), /⏳1 · #41 Gate tests \d+m · ✋7 · ⚙16$/);
  assert.ok(links(out).includes(`${studioUrl}/prs`), links(out).join(' '));
});

test('a folder in a local workspace shows only its part of the local queue', () => {
  assert.match(strip(paint3(path.join(climRoot, 'arch', 'svc'))), /⏳5 · ✋7/);
});

test('a folder in no workspace keeps the whole local queue', () => {
  assert.match(strip(paint3(tmp)), /⏳3 · #312 Gate tests/);
});

test('a local workspace with nothing queued reads 0, not the machine total', () => {
  assert.match(strip(paint3(path.join(climRoot, 'arch'), { ...healthy, byws: {} })), /⏳0 · ✋7/);
});

test('a remote daemon that is not answering is ⏳?, never a confident 0', () => {
  const good = fs.readFileSync(remoteFile, 'utf8');
  fs.writeFileSync(remoteFile, JSON.stringify({ ...JSON.parse(good), up: false }));
  assert.match(strip(paint3(path.join(proj3, 'pebble'))), /⏳\? · ✋7/);
  fs.writeFileSync(remoteFile, good);
});

test('no remote reading yet: no queue claimed at all', () => {
  fs.renameSync(remoteFile, `${remoteFile}.held`);
  try {
    const out = strip(paint3(path.join(proj3, 'pebble')));
    assert.doesNotMatch(out, /⏳/);
    assert.doesNotMatch(out, /#312/, 'the local queue is not passed off as pebble');
  } finally {
    fs.renameSync(`${remoteFile}.held`, remoteFile);
  }
});

/* ------------------------------------------------------------------ session lines (bc-5req8) */

// The whole command draws the session's own lines too: name, cwd, account, model, cost,
// context, duration and the last prompt, with the beadcause segment on line 2.
const sessHome = path.join(tmp, 'sesshome');
const sessCfg = path.join(sessHome, '.claude');
fs.mkdirSync(path.join(sessCfg, 'sessions'), { recursive: true });
fs.mkdirSync(path.join(sessCfg, 'projects', 'p'), { recursive: true });
fs.writeFileSync(path.join(sessHome, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@example.com' } }));
fs.writeFileSync(
  path.join(sessCfg, 'sessions', '1.json'),
  JSON.stringify({ sessionId: 'sx', nameSessionId: 'sx', name: 'Proj - task' }, null, 1),
);
const transcript = path.join(sessCfg, 'projects', 'p', 'sx.jsonl');
fs.writeFileSync(
  transcript,
  [
    { type: 'user', message: { content: 'the real question' } },
    { type: 'assistant', message: { usage: { input_tokens: 1000, cache_read_input_tokens: 49000, cache_creation_input_tokens: 0 } } },
    { type: 'user', message: { content: '<command-message>merge</command-message>' } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n',
);
function sessionPaint(env = {}, extra = {}) {
  fs.writeFileSync(CACHE, JSON.stringify(healthy));
  const input = JSON.stringify({
    session_id: 'sx', transcript_path: transcript, model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
    cost: { total_cost_usd: 1.25, total_duration_ms: 125000 }, workspace: { current_dir: '/r/beadcause/.claude/worktrees/wt-1' }, ...extra,
  });
  const r = spawnSync('bash', [SCRIPT], {
    input,
    env: { PATH: process.env.PATH, HOME: sessHome, TMPDIR: tmpDir, BEADCAUSE_CONFIG_DIR: cfgDir, BEADCAUSE_STATUS_FRESH: '100000', ...env },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return strip(r.stdout).split('\n');
}

test('the whole command draws the session lines, with the segment on line 2', () => {
  fs.rmSync(path.join(tmpDir, 'claude-statusline-cost-sx'), { force: true });
  const [l1, l2, l3, more] = sessionPaint();
  assert.equal(l1, '📌 Proj - task  |  📁 beadcause ⑂ wt-1  |  👤 me@example.com');
  assert.equal(l2, '● ⏳3 · #312 Gate tests 14m · ✋7 · ⚙16  |  Opus 5.5  |  💰 +$0.0000 · $0.00  |  🧩 50k/200k (25%)  |  ⏱ 0m 0s');
  // The last thing a person typed: not the slash-command envelope, not a tool result,
  // and no "answering:" label in front of it.
  assert.equal(l3, '💬 "the real question"');
  assert.equal(more, undefined);
});

test('cost is per turn and per session, from the first paint', () => {
  const l2 = sessionPaint({}, { cost: { total_cost_usd: 2.0, total_duration_ms: 185000 } })[1];
  assert.match(l2, /💰 \+\$0\.7500 · \$0\.75 {2}\| {2}🧩 50k\/200k \(25%\) {2}\| {2}⏱ 1m 0s$/);
});

test('an idle stamp turns line 3 into the idle time, with the prompt after it', () => {
  const stamp = path.join(tmpDir, 'claude-idle-sx');
  fs.writeFileSync(stamp, String(Math.floor(Date.now() / 1000) + 3600)); // ahead of the transcript's mtime
  try {
    assert.match(sessionPaint()[2], /^💤 idle 0s · last: "the real question"$/);
  } finally {
    fs.rmSync(stamp, { force: true });
  }
});

test('the context alerts follow the thresholds', () => {
  assert.match(sessionPaint({ CLAUDE_SOON_PCT: '20' })[1], /◔ compact soon$/);
  assert.match(sessionPaint({ CLAUDE_COMPACT_PCT: '20' })[1], /⚡ COMPACT NOW $/);
  assert.match(sessionPaint({ CLAUDE_FRESH_PCT: '20' })[1], /⚡ START FRESH SESSION $/);
});

test('segment off, or no beadcause config: the session lines still draw, without it', () => {
  assert.match(sessionPaint({ BEADCAUSE_STATUSLINE: '0' })[1], /^Opus 5\.5 {2}\|/);
  assert.match(sessionPaint({ BEADCAUSE_CONFIG_DIR: path.join(tmp, 'nowhere') })[1], /^Opus 5\.5 {2}\|/);
});

test('BEADCAUSE_STATUSLINE_SESSION=0 goes back to the segment alone', () => {
  assert.deepEqual(sessionPaint({ BEADCAUSE_STATUSLINE_SESSION: '0' }), ['● ⏳3 · #312 Gate tests 14m · ✋7 · ⚙16']);
});

console.log(`\n${passed} passed`);
