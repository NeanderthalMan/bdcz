#!/usr/bin/env node
/**
 * lib/storesync.js — the learning stores replicate through a hub, and no cl- ref ever reaches it.
 *
 *     npm test
 *     node test/storesync.mjs
 *
 * Two things have to hold and they fail in opposite directions. The boundary (bc-ip8t0.1's
 * answer): a Northwind ref pushed once is pushed for good — a hub is a copy nobody can
 * un-copy — so every check that a cl- session, a cl- workspace's rollup, a checkout shared
 * with a cl- workspace, or a public hub stays home is checked against the hub's actual refs,
 * not against what the sync says it did. And the merge: two hosts that both wrote to the same
 * store must come out with the union — studio's newer entries kept, the laptop's history
 * arrived — and must then *agree*, which is what the divergence check is asked right after.
 *
 * Built on real repositories: two checkouts standing in for laptop and studio, and a bare
 * hub, because every interesting failure here is a git one (a lease, an ancestry, a ref
 * that update-ref refused) and a mock would agree with whatever the code assumed.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-storesync-'));
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR || path.join(tmp, 'cfg'), { recursive: true });

let failures = 0;
let ran = 0;
const ok = (name) => {
  ran += 1;
  console.log(`  \x1b[32m✓\x1b[0m ${name}`);
};
const bad = (name, detail) => {
  ran += 1;
  failures += 1;
  console.log(`  \x1b[31m✗\x1b[0m ${name}`);
  if (detail) console.log(`      ${detail}`);
};
const check = (name, cond, detail = '') => (cond ? ok(name) : bad(name, detail));

const S = await import(LIB('storesync.js'));

/* ------------------------------------------------------------------ fixtures */

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd, args, input, env = {}) => execFileSync('git', args, { cwd, input, encoding: 'utf8', env: { ...ENV, ...env } }).trim();
const tryG = (cwd, args) => {
  try {
    return g(cwd, args);
  } catch {
    return null;
  }
};

let clock = 1764000000;
/** One commit on `ref` whose tree is exactly `files` ({path: content}). */
function commit(repo, ref, files, message = 'write') {
  const index = path.join(tmp, `index-${process.pid}-${clock}`);
  const env = { GIT_INDEX_FILE: index };
  for (const [p, content] of Object.entries(files)) {
    const sha = g(repo, ['hash-object', '-w', '--stdin'], typeof content === 'string' ? content : JSON.stringify(content, null, 2));
    g(repo, ['update-index', '--add', '--cacheinfo', `100644,${sha},${p}`], undefined, env);
  }
  const tree = g(repo, ['write-tree'], undefined, env);
  fs.rmSync(index, { force: true });
  const parent = tryG(repo, ['rev-parse', '--verify', '--quiet', ref]);
  clock += 60;
  const date = `${clock} +0000`;
  const c = g(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message], undefined, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  g(repo, ['update-ref', ref, c]);
  return c;
}
const show = (repo, spec) => tryG(repo, ['cat-file', '-p', spec]);
const json = (repo, spec) => JSON.parse(show(repo, spec));
const refs = (repo, ns = '') => (tryG(repo, ['for-each-ref', '--format=%(refname)', ...(ns ? [ns] : [])]) || '').split('\n').filter(Boolean);

function checkout(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  g(dir, ['init', '--quiet', '-b', 'main']);
  g(dir, ['remote', 'add', 'origin', 'git@github.com:someone/beadcause.git']);
  return dir;
}

const hub = path.join(tmp, 'hub.git');
const laptop = checkout('laptop');
const studio = checkout('studio');
const boundary = { prefixes: new Set(['cl']), workspaces: new Set(['northwind']), unknown: new Set() };
const sync = (dir) => S.syncCheckout({ dir, key: 'beadcause', hub, boundary });
const checkIt = (dir) => S.checkCheckout({ dir, key: 'beadcause', hub, boundary });

const notes = (entries) => {
  const files = { 'index.json': { version: 2, notes: Object.fromEntries(entries.map(([k, at]) => [k, { summary: k, at }])) } };
  for (const [k, at, value] of entries) files[`notes/${k}.json`] = { value: value || k, at };
  return files;
};

/* ------------------------------------------------------------------ the guard */

check('a hub on github is refused', /public git host/.test(S.hubProblem('git@github.com:x/y.git')));
check('an https hub is refused', /ssh or be a local path/.test(S.hubProblem('https://example.org/stores.git')));
check(
  "a hub that is one of the checkout's own remotes is refused",
  /own remotes/.test(S.hubProblem('ssh://box/srv/beadcause.git', ['ssh://box/srv/beadcause.git/']))
);
check('a tailnet ssh hub is accepted', S.hubProblem('studio:beadcause-stores.git', ['git@github.com:x/y.git']) === '');
check('a local path hub is accepted', S.hubProblem('/srv/stores.git') === '');
check('no hub is a problem, not a default', /no hub/.test(S.hubProblem('')));

/* --------------------------------------------------------------- the boundary */

{
  const cfg = {
    workspaces: [
      { name: 'beadcause', dir: '/b/bc' },
      { name: 'northwind', dir: '/b/cl' },
      { name: 'mystery', dir: '/b/none' },
      { name: 'secret', dir: '/b/sx' },
    ],
    stores: { keepLocal: ['secret'] },
  };
  const prefixes = { '/b/bc': 'bc', '/b/cl': 'cl', '/b/sx': 'sx' };
  const b = S.boundaryOf(cfg, { readPrefixOf: (d) => prefixes[d] || null });
  check('the cl- workspace never leaves, by its prefix', b.workspaces.has('northwind') && !b.workspaces.has('beadcause'));
  check('stores.keepLocal adds a workspace and its prefix', b.workspaces.has('secret') && b.prefixes.has('sx'));
  check('a workspace whose prefix cannot be read is unknown, not cleared', b.unknown.has('mystery'));

  const shared = path.join(tmp, 'shared');
  fs.mkdirSync(shared);
  const dirs = { beadcause: [laptop], northwind: [shared], mystery: [path.join(tmp, 'm')], secret: [] };
  const extra = { beadcause: [{ key: 'beadcause/other', dir: shared }] };
  const checkoutsOf = (_c, ws) => [
    ...dirs[ws.name].map((dir) => ({ key: ws.name, dir })),
    ...(extra[ws.name] || []),
  ];
  const { units, skipped } = S.unitsToSync(cfg, checkoutsOf, b);
  check('only the beadcause checkout is synced', units.length === 1 && units[0].dir === laptop, JSON.stringify(units));
  check(
    'a beadcause checkout that is also a cl- checkout is skipped',
    skipped.some((s) => s.workspace === 'beadcause' && /also a checkout/.test(s.why)),
    JSON.stringify(skipped)
  );
  check('the unknown workspace is skipped with its reason', skipped.some((s) => s.workspace === 'mystery' && /could not be read/.test(s.why)));
}

check('a cl- session may not travel', !S.mayTravel('sessions/cl-a1b2', boundary));
check('a bc- session may', S.mayTravel('sessions/bc-ip8t0.35', boundary));
check("the cl- workspace's rollup may not travel", !S.mayTravel('outcomes/northwind', boundary));
check('a per-bead ref with no prefix is refused rather than guessed about', !S.mayTravel('debrief/nonsense', boundary));
check('the mixed agentlogs chain is never pushed as a ref, only projected', S.familyOf('agentlogs') === null && 'agentlogs' in S.PROJECTED && !('agentlogs' in S.STAYS_HOME));

/* ---------------------------------------------------------------- the ledgers */

{
  const m = S.mergeLedgerState(
    'audits',
    { audited: ['a', 'b', 'c'], candidates: [{ slug: 's1', bead: 'bc-1' }], misses: [], runs: 5, at: '2026-11-10T00:00:00Z' },
    { audited: ['a', 'd'], candidates: [{ slug: 's1', bead: 'bc-1' }, { slug: 's2', bead: 'bc-2' }], misses: [{ slug: 'x' }], runs: 3, at: '2026-11-20T00:00:00Z' },
    { audited: ['a'], runs: 1 }
  );
  check('audited shas are unioned', ['a', 'b', 'c', 'd'].every((x) => m.audited.includes(x)) && m.audited.length === 4);
  check('candidates are unioned by slug and bead', m.candidates.length === 2);
  check('runs count both hosts once: 5 + 3 − 1', m.runs === 7, String(m.runs));
  check('the later at wins', m.at === '2026-11-20T00:00:00Z');
  const c = S.mergeLedgerState('curator', { promoted: { 'w/a': 'bc-1' }, looked: { x: '2026-11-01' }, runs: 2 }, { promoted: { 'w/b': 'bc-2' }, looked: { x: '2026-11-05' }, runs: 2 }, {});
  check('curator promotions are unioned and looked keeps the later date', Object.keys(c.promoted).length === 2 && c.looked.x === '2026-11-05');
}

/* ------------------------------------------------- two hosts and a hub, for real */

await S.initHub(hub);
check('--init makes a bare hub', fs.existsSync(path.join(hub, 'HEAD')));

// The laptop: a long history, some of it Northwind.
commit(laptop, 'refs/beadcause/sessions/bc-1', { 'meta.json': { id: 'L1' }, 'memory.md': 'laptop run 1' });
commit(laptop, 'refs/beadcause/sessions/bc-old', { 'meta.json': { id: 'Lold' } });
commit(laptop, 'refs/beadcause/sessions/cl-secret', { 'meta.json': { id: 'C1' }, 'session.log': 'northwind work' });
commit(laptop, 'refs/beadcause/debrief/bc-2', { 'debrief.json': { bead: 'bc-2', entries: [{ at: '2026-11-01', agent: 'worker', text: 'laptop said' }] } });
commit(laptop, 'refs/beadcause/debrief/cl-3', { 'debrief.json': { bead: 'cl-3', entries: [{ at: '2026-11-01', agent: 'worker', text: 'cl' }] } });
commit(laptop, 'refs/beadcause/agents/worker', notes([['shared', '2026-11-01T00:00:00Z'], ['laptop-only', '2026-11-02T00:00:00Z']]));
commit(laptop, 'refs/beadcause/audits', { 'state.json': { version: 1, audited: ['s1', 's2'], candidates: [], misses: [], runs: 2, at: '2026-11-10T00:00:00Z' }, 'run.json': '{}' });
commit(laptop, 'refs/beadcause/outcomes/northwind', { 'rollup.json': { ws: 'northwind' } });
commit(laptop, 'refs/beadcause/agentlogs', { 'x': 'mixed chain' });

// Studio: started late, wrote its own newer entries.
commit(studio, 'refs/beadcause/agents/worker', notes([['shared', '2026-11-01T00:00:00Z'], ['studio-only', '2026-11-20T00:00:00Z']]));
commit(studio, 'refs/beadcause/audits', { 'state.json': { version: 1, audited: ['s9'], candidates: [], misses: [], runs: 1, at: '2026-11-20T00:00:00Z' }, 'run.json': '{}' });
commit(studio, 'refs/beadcause/sessions/bc-new', { 'meta.json': { id: 'S1' } });

const s1 = await sync(studio);
check('studio syncs first, into an empty hub', !s1.problem && s1.pushed === 3, JSON.stringify(s1));

// The laptop's bc-1 gets a second run; studio also ran bc-1 before seeing the laptop's.
commit(laptop, 'refs/beadcause/sessions/bc-1', { 'meta.json': { id: 'L2' }, 'memory.md': 'laptop run 2' });
const l1 = await sync(laptop);
check('the laptop syncs without a problem', !l1.problem && !l1.errors.length, JSON.stringify(l1));
check('the laptop merged the two notes stores and the two ledgers', l1.merged === 2, JSON.stringify(l1));

const onHub = refs(hub);
check('no cl- session reached the hub', !onHub.some((r) => /cl-/.test(r)), onHub.join(' '));
check("the cl- workspace's rollup did not reach the hub", !onHub.some((r) => /northwind/.test(r)));
check('the mixed agentlogs chain did not reach the hub', !onHub.some((r) => /agentlogs/.test(r)));
check('nothing at all left under refs/beadcause on the hub', !onHub.some((r) => r.startsWith('refs/beadcause/')));
check('nothing was pushed to origin (the hub is the only remote written)', refs(laptop, 'refs/remotes').length === 0);
check(
  'the hub holds no object of a cl- session',
  tryG(hub, ['cat-file', '-e', `${g(laptop, ['rev-parse', 'refs/beadcause/sessions/cl-secret'])}`]) === null
);

const merged = json(laptop, 'refs/beadcause/agents/worker:index.json');
check(
  "the laptop's notes now hold studio's newer note and keep its own",
  ['shared', 'laptop-only', 'studio-only'].every((k) => k in merged.notes) && show(laptop, 'refs/beadcause/agents/worker:notes/studio-only.json') !== null,
  JSON.stringify(Object.keys(merged.notes))
);
const ledger = json(laptop, 'refs/beadcause/audits:state.json');
check("the audit ledgers' runs and reads are both kept", ledger.runs === 3 && ['s1', 's2', 's9'].every((s) => ledger.audited.includes(s)), JSON.stringify(ledger));
check('the laptop pulled studio-only sessions', show(laptop, 'refs/beadcause/sessions/bc-new:meta.json') !== null);
check('the cl- session is still on the laptop, untouched', show(laptop, 'refs/beadcause/sessions/cl-secret:session.log') === 'northwind work');

const s2 = await sync(studio);
check('studio then fast-forwards to the merged stores', !s2.problem && s2.pulled >= 3 && s2.merged === 0, JSON.stringify(s2));
check(
  "studio now has the laptop's history: both bc-1 runs",
  g(studio, ['rev-list', '--count', 'refs/beadcause/sessions/bc-1']) === '2' && show(studio, 'refs/beadcause/sessions/bc-old:meta.json') !== null
);
check('studio has the laptop note', show(studio, 'refs/beadcause/agents/worker:notes/laptop-only.json') !== null);
check('studio never received a cl- ref', !refs(studio, 'refs/beadcause').some((r) => /cl-|northwind/.test(r)));

const cl = await checkIt(laptop);
const cs = await checkIt(studio);
check('the check agrees on both hosts after the sync', !cl.differ.length && !cs.differ.length && cl.same > 0, JSON.stringify([cl.differ, cs.differ]));

/* ------------------------------------------------------- divergence, then a replay */

commit(studio, 'refs/beadcause/sessions/bc-1', { 'meta.json': { id: 'S-bc1' }, 'memory.md': 'studio run' });
commit(laptop, 'refs/beadcause/sessions/bc-1', { 'meta.json': { id: 'L3' }, 'memory.md': 'laptop run 3' });
await sync(studio);
const before = await checkIt(laptop);
check('the check names a diverged session chain', before.differ.some((d) => d.rest === 'sessions/bc-1' && d.state === 'diverged'), JSON.stringify(before.differ));

const l2 = await sync(laptop);
check('a diverged session chain is replayed, not merge-committed', l2.merged === 1 && g(laptop, ['rev-list', '--merges', '--count', 'refs/beadcause/sessions/bc-1']) === '0');
const ids = g(laptop, ['log', '--format=%H', 'refs/beadcause/sessions/bc-1']).split('\n').map((c) => json(laptop, `${c}:meta.json`).id);
check('every run on both hosts is on the chain once', ids.length === 4 && new Set(ids).size === 4 && ids[0] === 'L3', ids.join(','));

/* ------------------------------------------------------ a consumed debrief stays gone */

await sync(studio);
g(studio, ['update-ref', '-d', 'refs/beadcause/debrief/bc-2']);
const s3 = await sync(studio);
check('a debrief consumed on one host is deleted from the hub', s3.deleted === 1 && !refs(hub).includes('refs/stores/beadcause/debrief/bc-2'), JSON.stringify(s3));
await sync(laptop);
check('… and from the other host, instead of coming back', !refs(laptop).includes('refs/beadcause/debrief/bc-2'));
check('the cl- debrief on the laptop is untouched by any of it', refs(laptop).includes('refs/beadcause/debrief/cl-3'));

/* ---------------------------------------------------- a ref both hosts created at once */

{
  commit(laptop, 'refs/beadcause/sessions/bc-race', { 'meta.json': { id: 'R1' } });
  // Another host gets there first, after this one fetched: emulate by pushing behind its back.
  commit(studio, 'refs/beadcause/sessions/bc-race', { 'meta.json': { id: 'R2' } });
  await sync(studio);
  const r = await sync(laptop);
  check('a ref both hosts created is merged rather than overwritten', !r.problem && show(hub, 'refs/stores/beadcause/sessions/bc-race~1:meta.json') !== null, JSON.stringify(r));
}

/* ------------------------------------------- a new hub is not a hub that deleted everything */

{
  commit(laptop, 'refs/beadcause/debrief/bc-keep', { 'debrief.json': { bead: 'bc-keep', entries: [{ at: '2026-11-02', agent: 'worker', text: 'keep me' }] } });
  await sync(laptop);
  const fresh = path.join(tmp, 'fresh.git');
  await S.initHub(fresh);
  const r = await S.syncCheckout({ dir: laptop, key: 'beadcause', hub: fresh, boundary });
  check(
    "a staged debrief survives the first sync with a new hub, and is pushed to it",
    !r.problem && refs(laptop).includes('refs/beadcause/debrief/bc-keep') && refs(fresh).includes('refs/stores/beadcause/debrief/bc-keep'),
    JSON.stringify(r)
  );
}

/* ------------------------------------------------------------- the whole pass */

{
  const cfg = { workspaces: [{ name: 'beadcause', dir: '/b/bc' }, { name: 'northwind', dir: '/b/cl' }], stores: { hub } };
  const checkoutsOf = (_c, ws) => (ws.name === 'beadcause' ? [{ key: 'beadcause', dir: studio }] : [{ key: 'northwind', dir: path.join(tmp, 'nowhere') }]);
  const readPrefixOf = (d) => ({ '/b/bc': 'bc', '/b/cl': 'cl' })[d];
  const all = await S.syncAll({ cfg, checkoutsOf, readPrefixOf, commonDir: null });
  check('syncAll skips the cl- workspace and says why', all.skipped.some((s) => s.workspace === 'northwind'), JSON.stringify(all.skipped));
  check('syncAll leaves this host a heartbeat on the hub', all.heartbeat && refs(hub, 'refs/storehosts').length === 1);
  const verdict = await S.checkAll({ cfg, checkoutsOf, readPrefixOf, commonDir: null });
  check('checkAll reads the hosts', verdict.hosts.length === 1 && verdict.hosts[0].keys.beadcause);
  const later = await S.checkAll({ cfg, checkoutsOf, readPrefixOf, commonDir: null, now: Date.now() + S.STALE_HOST_MS + 1000 });
  check('a host that has stopped syncing makes the check fail', later.diverged && later.stale.length === 1);

  const bad = await S.syncCheckout({ dir: studio, key: 'beadcause', hub: 'git@github.com:someone/beadcause.git', boundary });
  check('syncCheckout refuses an origin-shaped hub before touching the network', /public git host/.test(bad.problem || ''));
}

{
  const logs = [];
  const log = { error: (m) => logs.push(m), log: () => {} };
  const off = S.createStoreSync({ cfg: { workspaces: [] }, checkoutsOf: () => [], log });
  check('the daemon sweep does nothing without stores.hub', off.sweep() === null);
  const obs = S.createStoreSync({ cfg: { stores: { hub } }, checkoutsOf: () => [], log, observing: true });
  check('an observing daemon never syncs', obs.sweep() === null);
}


/* ------------------------------------- the mixed chains, projected record by record (bc-ip8t0.51) */

const SECRET = /CLSECRET/;
/** Every object on the hub, as text — the boundary is checked against what is there, not what the sync said. */
const hubText = () => execFileSync('git', ['cat-file', '--batch-all-objects', '--batch'], { cwd: hub, encoding: 'latin1', maxBuffer: 64 << 20 });

{
  const cfg = { workspaces: [{ name: 'beadcause', dir: '/b/bc' }, { name: 'northwind', dir: '/b/cl' }, { name: 'mystery', dir: '/b/none' }] };
  const B = S.boundaryOf(cfg, { readPrefixOf: (d) => ({ '/b/bc': 'bc', '/b/cl': 'cl' })[d] || null });
  check('the boundary clears the prefix of a placed, non-cl- workspace and nothing else', B.cleared.has('bc') && !B.cleared.has('cl') && B.clearedWs.has('beadcause') && B.cleared.size === 1);
  check('a cl- prefix never travels', !S.prefixTravels('cl', B) && S.prefixTravels('bc', B));
  check('an untagged entry never travels', !S.prefixTravels(undefined, B) && !S.prefixTravels('', B));
  check('a prefix no workspace here can place never travels', !S.prefixTravels('zz', B));
  const runRec = (o) => ({ type: 'run', id: 'x-1', sha256: 'h', workspace: 'beadcause', key: 'beadcause/bc-7', bead: 'bc-7', ...o });
  check('a bc- run travels', S.runMayTravel(runRec({}), B));
  check('a cl- workspace run does not', !S.runMayTravel(runRec({ workspace: 'northwind', key: 'northwind/cl-9', bead: 'cl-9' }), B));
  check('a run in a cleared workspace on a cl- bead does not', !S.runMayTravel(runRec({ key: 'beadcause/cl-4', bead: null }), B) && !S.runMayTravel(runRec({ bead: 'cl-4' }), B));
  check("a run whose key names another workspace does not", !S.runMayTravel(runRec({ key: 'northwind/advocate', bead: null }), B));
  check('a run of an unplaced workspace does not', !S.runMayTravel(runRec({ workspace: 'mystery', key: 'mystery/advocate', bead: null }), B));
  check('a disposal never travels', !S.runMayTravel({ type: 'disposal', id: 'd', disposed: ['beadcause_bc-7-1'] }, B));
  check('an advocate run (no bead) of a cleared workspace travels', S.runMayTravel(runRec({ key: 'beadcause/advocate', bead: null }), B));
  check('a topic named for a cl- workspace stays home', !S.topicMayTravel('northwind-notes', B) && !S.topicMayTravel('cl-x', B) && S.topicMayTravel('proposals', B));

  /* ---- agentlogs, in the two checkouts already synced above */

  const runCommit = (repo, rec, subject = `agent run · ${rec.key} · worker · ${rec.archivedAt}`) => {
    const tree = g(repo, ['hash-object', '-t', 'tree', '-w', '--stdin'], '');
    const parent = tryG(repo, ['rev-parse', '--verify', '--quiet', 'refs/beadcause/agentlogs']);
    const c = g(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', '-'], `${subject}\n\n${JSON.stringify(rec, null, 2)}\n`);
    g(repo, ['update-ref', 'refs/beadcause/agentlogs', c]);
    return c;
  };
  const rr = (id, o = {}) => ({ type: 'run', id, workspace: 'beadcause', key: 'beadcause/bc-7', bead: 'bc-7', agent: 'worker', archivedAt: '2026-11-20T10:00:00.000Z', sha256: `sha-${id}`, body: `${id}.log`, ...o });
  runCommit(laptop, rr('beadcause_bc-7-20261120T100000000Z'));
  runCommit(laptop, rr('northwind_cl-9-20261120T110000000Z', { workspace: 'northwind', key: 'northwind/cl-9', bead: 'cl-9', persona: 'CLSECRET-RUN' }));
  runCommit(laptop, rr('beadcause_cl-4-20261120T120000000Z', { key: 'beadcause/cl-4', bead: null, persona: 'CLSECRET-CROSS' }));
  runCommit(laptop, { type: 'disposal', at: '2026-11-21T00:00:00Z', disposed: ['northwind_cl-9-CLSECRET-OLD'] }, 'disposal · 1 body(ies) · 2026-11-21T00:00:00Z');
  runCommit(studio, rr('beadcause_bc-8-20261121T100000000Z', { key: 'beadcause/bc-8', bead: 'bc-8', archivedAt: '2026-11-21T10:00:00.000Z' }));
  const laptopTip = g(laptop, ['rev-parse', 'refs/beadcause/agentlogs']);

  const sync2 = (dir) => S.syncCheckout({ dir, key: 'beadcause', hub, boundary: B });
  const a1 = await sync2(laptop);
  check('the laptop projects its one bc- run onto the hub', !a1.problem && a1.projected?.agentlogs?.pushed === 1, JSON.stringify(a1.projected || a1));
  const a2 = await sync2(studio);
  check("studio sends its run and takes the laptop's", a2.projected?.agentlogs?.pushed === 1 && a2.projected?.agentlogs?.pulled === 1, JSON.stringify(a2.projected || a2));
  const a3 = await sync2(laptop);
  check("the laptop takes studio's run, and sends nothing twice", a3.projected?.agentlogs?.pulled === 1 && a3.projected?.agentlogs?.pushed === 0, JSON.stringify(a3.projected));
  const a4 = await sync2(laptop);
  check('a sync with nothing new moves nothing', a4.projected?.agentlogs?.pushed === 0 && a4.projected?.agentlogs?.pulled === 0);

  const A = await import(LIB('agentarchive.js'));
  const studioRuns = await A.runs({ cwd: studio });
  const fromLaptop = studioRuns.find((r) => r.id === 'beadcause_bc-7-20261120T100000000Z');
  check("the laptop's bc- run is readable on studio with runs()", !!fromLaptop && fromLaptop.present === false && !!fromLaptop.host, JSON.stringify(studioRuns.map((r) => r.id)));
  check('… under its own date, not the import time', fromLaptop?.at?.startsWith('2026-11-20'), fromLaptop?.at);
  check('no cl- run reached studio', !studioRuns.some((r) => /cl-/.test(r.key)), JSON.stringify(studioRuns.map((r) => r.key)));
  check('studio has no disposal from the laptop', (await A.disposals({ cwd: studio })).length === 0);
  check("studio's run is readable on the laptop", (await A.runs({ cwd: laptop })).some((r) => r.id === 'beadcause_bc-8-20261121T100000000Z'));
  check("the laptop's own chain kept every record, its cl- runs included", g(laptop, ['merge-base', '--is-ancestor', laptopTip, 'refs/beadcause/agentlogs']) === '' && (await A.runs({ cwd: laptop })).some((r) => r.workspace === 'northwind'));
  check('the hub holds no commit of the local chain', tryG(hub, ['cat-file', '-e', laptopTip]) === null);
  check('the check agrees on agentlogs after the round', !(await S.checkCheckout({ dir: laptop, key: 'beadcause', hub, boundary: B })).differ.some((d) => d.rest === 'agentlogs'));

  /* ---- memory and the bus, in two common repos */

  const commonRepo = (n) => {
    const d = path.join(tmp, n);
    fs.mkdirSync(d);
    g(d, ['init', '--quiet', '-b', 'main']);
    return d;
  };
  const lc = commonRepo('laptop-common');
  const sc = commonRepo('studio-common');
  commit(lc, 'refs/beadcause/memory', {
    'worker.json': {
      lesson: { value: 'bc lesson', at: '2026-11-20T00:00:00.000Z', prefix: 'bc' },
      secret: { value: 'CLSECRET-MEM', at: '2026-11-20T00:00:00.000Z', prefix: 'cl' },
      old: { value: 'CLSECRET-UNTAGGED', at: '2026-10-01T00:00:00.000Z' },
    },
    'console.json': { chat: { value: 'CLSECRET-CHAT', at: '2026-11-01T00:00:00.000Z' } },
  });
  commit(sc, 'refs/beadcause/memory', { 'worker.json': { studio: { value: 'studio lesson', at: '2026-11-22T00:00:00.000Z', prefix: 'bc' } } });
  const msg = (seq, at, message, prefix) => ({ 'message.json': { seq, at, from: 'worker', topic: 'proposals', message, ...(prefix ? { prefix } : {}) } });
  commit(lc, 'refs/beadcause/bus/proposals', msg(1, '2026-11-20T01:00:00.000Z', 'bc news', 'bc'));
  commit(lc, 'refs/beadcause/bus/proposals', msg(2, '2026-11-20T02:00:00.000Z', 'CLSECRET-BUS', 'cl'));
  commit(lc, 'refs/beadcause/bus/proposals', msg(3, '2026-11-20T03:00:00.000Z', 'CLSECRET-OLDBUS'));
  commit(lc, 'refs/beadcause/bus/northwind-notes', { 'message.json': { seq: 1, at: '2026-11-20T04:00:00.000Z', from: 'worker', topic: 'northwind-notes', message: 'CLSECRET-TOPIC', prefix: 'bc' } });
  commit(sc, 'refs/beadcause/bus/proposals', msg(1, '2026-11-22T01:00:00.000Z', 'studio news', 'bc'));
  const lcMemTip = g(lc, ['rev-parse', 'refs/beadcause/memory']);

  const csync = (dir) => S.syncCommon({ dir, hub, boundary: B });
  const c1 = await csync(lc);
  check('the laptop common repo syncs', !c1.problem && !c1.errors.length && c1.pushed === 2, JSON.stringify(c1));
  const c2 = await csync(sc);
  check('studio syncs and takes what the laptop sent', !c2.problem && c2.pulled === 2 && c2.pushed === 2, JSON.stringify(c2));
  const c3 = await csync(lc);
  check("the laptop takes studio's", !c3.problem && c3.pulled === 2 && c3.pushed === 0, JSON.stringify(c3));

  const sw = json(sc, 'refs/beadcause/memory:worker.json');
  check("the laptop's bc- memory is readable on studio", sw.lesson?.value === 'bc lesson' && sw.studio?.value === 'studio lesson', JSON.stringify(sw));
  check('no cl- or untagged memory reached studio', !('secret' in sw) && !('old' in sw) && !g(sc, ['ls-tree', '--name-only', 'refs/beadcause/memory']).includes('console.json'));
  const lw = json(lc, 'refs/beadcause/memory:worker.json');
  check("studio's memory reached the laptop, and the laptop kept its own", lw.studio?.value === 'studio lesson' && lw.secret?.value === 'CLSECRET-MEM' && lw.old && show(lc, 'refs/beadcause/memory:console.json') !== null);
  check("the laptop's memory chain was appended to, never rewritten", g(lc, ['merge-base', '--is-ancestor', lcMemTip, 'refs/beadcause/memory']) === '');

  const busOf = (dir, topic) => g(dir, ['log', '--reverse', '--format=%H', `refs/beadcause/bus/${topic}`]).split('\n').map((c) => json(dir, `${c}:message.json`));
  const sb = busOf(sc, 'proposals');
  check("the laptop's bc- message is on studio's topic, numbered after studio's own", sb.length === 2 && sb[1].message === 'bc news' && sb[1].seq === 2 && sb[1].at === '2026-11-20T01:00:00.000Z', JSON.stringify(sb));
  check("studio's message is on the laptop's topic", busOf(lc, 'proposals').some((m) => m.message === 'studio news' && m.seq === 4));
  check('a topic named for the cl- workspace stayed home', !refs(sc).some((r) => /northwind/.test(r)) && !refs(hub).some((r) => /northwind/.test(r)));

  // Newest wins, per key, both ways.
  commit(sc, 'refs/beadcause/memory', { 'worker.json': { ...sw, lesson: { value: 'bc lesson, revised on studio', at: '2026-11-25T00:00:00.000Z', prefix: 'bc' } } });
  await csync(sc);
  await csync(lc);
  check('a newer write on the other host wins', json(lc, 'refs/beadcause/memory:worker.json').lesson.value === 'bc lesson, revised on studio');

  const v1 = await S.checkCommon({ dir: lc, hub, boundary: B });
  const v2 = await S.checkCommon({ dir: sc, hub, boundary: B });
  check('the check agrees on memory and the bus after the round', !v1.differ.length && !v2.differ.length && v1.same >= 2, JSON.stringify([v1.differ, v2.differ]));
  commit(lc, 'refs/beadcause/bus/proposals', msg(9, '2026-11-26T00:00:00.000Z', 'unsynced bc', 'bc'));
  check('… and names a topic with a message not yet synced', (await S.checkCommon({ dir: lc, hub, boundary: B })).differ.some((d) => d.rest === 'bus/proposals' && d.toHub === 1));

  const text = hubText();
  check('no object of any cl- or untagged record is on the hub', !SECRET.test(text), (text.match(/.{0,40}CLSECRET.{0,40}/) || [''])[0]);
  check('the hub holds no commit of a local memory chain', tryG(hub, ['cat-file', '-e', lcMemTip]) === null);
  check('the common chains sit under their own namespace on the hub', refs(hub).includes('refs/storeshared/memory') && refs(hub).includes('refs/storeshared/bus/proposals'));
}

assert.ok(ran > 0);

/* --------------------------------------------------------------------- done */

await cleanupTmp(tmp);
console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n${ran} passed\n`);
process.exit(failures ? 1 : 0);
