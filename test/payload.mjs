#!/usr/bin/env node
/**
 * lib/payload.js and bin/b7e-payload — a route a page's scripts start fetching shows up
 * in the list, and the routes the two hardest pages need are built in the shape they draw.
 *
 *     node test/payload.mjs
 *
 * bc-ip8t0.80. The command exists because four sessions worked out a page's API state by
 * hand and each got it wrong at least once: the settings card is on the shell's `config`
 * view, its script (`config.js`) is injected by public/panelazy.js rather than named in
 * index.html, and it draws a placeholder unless `/api/spaces` carries a `filter` naming
 * the very space `/api/space` describes. So the checks are those failure modes, each
 * against a fabricated tree first (so the route a test adds is one nothing else names)
 * and then against the real one:
 *
 * - a fetch added to a page's script is listed, and one added to a module that script
 *   imports is too — the acceptance's "a route added to a page's fetch calls shows up";
 * - a route named only in a comment is not, because every header here names routes;
 * - a view hop reaches the lazily injected pane script, and the plain page does not;
 * - `/api/bead/${id}` is a family, `unknown`, and kept out of the payload;
 * - write-only routes are listed and left out; routes the server lacks are `unknown`;
 * - `/api/spaces`' filter names the same space `/api/space` describes, from the real
 *   lib/spaces.js against a fabricated config.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';
import { pageRoutes, buildPayload, stripComments, chooseSpace, resolvePage } from '../lib/payload.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const CMD = path.join(ROOT, 'bin', 'b7e-payload');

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
const attempt = async (name, fn) => {
  try {
    await fn();
    ok(name);
  } catch (err) {
    bad(name, String(err?.message || err).split('\n').slice(0, 6).join('\n      '));
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-payload-'));
const tree = path.join(tmp, 'tree');
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
  fs.writeFileSync(path.join(tree, rel), text);
};

write(
  'lib/server.js',
  `function serveStatic(urlPath) {
  if (urlPath === '/thing' || urlPath === '/things') urlPath = '/thing.html';
  if (urlPath === '/settings') {
    return redirect(res, viewHop('config', url));
  }
}
async function handle(req, res, p) {
  if (p === '/api/a' && req.method === 'GET') return 1;
  if (p === '/api/b' && req.method === 'GET') return 1;
  if (p === '/api/c' && req.method === 'GET') return 1;
  if (p === '/api/w' && req.method === 'POST') return 1;
  if (req.method === 'GET' && p === '/api/pane') return 1;
}
`
);
write('public/thing.html', `<html><body><script src="/thing.js"></script><script>fetch('/api/c')</script></body></html>`);
write(
  'public/thing.js',
  `// fetch('/api/commented') is not a fetch
/* nor is \`/api/blocked\` */
import { helper } from './helper.js';
const url = 'http://example.com//not-a-comment';
fetch('/api/a');
fetch(\`/api/bead/\${id}/tree\`);
fetch('/api/w', { method: 'POST' });
fetch('/api/nowhere');
`
);
write('public/helper.js', `export const helper = () => fetch('/api/b?x=1');\n`);
write('public/index.html', `<html><body><script src="/panelazy.js"></script></body></html>`);
write('public/panelazy.js', `const PANES = [\n  ['config', ['/pane.js']],\n  ['history', ['/hist.js']],\n];\n`);
write('public/pane.js', `fetch('/api/pane');\n`);
write('public/hist.js', `fetch('/api/hist');\n`);

/* ------------------------------------------------------------------ the checks */

console.log('finding routes');

const names = (found) => found.routes.map((r) => r.route);

await attempt('a page lists its script, the module that imports, and its inline script', () => {
  const found = pageRoutes(tree, '/things');
  assert.equal(found.file, 'thing.html');
  assert.deepEqual(found.missing, []);
  for (const r of ['/api/a', '/api/b', '/api/c', '/api/w', '/api/nowhere', '/api/bead/*']) assert.ok(names(found).includes(r), `${r} missing from ${names(found)}`);
});

await attempt('a route added to a page script shows up; one added only in a comment does not', () => {
  assert.ok(!names(pageRoutes(tree, '/thing')).includes('/api/added'));
  fs.appendFileSync(path.join(tree, 'public/helper.js'), `// '/api/only-a-comment'\nexport const more = () => fetch('/api/added');\n`);
  const found = names(pageRoutes(tree, '/thing'));
  assert.ok(found.includes('/api/added'), `not listed: ${found}`);
  assert.ok(!found.includes('/api/only-a-comment'));
  assert.ok(!found.includes('/api/commented') && !found.includes('/api/blocked'));
});

await attempt("a view hop reaches the lazily injected pane script, and only that view's", () => {
  const found = pageRoutes(tree, '/settings?p=space');
  assert.equal(found.view, 'config');
  assert.ok(names(found).includes('/api/pane'));
  assert.ok(!names(found).includes('/api/hist'));
  assert.ok(!names(pageRoutes(tree, '/')).includes('/api/pane'), 'the inbox does not load the config pane');
  assert.ok(names(pageRoutes(tree, '/#config')).includes('/api/pane'), 'a hash names the view too');
});

await attempt('comments are blanked without moving a line or eating a string', () => {
  const src = "a // x\n/* y\nz */ '//k' `/*m*/`";
  const out = stripComments(src);
  assert.equal(out.split('\n').length, src.split('\n').length);
  assert.ok(out.includes("'//k'") && out.includes('`/*m*/`') && !out.includes('x') && !out.includes('y'));
});

await attempt('a page that is not a file is said so', () => {
  assert.equal(pageRoutes(tree, '/no-such').html, false);
  assert.equal(resolvePage('/skills', fs.readFileSync(path.join(ROOT, 'lib/server.js'), 'utf8')).file, 'skills.html');
});

console.log('statuses');

await attempt('family and missing routes are unknown, write-only is listed and left out, the rest are {}', async () => {
  const { routes, payload } = await buildPayload(tree, pageRoutes(tree, '/thing'));
  const by = Object.fromEntries(routes.map((r) => [r.route, r]));
  assert.equal(by['/api/bead/*'].status, 'unknown');
  assert.equal(by['/api/nowhere'].status, 'unknown');
  assert.equal(by['/api/w'].status, 'empty-{}');
  assert.ok(!('/api/w' in payload) && !('/api/nowhere' in payload) && !('/api/bead/*' in payload));
  assert.deepEqual(payload['/api/a'], {});
  assert.ok(Object.keys(payload).every((k) => k.startsWith('/api/')), 'every key is one eyeball serves');
});

await attempt('--live copies the daemon, with its token, and falls back when it cannot answer', async () => {
  const asked = [];
  const fakeFetch = async (url, init) => {
    asked.push([url, init.headers['x-beadcause-token']]);
    if (url.includes('/api/b')) return { ok: false, status: 500 };
    return { ok: true, json: async () => ({ from: url }) };
  };
  const { routes, payload } = await buildPayload(tree, pageRoutes(tree, '/thing'), { live: { base: 'http://d', token: 'tk' }, fetch: fakeFetch });
  const by = Object.fromEntries(routes.map((r) => [r.route, r]));
  assert.equal(by['/api/a'].status, 'live');
  assert.deepEqual(payload['/api/a'], { from: 'http://d/api/a' });
  assert.equal(by['/api/b'].status, 'empty-{}');
  assert.match(by['/api/b'].note, /http 500/);
  assert.ok(asked.every(([, t]) => t === 'tk'));
  assert.ok(!asked.some(([u]) => u.includes('/api/w')), 'never sends a write route');
});

console.log('the real tree');

const fakeCfg = {
  workspaces: [
    { name: 'alpha', dir: path.join(tmp, 'alpha') },
    { name: 'beta', dir: path.join(tmp, 'beta') },
  ],
  spaces: [
    { name: 'Home', workspaces: ['alpha'] },
    { name: 'Work', workspaces: ['beta'] },
  ],
};

await attempt('the settings card needs /api/space and /api/spaces, and the skills page /api/skills', () => {
  assert.ok(names(pageRoutes(ROOT, '/settings?p=space')).includes('/api/space'));
  assert.ok(names(pageRoutes(ROOT, '/settings?p=space')).includes('/api/spaces'));
  assert.ok(names(pageRoutes(ROOT, '/skills')).includes('/api/skills'));
  assert.deepEqual(pageRoutes(ROOT, '/settings?p=space').missing, []);
});

await attempt("/api/spaces' filter names the space /api/space describes — the card's precondition", async () => {
  const found = { routes: [{ route: '/api/space', from: [] }, { route: '/api/spaces', from: [] }] };
  const { routes, payload } = await buildPayload(ROOT, found, { cfg: fakeCfg, state: {}, space: 'Work' });
  assert.deepEqual(routes.map((r) => r.status), ['built', 'built'], JSON.stringify(routes));
  assert.equal(payload['/api/spaces'].filter.space, 'Work');
  assert.equal(payload['/api/space'].space, 'Work');
  assert.ok(Array.isArray(payload['/api/spaces'].spaces) && payload['/api/spaces'].spaces.some((s) => s.name === 'Work'));
});

await attempt('a space nobody configured fails its builder loudly and answers {}', async () => {
  const found = { routes: [{ route: '/api/space', from: [] }] };
  const { routes, payload } = await buildPayload(ROOT, found, { cfg: fakeCfg, space: 'Nope' });
  assert.equal(routes[0].status, 'empty-{}');
  assert.match(routes[0].note, /no space called Nope/);
  assert.deepEqual(payload['/api/space'], {});
});

await attempt('the space chosen: asked, else saved, else the one holding the repo, else the first', () => {
  assert.equal(chooseSpace(fakeCfg, {}, { space: 'X' }), 'X');
  assert.equal(chooseSpace(fakeCfg, { filter: { space: 'Work' } }), 'Work');
  assert.equal(chooseSpace(fakeCfg, { filter: { space: 'Gone' } }, { workspace: 'beta' }), 'Work');
  assert.equal(chooseSpace(fakeCfg, {}), 'Home');
  assert.equal(chooseSpace({}, {}), '');
});

console.log('the command');

const run = (...args) => spawnSync(process.execPath, [CMD, ...args], { encoding: 'utf8', env: { ...process.env, HOME: tmp } });

{
  const out = path.join(tmp, 'p.json');
  const r = run('/thing', '--dir', tree, '--out', out);
  check('exits 0 on a fabricated tree', r.status === 0, r.stderr + r.stdout);
  check('prints each route with its status', /empty-\{\}\s+\/api\/a\b/.test(r.stdout) && /unknown\s+\/api\/nowhere/.test(r.stdout), r.stdout);
  let p = {};
  try {
    p = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch {}
  check('writes a payload b7e-eyeball can serve', '/api/a' in p && !('/api/w' in p), JSON.stringify(p));
  const j = run('/thing', '--dir', tree, '--json');
  let parsed = null;
  try {
    parsed = JSON.parse(j.stdout);
  } catch {}
  check('--json is one object with the routes', parsed && Array.isArray(parsed.routes) && parsed.file === 'thing.html', j.stdout.slice(0, 300));
  check('a page that serves nothing exits 4', run('/no-such', '--dir', tree).status === 4);
  check('no page is bad usage, exit 2', run('--dir', tree).status === 2);
  check('an unknown flag is bad usage, exit 2', run('/thing', '--nope').status === 2);
}

/* --------------------------------------------------------------------- done */

await cleanupTmp(tmp);
console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
