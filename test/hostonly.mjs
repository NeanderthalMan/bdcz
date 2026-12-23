/**
 * A Mac picks up the `host:` beads of a workspace another daemon serves — bc-ue0c3.
 *
 * Studio steps aside from a bead labelled `host:mac` (lib/hostbound.js, bc-xl7n.244), and
 * the Mac lists studio's workspaces under `remoteWorkspaces`, which discovery leaves out —
 * so nothing ever opened one. A host-only advocate now runs on each remote workspace, and
 * these are the claims it has to keep:
 *
 *   - **it opens the bead bound to this machine**, and **nothing else** in that workspace;
 *   - **a tag the other Mac lacks** (`host:gpu`) runs only where that tag is;
 *   - **two Macs of one person** — the M4 and the Neo, one `me`, both `host:mac` — never
 *     both keep a window on one bead: the earlier claim holds it, the later stands down;
 *   - **it files nothing** into the graph another daemon is primary for;
 *   - and `hostBound: false`, or a `.beads` pointer that is not there, means no advocate.
 *
 *     node test/hostonly.mjs
 *
 * Built on test/leasequeue.mjs's harness: `open` is injected, and the tracker is one label
 * store per machine unioned by `sync()`. Here the two Macs usually share **one** store,
 * because that is the real shape — both reach studio's Dolt server, nothing to sync — and
 * the race is staged with two stores only where it needs both to look before either writes.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp, quiesce, removeTree } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-hostonly-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });
// The suite's own tags only: a developer's BEADCAUSE_HOST_TAGS must not decide a case.
delete process.env.BEADCAUSE_HOST_TAGS;

const SESSIONS = path.join(tmp, 'claude-sessions');
const REPO = path.join(tmp, 'projects', 'alpha');
const BEADS = path.join(tmp, 'beads', 'alpha');
fs.mkdirSync(SESSIONS, { recursive: true });
fs.mkdirSync(REPO, { recursive: true });
fs.mkdirSync(path.join(BEADS, '.beads'), { recursive: true });

const { createAdvocates, hostOnlyWorkspaces } = await import(LIB('advocate.js'));
const { leaseLabel, leasesOf } = await import(LIB('lease.js'));

const OLD = '2020-01-01T00:00:00Z';
const bead = (id, title, over = {}) => ({ id, title, priority: 2, issue_type: 'task', created_at: OLD, ...over });

function world(rows) {
  const stores = new Map();
  const viewFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map(rows.map((r) => [r.id, new Set(r.labels || [])])));
    return stores.get(name);
  };
  return {
    viewFor,
    labels: (name, id) => [...(viewFor(name).get(id) || [])],
    sync() {
      const union = new Map();
      for (const view of stores.values())
        for (const [id, set] of view) {
          if (!union.has(id)) union.set(id, new Set());
          for (const l of set) union.get(id).add(l);
        }
      for (const view of stores.values()) for (const [id, set] of union) view.set(id, new Set(set));
    },
  };
}

const baseCfg = (remote = {}) => ({
  projectRoot: path.join(tmp, 'projects'),
  fallbackWorkspace: 'other',
  claudeSessionsDir: SESSIONS,
  me: 'adam@example.com',
  spaces: [],
  workspaces: [],
  workspaceRoots: [path.join(tmp, 'beads')],
  remoteWorkspaces: { alpha: { url: 'http://studio.example:4318', dir: BEADS, ...remote } },
  sessionDirs: { alpha: REPO },
  advocates: {
    enabled: true,
    workspaces: '*',
    maxWorkers: 3,
    settleSeconds: 0,
    launchCooldownSeconds: 0,
    propose: false,
    tidyWorktrees: false,
    respectQuietHours: false,
    reconcileLanded: false,
    askSuperseded: false,
    flagInMain: false,
    holdOpenPrs: false,
    sessionLog: false,
  },
});

/** One Mac. `store` names the label store it reads — the same name is the same server. */
function mac(w, rows, { host, store = 'studio', platform = 'darwin', remote = {}, sessionId = null, advocates: over = {} } = {}) {
  const cfg = baseCfg(remote);
  Object.assign(cfg.advocates, over);
  const view = w.viewFor(store);
  const opened = [];
  const writes = [];
  const bd = {
    ready: async () =>
      rows.filter((r) => !r.closed && !r.inProgress).map((r) => ({ ...r, labels: [...(view.get(r.id) || [])] })),
    listLabel: async () => [],
    show: async (_ws, id) => {
      const row = rows.find((r) => r.id === id);
      return { ...(row || { id, issue_type: 'task' }), status: row?.closed ? 'closed' : 'open', labels: [...(view.get(id) || [])] };
    },
    children: async () => [],
    listStatus: async () => [],
    addLabel: async (_ws, id, label) => {
      if (!view.has(id)) view.set(id, new Set());
      view.get(id).add(label);
    },
    removeLabel: async (_ws, id, label) => {
      view.get(id)?.delete(label);
    },
    // Anything that would put a bead or a comment into studio's graph.
    create: async (_ws, issue) => {
      writes.push(['create', issue?.title]);
      return { id: 'x-new' };
    },
    comment: async (_ws, id) => writes.push(['comment', id]),
    close: async (_ws, id) => writes.push(['close', id]),
  };
  const advocates = createAdvocates(cfg, {
    bd,
    bus: { emit() {} },
    open: async (_cfg, _ws, b) => {
      opened.push(b.id);
      return { dir: REPO, mode: 'test', term: null, sessionId };
    },
    prs: async () => ({ ok: true, reason: '', checked: 0, beads: new Map() }),
    psLines: async () => [],
    say: async () => ({ ok: true }),
    platform,
    host,
  });
  return {
    cfg,
    opened,
    writes,
    async tick() {
      await advocates.tick();
      return advocates.snapshot().find((a) => a.workspace === 'alpha');
    },
  };
}

async function reset() {
  await quiesce();
  const dir = process.env.BEADCAUSE_CONFIG_DIR;
  for (const f of fs.readdirSync(dir)) await removeTree(path.join(dir, f));
}

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran += 1;
  await reset();
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}`);
    console.error(`       ${(err && err.message ? err.message : String(err)).split('\n').join('\n       ')}`);
  }
}

/* ------------------------------------------------------------------ the cases */

await check('a remote workspace gets a host-only advocate, unless told not to', async () => {
  assert.deepEqual(hostOnlyWorkspaces(baseCfg()).map((w) => w.name), ['alpha']);
  assert.equal(hostOnlyWorkspaces(baseCfg())[0].dir, path.join(BEADS, '.beads'));
  assert.deepEqual(hostOnlyWorkspaces(baseCfg({ hostBound: false })), [], 'hostBound: false');
  assert.deepEqual(hostOnlyWorkspaces(baseCfg({ dir: path.join(tmp, 'nowhere') })), [], 'no .beads pointer, no advocate');
  const off = baseCfg();
  off.advocates.enabled = false;
  assert.deepEqual(hostOnlyWorkspaces(off), [], 'advocates off is off');
  const local = baseCfg();
  local.workspaces = [{ name: 'alpha', dir: path.join(BEADS, '.beads') }];
  assert.deepEqual(hostOnlyWorkspaces(local), [], 'discovered here after all: that is a primary advocate');
});

await check('it opens the bead bound to this Mac, and nothing else', async () => {
  const rows = [bead('x-1', 'ordinary work'), bead('x-2', 'needs the Mac', { labels: ['host:mac'] }), bead('x-3', 'needs studio', { labels: ['host:studio'] })];
  const w = world(rows);
  const m4 = mac(w, rows, { host: 'm4' });
  const card = await m4.tick();
  assert.deepEqual(m4.opened, ['x-2']);
  assert.equal(card.hostOnly, true, 'the card says what kind of advocate it is');
  assert.ok(!card.next.some((b) => b.id !== 'x-2'), `only the Mac's bead is ever in its queue: ${JSON.stringify(card.next)}`);
  assert.deepEqual(m4.writes, [], 'and it files nothing into studio\'s graph');
});

await check('a tag the other Mac lacks runs only where it is', async () => {
  const rows = [bead('x-1', 'needs the GPU', { labels: ['host:gpu'] })];
  const w = world(rows);
  const neo = mac(w, rows, { host: 'neo' });
  await neo.tick();
  assert.deepEqual(neo.opened, [], 'the Neo has no gpu tag');

  process.env.BEADCAUSE_HOST_TAGS = 'gpu';
  try {
    const m4 = mac(w, rows, { host: 'm4' });
    await m4.tick();
    assert.deepEqual(m4.opened, ['x-1'], 'the M4 answers to host:gpu');
  } finally {
    delete process.env.BEADCAUSE_HOST_TAGS;
  }
});

await check('a launch leases under this machine, not just the person', async () => {
  const rows = [bead('x-1', 'needs the Mac', { labels: ['host:mac'] })];
  const w = world(rows);
  const m4 = mac(w, rows, { host: 'm4' });
  await m4.tick();
  assert.deepEqual(leasesOf(w.labels('studio', 'x-1')).map((l) => l.handle), ['adam@example.com/m4']);
});

await check('one server: the second Mac sees the first one\'s claim and opens nothing', async () => {
  const rows = [bead('x-1', 'needs the Mac', { labels: ['host:mac'] })];
  const w = world(rows);
  const m4 = mac(w, rows, { host: 'm4' });
  const neo = mac(w, rows, { host: 'neo' });
  await m4.tick();
  const card = await neo.tick();
  assert.deepEqual(m4.opened, ['x-1']);
  assert.deepEqual(neo.opened, [], 'one person, two Macs, one window');
  assert.match(card.heldByLease[0]?.why || '', /adam@example\.com\/m4/, JSON.stringify(card.heldByLease));
});

await check('both look before either writes: exactly one window survives', async () => {
  const rows = [bead('x-1', 'needs the Mac', { labels: ['host:mac'] })];
  const w = world(rows);
  const m4 = mac(w, rows, { host: 'm4', store: 'm4' });
  const neo = mac(w, rows, { host: 'neo', store: 'neo' });
  await m4.tick();
  await new Promise((r) => setTimeout(r, 1100)); // a later stamp, so the tiebreak is time
  await neo.tick();
  assert.deepEqual(m4.opened, ['x-1']);
  assert.deepEqual(neo.opened, ['x-1'], 'the race the lease exists for');

  w.sync();
  const onM4 = await m4.tick();
  const onNeo = await neo.tick();
  assert.equal(onM4.workers.length, 1, 'the earlier claim keeps its window');
  assert.equal(onNeo.workers.length, 0, 'the later one gives its up');
  assert.equal(onNeo.stoodDown.length, 1);
  assert.deepEqual(leasesOf(w.labels('neo', 'x-1')).map((l) => l.handle), ['adam@example.com/m4']);
});

await check('studio, the primary, holds a host:mac bead it already leased', async () => {
  // A live claim from the primary's person-handle is somebody else's to this machine.
  const rows = [bead('x-1', 'needs the Mac', { labels: ['host:mac', leaseLabel('adam@example.com', new Date())] })];
  const w = world(rows);
  const m4 = mac(w, rows, { host: 'm4' });
  await m4.tick();
  assert.deepEqual(m4.opened, [], 'studio still has a window on it');
});

await check('a Linux box with remote workspaces takes host:linux, not host:mac', async () => {
  const rows = [bead('x-1', 'mac', { labels: ['host:mac'] }), bead('x-2', 'linux', { labels: ['host:linux'] })];
  const w = world(rows);
  const box = mac(w, rows, { host: 'studio2', platform: 'linux' });
  await box.tick();
  assert.deepEqual(box.opened, ['x-2']);
});

await check('its own window is its own: a session in the remote checkout binds to the worker', async () => {
  // Review c1: `workspaceFor` knows cfg.workspaces only, so a window this Mac opened in a
  // remote workspace read `workspace: null`, no worker was ever bound to it, and the
  // `lapsed` ending fired under a live window.
  const rows = [bead('x-1', 'needs the Mac', { labels: ['host:mac'] })];
  const w = world(rows);
  const m4 = mac(w, rows, { host: 'm4', sessionId: 'sess-hostonly-1' });
  await m4.tick();
  assert.deepEqual(m4.opened, ['x-1']);
  const file = path.join(SESSIONS, `${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: 'sess-hostonly-1', cwd: REPO, name: 'alpha - x-1', status: 'busy', startedAt: Date.now() }));
  try {
    const card = await m4.tick();
    assert.equal(card.workers.length, 1);
    assert.equal(card.workers[0].pid, process.pid, `the worker is bound to its window: ${JSON.stringify(card.workers[0])}`);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

await check('a launch runs no landed sweep over the primary\'s graph', async () => {
  // Review c2: the pre-launch `landed(a, { force: true })` closes beads, files cards and
  // fast-forwards main across the tracker — the primary daemon's, never this one's.
  const rows = [bead('x-1', 'needs the Mac', { labels: ['host:mac'] })];
  const w = world(rows);
  const m4 = mac(w, rows, { host: 'm4', advocates: { reconcileLanded: true } });
  const card = await m4.tick();
  assert.deepEqual(m4.opened, ['x-1']);
  assert.equal(card.landed, null, `no landed sweep ran: ${JSON.stringify(card.landed)}`);
});

await cleanupTmp(tmp);
console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n\x1b[32mall ${ran} checks passed\x1b[0m\n`);
process.exit(failures ? 1 : 0);
