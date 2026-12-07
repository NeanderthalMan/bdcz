#!/usr/bin/env node
//
// b7e-preview — serve a checkout on a standby daemon that stays up and stops itself
// (bc-lca3m.11).
//
//   npm test
//   node test/b7epreview.mjs
//
// The argv rules are pure and checked directly. The command itself is spawned for real,
// against a fake checkout whose `bin/beadcause.js` is a small loopback server with the
// one behaviour that matters here copied from the real one: it refuses `/internal/state`
// without the token, and it exits when nothing has touched it for a while — the orphan
// guard, shrunk from 60s to under a second so the suite can wait it out. If the keeper's
// keepalive did not work, that backend would be gone long before its expiry; if the
// expiry did not work, it would still be up afterwards.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-preview');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-b7epreview-'));
const configDir = path.join(tmp, 'config');
fs.mkdirSync(configDir, { recursive: true });
const TOKEN = 'preview-test-token';
fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ token: TOKEN }));
process.env.BEADCAUSE_CONFIG_DIR = configDir;

const { parsePreviewArgs, previewRoot, DEFAULT_MINUTES, MAX_MINUTES, pageUrl } = await import('../lib/preview.js');

let failures = 0;
const ok = (name) => console.log(`  \x1b[32m✓\x1b[0m ${name}`);
const bad = (name, detail) => {
  failures += 1;
  console.log(`  \x1b[31m✗\x1b[0m ${name}`);
  if (detail) console.log(`      ${detail}`);
};
const check = async (name, fn) => {
  try {
    await fn();
    ok(name);
  } catch (err) {
    bad(name, err.message);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

console.log('\nreading argv\n');

await check('no arguments is the default duration, detached', () => {
  const o = parsePreviewArgs([]);
  assert.equal(o.minutes, DEFAULT_MINUTES);
  assert.equal(o.foreground, false);
  assert.equal(o.port, null);
});
await check('a bare number is the minutes; --minutes says the same thing', () => {
  assert.equal(parsePreviewArgs(['45']).minutes, 45);
  assert.equal(parsePreviewArgs(['--minutes', '2.5']).minutes, 2.5);
});
await check('zero, negative, non-numeric and over-the-cap minutes are refused', () => {
  for (const bad of ['0', '-3', 'soon', String(MAX_MINUTES + 1)]) {
    assert.throws(() => parsePreviewArgs([bad]), undefined, bad);
  }
});
await check('two durations are refused rather than one silently winning', () => {
  assert.throws(() => parsePreviewArgs(['10', '20']), /one duration only/);
});
await check('--port must be a port, and an unknown flag is refused', () => {
  assert.equal(parsePreviewArgs(['--port', '4400']).port, 4400);
  assert.throws(() => parsePreviewArgs(['--port', 'x']), /--port/);
  assert.throws(() => parsePreviewArgs(['--bogus']), /unknown flag/);
});
await check('the page URL carries the token, encoded', () => {
  assert.equal(pageUrl(4400, 'a/b'), 'http://127.0.0.1:4400/?t=a%2Fb');
});

console.log('\nwhich checkout it serves\n');

// The fake checkout: a git repo with a bin/beadcause.js that behaves like a standby
// backend in the two ways this tool depends on.
const fake = path.join(tmp, 'checkout');
fs.mkdirSync(path.join(fake, 'bin'), { recursive: true });
spawnSync('git', ['init', '-q', fake]);
const hits = path.join(tmp, 'hits.log');
fs.writeFileSync(
  path.join(fake, 'bin', 'beadcause.js'),
  `import http from 'node:http';
import fs from 'node:fs';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const standby = process.argv.includes('--standby');
let last = Date.now();
http.createServer((req, res) => {
  if (req.url.startsWith('/internal/state')) {
    if (req.headers['x-beadcause-token'] !== ${JSON.stringify(TOKEN)}) { res.writeHead(403); return res.end(); }
    last = Date.now();
    fs.appendFileSync(${JSON.stringify(hits)}, process.pid + '\\n');
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ role: standby ? 'standby' : 'active', build: 'fake', pid: process.pid }));
  }
  res.writeHead(200); res.end('page');
}).listen(port, '127.0.0.1');
// The orphan guard, shrunk: silence for 900ms and it leaves.
setInterval(() => { if (Date.now() - last > 900) process.exit(0); }, 100);
`
);

await check('cwd inside the checkout resolves to its top level', () => {
  fs.mkdirSync(path.join(fake, 'lib'), { recursive: true });
  const { root, entry } = previewRoot(path.join(fake, 'lib'));
  assert.equal(fs.realpathSync(root), fs.realpathSync(fake));
  assert.equal(path.basename(entry), 'beadcause.js');
});
await check('a directory with no bin/beadcause.js is refused', () => {
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty);
  assert.throws(() => previewRoot(tmp, empty), /no bin\/beadcause\.js/);
});

console.log('\nthe command, for real\n');

const env = { ...process.env, BEADCAUSE_CONFIG_DIR: configDir, BEADCAUSE_PREVIEW_KEEPALIVE_MS: '200' };
const run = (args, opts = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd: fake, env, encoding: 'utf8', timeout: 60000, ...opts });

await check('--help exits 0 with the usage', () => {
  const r = run(['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /usage: b7e-preview/);
});
await check('bad usage exits 2', () => {
  const r = run(['nope']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /minutes must be a positive number/);
});
await check('outside any checkout exits 2', () => {
  const r = run([], { cwd: tmp });
  assert.equal(r.status, 2, r.stdout + r.stderr);
});

// 0.06 min = 3.6s: long enough that a backend with no keepalive (900ms) would be long gone.
let keeperPid = null;
let port = null;
await check('detached: prints the URL and the keeper pid, and returns once the backend answers', () => {
  const r = run(['0.06']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const m = r.stdout.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?t=([^\s]+)/);
  assert.ok(m, r.stdout);
  port = Number(m[1]);
  assert.equal(m[2], TOKEN);
  assert.match(r.stdout, /role standby/);
  keeperPid = Number(r.stdout.match(/pid (\d+)/)[1]);
  assert.ok(alive(keeperPid), 'keeper should be running');
});

await check('the keepalive holds it past its own orphan window', async () => {
  await sleep(2500);
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  const n = fs.readFileSync(hits, 'utf8').trim().split('\n').length;
  assert.ok(n >= 5, `expected several authenticated touches, saw ${n}`);
});

await check('and it stops itself when the time is up, keeper and backend both', async () => {
  for (let i = 0; i < 60 && alive(keeperPid); i += 1) await sleep(200);
  assert.equal(alive(keeperPid), false, 'keeper still running after expiry');
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`), undefined, 'backend still answering');
  const log = fs.readFileSync(path.join(os.tmpdir(), `b7e-preview-${port}.log`), 'utf8');
  assert.match(log, /stopping the preview on :\d+ \(expired\)/);
});

await check('kill <keeper pid> stops it early', async () => {
  fs.writeFileSync(hits, '');
  const r = run(['5']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pid = Number(r.stdout.match(/pid (\d+)/)[1]);
  const p = Number(r.stdout.match(/127\.0\.0\.1:(\d+)/)[1]);
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 50 && alive(pid); i += 1) await sleep(100);
  assert.equal(alive(pid), false);
  await assert.rejects(fetch(`http://127.0.0.1:${p}/`));
  fs.rmSync(path.join(os.tmpdir(), `b7e-preview-${p}.log`), { force: true });
});

if (port) fs.rmSync(path.join(os.tmpdir(), `b7e-preview-${port}.log`), { force: true });
await cleanupTmp(tmp);

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
