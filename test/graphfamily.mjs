#!/usr/bin/env node
/**
 * A bead's graph is its family, picked out of the cached workspace graph — bc-1kwl.40.
 *
 *     npm test
 *     node test/graphfamily.mjs
 *
 * `GET /api/graph?id=` used to run its own `bd graph --html <id>` — uncached, 66-68s on
 * a warm daemon on 2026-11-29 — and drew the bead's whole connected cluster. Now it
 * selects, out of the `graph:<workspace>` value lib/graph.js already keeps, exactly:
 * the bead, its parent, its siblings, its children and the beads it depends on, each
 * tagged with a `role`, plus the links between them.
 *
 * Two halves. `familyGraph` is pure and is checked on a hand-built graph; then the route
 * is driven over real HTTP against `createApp` with a `bd` that counts its calls, for the
 * acceptance that matters most: **no `bd` call when the workspace graph is cached**, and
 * a 400 for the id-less form this bead removed.
 *
 * No tracker, and nothing here opens a window.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers/net.mjs';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-graphfamily-'));
// Before the first import of anything under lib/: CONFIG_DIR resolves once, at load.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

let failures = 0;
let ran = 0;
const check = async (name, fn) => {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${err.message}`);
  }
};

const { familyGraph, FAMILY_ROLES, enrichGraph } = await import(LIB('graph.js'));

/*
 * The fixture, drawn the way bd writes links — `parent-child` runs parent → child, and
 * a `blocks` link runs blocker → blocked (the blocked bead is the one that depends):
 *
 *            E (epic)                 X (unrelated epic)
 *        /   |   \    \                 |
 *       A    S1   S2   S3               Y
 *      / \
 *     C1  C2
 *
 *   D  blocks A        (a dependency from outside the family)
 *   S1 blocks A        (a sibling A also depends on)
 *   A  blocks S2       (A is S2's dependency, not the other way round)
 *   S2 blocks S3       (a link between two siblings)
 *   R  relates-to A    (a see-also: not a dependency)
 *   C1 blocks Y        (reaches outside the family)
 *   Z  is a lone bead with nothing at all.
 */
const node = (id, extra = {}) => ({ id, title: id, status: 'open', priority: 2, type: 'task', layer: 0, ...extra });
const pc = (source, target) => ({ source, target, type: 'parent-child' });
const blocks = (source, target) => ({ source, target, type: 'blocks' });
const GRAPH = {
  nodes: ['E', 'A', 'S1', 'S2', 'S3', 'C1', 'C2', 'D', 'R', 'X', 'Y', 'Z'].map((id) => node(id)),
  links: [
    pc('E', 'A'),
    pc('E', 'S1'),
    pc('E', 'S2'),
    pc('E', 'S3'),
    pc('A', 'C1'),
    pc('A', 'C2'),
    pc('X', 'Y'),
    blocks('D', 'A'),
    blocks('S1', 'A'),
    blocks('A', 'S2'),
    blocks('S2', 'S3'),
    { source: 'R', target: 'A', type: 'relates-to' },
    blocks('C1', 'Y'),
  ],
  empty: false,
};
const roles = (g) => Object.fromEntries(g.nodes.map((n) => [n.id, n.role]));
const linkKeys = (g) => g.links.map((l) => `${l.source}>${l.target}:${l.type}`).sort();

console.log('\nfamilyGraph — the selection\n');

await check('the family is exactly self, parent, siblings, children and dependencies, each with its role', () => {
  assert.deepEqual(roles(familyGraph(GRAPH, 'A')), {
    A: 'self',
    E: 'parent',
    S1: 'sibling',
    S2: 'sibling',
    S3: 'sibling',
    C1: 'child',
    C2: 'child',
    D: 'dependency',
  });
});

await check('a see-also is not a dependency, and the unrelated cluster stays out', () => {
  const ids = familyGraph(GRAPH, 'A').nodes.map((n) => n.id);
  for (const out of ['R', 'X', 'Y', 'Z']) assert.ok(!ids.includes(out), `${out} should not be in A's family`);
});

await check('a sibling it also depends on keeps the sibling role — the blocks link still says the rest', () => {
  const g = familyGraph(GRAPH, 'A');
  assert.equal(roles(g).S1, 'sibling');
  assert.ok(linkKeys(g).includes('S1>A:blocks'));
});

await check('the links are every link with both ends in the family, and no other', () => {
  assert.deepEqual(
    linkKeys(familyGraph(GRAPH, 'A')),
    [
      'A>C1:parent-child',
      'A>C2:parent-child',
      'A>S2:blocks',
      'D>A:blocks',
      'E>A:parent-child',
      'E>S1:parent-child',
      'E>S2:parent-child',
      'E>S3:parent-child',
      'S1>A:blocks',
      'S2>S3:blocks',
    ].sort()
  );
});

await check('nodes come back in role order, self first', () => {
  const order = familyGraph(GRAPH, 'A').nodes.map((n) => FAMILY_ROLES.indexOf(n.role));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.equal(familyGraph(GRAPH, 'A').nodes[0].id, 'A');
});

await check('a bead with no parent returns itself, its children and its dependencies — no siblings', () => {
  assert.deepEqual(roles(familyGraph(GRAPH, 'E')), { E: 'self', A: 'child', S1: 'child', S2: 'child', S3: 'child' });
});

await check('a bead it blocks is not its dependency', () => {
  // S2 depends on A (A blocks S2); from A's side S2 is a sibling, never a dependency of A.
  assert.equal(roles(familyGraph(GRAPH, 'S2')).A, 'sibling');
  assert.deepEqual(
    Object.entries(roles(familyGraph(GRAPH, 'S3'))).filter(([, r]) => r === 'dependency'),
    [],
    'S2 blocks S3, but S2 is already S3\'s sibling'
  );
});

await check('a lone bead is a family of one', () => {
  const g = familyGraph(GRAPH, 'Z');
  assert.deepEqual(roles(g), { Z: 'self' });
  assert.deepEqual(g.links, []);
  assert.equal(g.empty, false);
});

await check('a bead the graph does not hold (closed, or no such bead) is null', () => {
  assert.equal(familyGraph(GRAPH, 'bc-gone'), null);
  assert.equal(familyGraph({ nodes: [], links: [], empty: true }, 'A'), null);
});

await check('every node keeps the fields enrichGraph gave it — the counts are the whole workspace\'s', () => {
  const whole = enrichGraph(GRAPH, [], { since: new Date().toISOString() });
  const g = familyGraph(whole, 'A');
  const c1 = g.nodes.find((n) => n.id === 'C1');
  // C1 holds up Y, which is not in A's family — the count must still see it.
  assert.equal(c1.blocks, 1, 'blocks must be counted on the whole graph, before it is narrowed');
  assert.ok(!g.links.some((l) => l.target === 'Y'), 'while the link itself stays out');
  for (const k of ['actor', 'created_at', 'updated_at', 'started_at', 'waits', 'moved', 'phase']) {
    assert.ok(k in c1, `lost ${k}`);
  }
});

await check('it does not mutate the graph it was handed', () => {
  const before = JSON.stringify(GRAPH);
  familyGraph(GRAPH, 'A');
  assert.equal(JSON.stringify(GRAPH), before);
});

/* -------------------------------------------------------------------- the route */

console.log('\nGET /api/graph — served from the kept workspace graph\n');

const ws = path.join(tmp, 'ws');
fs.mkdirSync(path.join(ws, '.beads'), { recursive: true });
// Never spawned on the route path — `graphHtml` and `listStatus` are substituted below.
const FAKE = path.join(tmp, 'bd');
fs.writeFileSync(FAKE, "#!/usr/bin/env node\nprocess.stdout.write('[]');\n", { mode: 0o755 });

const cfg = {
  port: 0,
  host: '127.0.0.1',
  baseUrl: 'http://127.0.0.1',
  token: 'graphfamily-token',
  actor: 'beadcause-test',
  bdBin: FAKE,
  workspaces: [{ name: 'demo', dir: ws }],
  openSessions: false,
  autoDispatch: false,
  claudeSessions: false,
  pollSeconds: 3600,
  terminal: false,
  ntfy: { enabled: false },
  advocates: { enabled: false, workspaces: [] },
};

const { createApp, listen } = await import(LIB('server.js'));
const cache = await import(LIB('cache.js'));
const app = createApp(cfg);
const servers = listen(cfg, app.handler);
const port = await boundPort(servers);

const get = (pathname) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method: 'GET', headers: { 'x-beadcause-token': cfg.token } },
      (res) => {
        let out = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (out += c));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: out, json: JSON.parse(out || '{}') })
        );
      }
    );
    req.on('error', reject);
    req.end();
  });

// Real bead ids, because the route checks them against BEAD_ID_RE.
const RID = (x) => `bc-${x.toLowerCase()}`;
const HTML = `<script>const nodes = ${JSON.stringify(GRAPH.nodes.map((n) => ({ ...n, id: RID(n.id) })))};\nconst links = ${JSON.stringify(
  GRAPH.links.map((l) => ({ ...l, source: RID(l.source), target: RID(l.target) }))
)};</script>`;
const calls = { graphHtml: [], listStatus: 0, other: 0 };
app.bd.graphHtml = async (w, id) => {
  calls.graphHtml.push(id);
  return HTML;
};
app.bd.listStatus = async () => {
  calls.listStatus += 1;
  return [{ id: RID('A'), updated_at: '2026-11-29T00:00:00Z', created_at: '2026-11-01T00:00:00Z' }];
};
cache.clear();

await check('the first read fills the workspace key with one whole-workspace sweep — never a per-bead bd graph', async () => {
  const r = await get(`/api/graph?workspace=demo&id=${RID('A')}`);
  assert.equal(r.status, 200, r.body.slice(0, 200));
  assert.deepEqual(calls.graphHtml, [null], 'the only bd graph asked for must be the --all one');
});

await check('a read while the graph is kept makes no bd call at all', async () => {
  const before = JSON.stringify(calls);
  for (const id of ['A', 'E', 'S2', 'Z']) {
    const r = await get(`/api/graph?workspace=demo&id=${RID(id)}`);
    assert.equal(r.status, 200);
  }
  assert.equal(JSON.stringify(calls), before, 'a kept graph must answer every bead without spawning bd');
});

await check('the answer is the family, with roles, and keeps the enrichment and the dates', async () => {
  const r = await get(`/api/graph?workspace=demo&id=${RID('A')}`);
  assert.deepEqual(
    Object.fromEntries(r.json.nodes.map((n) => [n.id, n.role])),
    Object.fromEntries(Object.entries(roles(familyGraph(GRAPH, 'A'))).map(([k, v]) => [RID(k), v]))
  );
  const a = r.json.nodes.find((n) => n.id === RID('A'));
  assert.equal(a.updated_at, '2026-11-29T00:00:00Z', 'the list row was not folded on');
  assert.ok(r.json.since && r.json.sinceKind && r.json.now, 'since/sinceKind/now are gone');
  assert.equal(r.json.focus, RID('A'));
});

await check('and says how old it is on the kept header, now that it is served from a kept value', async () => {
  const r = await get(`/api/graph?workspace=demo&id=${RID('A')}`);
  assert.ok(/fresh|stale/.test(String(r.headers['x-beadcause-kept'] || '')), JSON.stringify(r.headers));
});

await check('a bead the kept graph does not hold answers 200 with a sentence, still without a bd call', async () => {
  const before = JSON.stringify(calls);
  const r = await get('/api/graph?workspace=demo&id=bc-closed1');
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.nodes, r.json.links], [[], []]);
  assert.ok(/bc-closed1/.test(String(r.json.unavailable || '')), `unavailable was ${JSON.stringify(r.json.unavailable)}`);
  assert.equal(JSON.stringify(calls), before);
});

await check('with no id the route is a 400, not a workspace graph', async () => {
  const before = JSON.stringify(calls);
  const r = await get('/api/graph?workspace=demo');
  assert.equal(r.status, 400, r.body.slice(0, 200));
  assert.ok(!('nodes' in r.json), 'a 400 must not carry a graph');
  assert.equal(JSON.stringify(calls), before, 'and it must not sweep the workspace to say so');
});

await check('a malformed id is still a 400', async () => {
  const r = await get('/api/graph?workspace=demo&id=not%20an%20id');
  assert.equal(r.status, 400);
});

await check('refresh=1 still pays for a fresh sweep, of the whole workspace', async () => {
  const n = calls.graphHtml.length;
  const r = await get(`/api/graph?workspace=demo&id=${RID('A')}&refresh=1`);
  assert.equal(r.status, 200);
  assert.deepEqual(calls.graphHtml.slice(n), [null]);
});

for (const s of servers) s.close();
cleanupTmp(tmp);

console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n\x1b[32mall ${ran} ok\x1b[0m\n`);
process.exit(failures ? 1 : 0);
