#!/usr/bin/env node
/**
 * lib/skillretire.js — retirement beads for commands no host has called (bc-ip8t0.42).
 *
 *     node test/skillretire.mjs
 *
 * The ways this lies, each asserted below:
 *
 * 1. **One host's silence reads as everybody's.** A command used only on the laptop must get
 *    no bead — and studio alone, before the laptop has ever pushed, must file nothing at all.
 * 2. **A window nobody fully saw.** A host whose complete log (records with `where`) starts
 *    inside the window, or that has gone quiet for a week, holds the pass.
 * 3. **Twice for one command.** The ledger and the tracker's `retire-candidate` rows each stop
 *    a second bead; a second pass files nothing.
 * 4. **The push loses or doubles calls.** The cursor round trip through `acceptPeerCalls`
 *    must append each call once, and refuse this machine's own host.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-skillretire-'));
const CONFIG = path.join(tmp, 'config');
process.env.BEADCAUSE_CONFIG_DIR = CONFIG;
fs.mkdirSync(CONFIG, { recursive: true });
const env = { BEADCAUSE_CONFIG_DIR: CONFIG };

const R = await import(LIB('skillretire.js'));

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  ✗ ${name}\n      ${err.stack.split('\n').slice(0, 3).join('\n      ')}`);
  }
};

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const NOW = Date.parse('2027-01-10T12:00:00Z');
const STUDIO = 'studio';
const LAPTOP = 'laptop';
const call = (skill, at, host, extra = {}) => ({ at: iso(at), skill, session: 's', host, where: 'main', ...extra });

// Both logs complete from 2026-11-29; the laptop reported an hour ago.
const START = Date.parse('2026-11-29T17:00:00Z');
const base = [call('b7e-context', START, STUDIO), call('b7e-context', START, LAPTOP)];
const peers = [{ host: LAPTOP, lastAt: iso(NOW - DAY), through: iso(NOW - 3600_000) }];
const library = ['b7e-context', 'b7e-dead', 'b7e-laptoponly', 'b7e-viaonly', 'b7e-worktree', 'b7e-new'];
const ships = {
  'b7e-context': '2026-10-01T00:00:00.000Z',
  'b7e-dead': '2026-10-02T00:00:00.000Z',
  'b7e-laptoponly': '2026-10-03T00:00:00.000Z',
  'b7e-viaonly': '2026-10-04T00:00:00.000Z',
  'b7e-worktree': '2026-10-05T00:00:00.000Z',
  'b7e-new': '2026-12-20T00:00:00.000Z',
};
const calls = [
  ...base,
  call('b7e-context', NOW - DAY, STUDIO),
  // Old history for the dead one, before the window — it is the usage the bead carries.
  { at: iso(Date.parse('2026-11-20T00:00:00Z')), skill: 'b7e-dead', host: STUDIO },
  call('b7e-dead', Date.parse('2026-11-30T00:00:00Z'), LAPTOP),
  call('b7e-laptoponly', NOW - 5 * DAY, LAPTOP),
  call('b7e-viaonly', NOW - 5 * DAY, STUDIO, { via: 'b7e-detach' }),
  call('b7e-worktree', NOW - 5 * DAY, STUDIO, { where: 'worktree' }),
];

await check('studio alone, before any host has pushed, is not ready', () => {
  const cov = R.coverage({ calls: calls.filter((c) => c.host === STUDIO), peers: [], self: STUDIO, now: NOW });
  assert.equal(cov.ready, false);
  assert.match(cov.reason, /no other host/);
  assert.deepEqual(R.retirable({ library, ships, calls, cov }), []);
});

await check('the window ends at the oldest host report and must sit inside every complete log', () => {
  const cov = R.coverage({ calls, peers, self: STUDIO, now: NOW });
  assert.equal(cov.ready, true, cov.reason);
  assert.equal(cov.windowEnd, iso(NOW - 3600_000));
  assert.equal(cov.windowStart, iso(NOW - 3600_000 - 30 * DAY));
  // A week earlier the laptop's log did not reach back far enough.
  const early = R.coverage({ calls, peers: [{ host: LAPTOP, through: iso(NOW - 15 * DAY) }], self: STUDIO, now: NOW - 14 * DAY });
  assert.equal(early.ready, false);
  assert.match(early.reason, /before .*complete log/);
});

await check('a host quiet for over a week holds the pass', () => {
  const cov = R.coverage({ calls, peers: [{ host: LAPTOP, through: iso(NOW - 8 * DAY) }], self: STUDIO, now: NOW });
  assert.equal(cov.ready, false);
  assert.match(cov.reason, /laptop .*has not reported/);
});

await check('a configured host that never reported holds the pass', () => {
  const cov = R.coverage({ calls, peers, self: STUDIO, hosts: [STUDIO, LAPTOP, 'mini'], now: NOW });
  assert.equal(cov.ready, false);
  assert.match(cov.reason, /mini/);
  const solo = R.coverage({ calls: calls.filter((c) => c.host === STUDIO), peers: [], self: STUDIO, hosts: [STUDIO], now: NOW });
  assert.equal(solo.ready, true, 'skillCalls.hosts naming only this host is a single-machine install, and allowed');
});

await check('only the command no host called, shipped before the window, is retirable', () => {
  const cov = R.coverage({ calls, peers, self: STUDIO, now: NOW });
  const rows = R.retirable({ library, ships, calls, cov });
  assert.deepEqual(rows.map((r) => r.command), ['b7e-dead'], 'laptop-only, via-only, worktree-only and newly shipped commands are kept');
  const [dead] = rows;
  assert.equal(dead.total, 2);
  assert.deepEqual(dead.hosts.map((h) => [h.host, h.calls]), [[LAPTOP, 1], [STUDIO, 1]]);
  const bead = R.retireBead(dead, cov);
  assert.match(bead.title, /^b7e-dead — retire it/);
  assert.match(bead.description, /\| laptop \| 1 \| 2026-11-30 \| 2026-11-30 \|/);
  assert.match(bead.description, /\| studio \| 1 \| 2026-11-20 \| 2026-11-20 \|/);
  assert.match(bead.description, /It shipped 2026-10-02/);
  assert.ok(bead.labels.includes(R.RETIRE_LABEL));
});

/* ------------------------------------------------------------ the pass, twice */

const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo, { recursive: true });
execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'root']);

const filedSpecs = [];
let nextId = 1;
const fakeFile = async (_bd, _ws, specs, opts) => {
  assert.equal(opts.endorsed, false, 'retirement beads are held for a tap');
  filedSpecs.push(...specs);
  return { filed: specs.map((s) => ({ id: `t-${nextId++}`, title: s.title })), failed: [] };
};
const ws = { name: 'beadcause' };
const sweep = (extra = {}) =>
  R.retireSweep({ bd: {}, ws, dirs: [repo], library, ships, calls, peers, self: STUDIO, now: NOW, file: fakeFile, log: { warn() {} }, ...extra });

await check('the pass files exactly one bead, and a second pass files none', async () => {
  const first = await sweep();
  assert.equal(first.ready, true, first.reason);
  assert.deepEqual(first.filed.map((f) => f.command), ['b7e-dead']);
  assert.equal(filedSpecs.length, 1);
  const ledger = await R.readRetirements(repo, ws.name);
  assert.deepEqual(ledger.map((r) => [r.command, r.bead]), [['b7e-dead', 't-1']]);
  const second = await sweep({ now: NOW + DAY });
  assert.deepEqual(second.filed, []);
  assert.equal(second.eligible, 0);
  assert.equal(filedSpecs.length, 1);
});

await check('a tracker row already proposing it stops a bead even without the ledger', async () => {
  const before = filedSpecs.length;
  const other = { name: 'elsewhere' };
  const out = await R.retireSweep({
    bd: {},
    ws: other,
    dirs: [repo],
    library,
    ships,
    calls,
    peers,
    self: STUDIO,
    now: NOW,
    file: fakeFile,
    beads: [{ id: 'x-1', title: 'b7e-dead — retire it: no calls on any host for 30 days', labels: [R.RETIRE_LABEL], status: 'closed' }],
  });
  assert.equal(out.eligible, 0);
  assert.equal(filedSpecs.length, before);
});

await check('at most MAX_PER_PASS a pass, oldest shipped first; the rest wait', async () => {
  const many = Array.from({ length: R.MAX_PER_PASS + 2 }, (_, i) => `b7e-old${String.fromCharCode(97 + i)}`);
  const shipsMany = Object.fromEntries(many.map((c, i) => [c, iso(Date.parse('2026-09-01T00:00:00Z') + i * DAY)]));
  const out = await R.retireSweep({ bd: {}, ws: { name: 'many' }, dirs: [repo], library: many, ships: shipsMany, calls, peers, self: STUDIO, now: NOW, file: fakeFile });
  assert.equal(out.filed.length, R.MAX_PER_PASS);
  assert.equal(out.waiting, 2);
  assert.deepEqual(out.filed.map((f) => f.command), many.slice(0, R.MAX_PER_PASS));
});

await check('not ready files nothing, and says why', async () => {
  const before = filedSpecs.length;
  const out = await sweep({ peers: [], calls: calls.filter((c) => c.host === STUDIO) });
  assert.equal(out.ready, false);
  assert.ok(out.reason);
  assert.equal(filedSpecs.length, before);
});

/* --------------------------------------------------------------- the push */

await check('a push round trip appends each call once and moves the cursor', async () => {
  // The laptop's own log: two calls, one at the same instant as the cursor will be.
  const laptopDir = path.join(tmp, 'laptop');
  fs.mkdirSync(laptopDir, { recursive: true });
  const laptopEnv = { BEADCAUSE_CONFIG_DIR: laptopDir };
  const lines = [
    { at: '2026-12-01T00:00:00.000Z', skill: 'b7e-context', session: 'a', host: LAPTOP, where: 'main', cwd: '/x' },
    { at: '2026-12-02T00:00:00.000Z', skill: 'b7e-gate', session: 'b', host: LAPTOP, where: 'worktree', via: 'b7e-detach' },
  ];
  fs.writeFileSync(path.join(laptopDir, 'skill-calls.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  // A fetch that is studio's daemon: the two routes, against this suite's config dir.
  const fetchImpl = async (url, opts = {}) => {
    assert.equal(opts.headers['x-beadcause-token'], 'tok');
    const u = new URL(url);
    assert.equal(u.pathname, R.PEER_ROUTE);
    const body = opts.method === 'POST'
      ? R.acceptPeerCalls(JSON.parse(opts.body), { env, now: NOW, self: STUDIO })
      : R.peerState(u.searchParams.get('host'), env) || { lastAt: null };
    return { ok: true, status: 200, json: async () => body };
  };
  const cfg = { token: 'own', remoteWorkspaces: { beadcause: { url: 'http://studio:4318/', token: 'tok' }, other: { url: 'http://studio:4318' } } };
  assert.equal(R.peerDaemons(cfg).length, 1, 'two workspaces on one daemon are one push');
  const first = await R.pushCalls({ cfg, env: laptopEnv, now: NOW, self: LAPTOP, fetchImpl });
  assert.deepEqual(first.map((o) => o.sent), [2], JSON.stringify(first));
  const again = await R.pushCalls({ cfg, env: laptopEnv, now: NOW + 1000, self: LAPTOP, fetchImpl });
  assert.equal(again[0].sent, 1, 'the call at the cursor is resent');
  const held = R.readPeerCalls(env).filter((c) => c.host === LAPTOP);
  assert.equal(held.length, 2, 'and dropped as a repeat');
  assert.equal(held[1].via, 'b7e-detach');
  const st = R.peerState(LAPTOP, env);
  assert.equal(st.lastAt, '2026-12-02T00:00:00.000Z');
  assert.equal(st.through, iso(NOW), 'through is clipped to the receiver clock');
  const all = R.readAllCalls(env, STUDIO);
  assert.ok(all.some((c) => c.host === LAPTOP && c.skill === 'b7e-gate'));
});

await check("the receiver refuses its own host and a bad one", () => {
  assert.throws(() => R.acceptPeerCalls({ host: STUDIO, calls: [] }, { env, self: STUDIO }), /this machine/);
  assert.throws(() => R.acceptPeerCalls({ host: '../etc', calls: [] }, { env, self: STUDIO }), /short hostname/);
});

await check('a daemon with no remote daemons never pushes', async () => {
  let pushed = false;
  const p = R.createCallPush({ cfg: {}, push: async () => ((pushed = true), []) });
  await p.sweep(NOW);
  assert.equal(pushed, false);
});

cleanupTmp(tmp);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nskillretire: all passed');
