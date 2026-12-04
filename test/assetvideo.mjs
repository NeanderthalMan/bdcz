#!/usr/bin/env node
//
// A card can carry video — a watching decision has an exhibit (bc-iebag).
//
//     node test/assetvideo.mjs
//
// Before this, /api/asset answered 415 on .mp4, so agents wrote "the card cannot play
// video" and pointed at a path on studio, or shipped a silent GIF preview instead. The
// audio half of the same problem is test/assetaudio.mjs; Range is already on the route and
// tested there. What this holds:
//
// 1. **Every extension the card plays as a film, /api/asset serves with a real video type —
//    and the reverse.** `VIDEO_EXT_RE` (lib/decision.js) and `VIDEO_EXT` (lib/server.js).
// 2. **A film reaches the card as `video` however it was written** — `video:`, `docs:` or
//    `images:` — and never as a reader-tab link or an <img>.
// 3. **The card and the reader tab draw a <video>.**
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
const PUBLIC = (f) => path.join(HERE, '..', 'public', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-assetvideo-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { parseDecision, VIDEO_EXT_RE, AUDIO_EXT_RE } = await import(LIB('decision.js'));
const { createApp, listen } = await import(LIB('server.js'));
const exhibit = await import(LIB('exhibit.js'));

let failures = 0;
let ran = 0;
const run = async (fn, label) => {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${label}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${label}\n       ${String(err.message).split('\n').join('\n       ')}`);
  }
};

/* ------------------------------------------------- what a card writes → what it draws */

const block = (yaml) => parseDecision('Context.\n\n```decision\nquestion: Which cut?\n' + yaml + '```\n').decision;

await run(() => {
  const d = block('video:\n  - label: Shot 15, still water\n    path: /cuts/f15.mp4\n  - /cuts/f16.webm\n');
  assert.deepEqual(d.video, [
    { label: 'Shot 15, still water', path: '/cuts/f15.mp4' },
    { label: 'f16.webm', path: '/cuts/f16.webm' },
  ]);
}, 'a `video:` list keeps its labels, and a bare path is labelled by its file name');

await run(() => {
  const d = block('docs:\n  - /notes/spec.md\n  - /cuts/a.MOV\nimages:\n  - /stills/a.png\n  - /cuts/b.mp4\n');
  assert.deepEqual(d.docs.map((x) => x.path), ['/notes/spec.md'], 'the document stays a reader-tab link');
  assert.deepEqual(d.images, ['/stills/a.png'], 'the still stays an <img>');
  assert.deepEqual(d.video.map((x) => x.path), ['/cuts/a.MOV', '/cuts/b.mp4'], 'both films become players');
  assert.deepEqual(d.audio, []);
}, 'a film named under `docs:` or `images:` is sorted out of it into the players');

await run(() => {
  assert.deepEqual(block('docs:\n  - /notes/spec.md\n').video, []);
}, 'a card with no films has an empty list, not a missing key');

await run(() => {
  for (const ext of ['mp4', 'm4v', 'webm', 'mov']) {
    assert.ok(VIDEO_EXT_RE.test(`x.${ext}`), ext);
    assert.ok(!AUDIO_EXT_RE.test(`x.${ext}`), `${ext} is not also a sound`);
  }
  assert.ok(!VIDEO_EXT_RE.test('/x/cut.mp4.md'));
}, 'the sorter matches by the end of the name, and no extension is both a sound and a film');

await run(() => {
  const app = fs.readFileSync(PUBLIC('app.js'), 'utf8');
  assert.match(app, /d\?\.video\?\.length/);
  assert.match(app, /<video controls playsinline preload="metadata"/);
  const doc = fs.readFileSync(PUBLIC('doc.js'), 'utf8');
  assert.match(doc, /<video controls playsinline/);
}, 'the card and the reader tab draw a native, inline player');

await run(() => {
  assert.equal(exhibit.refusalFor('images', '/home/x/cut.mp4'), null);
}, 'the exhibit gate does not call a film under images: unservable or not-an-image');

/* ------------------------------------------------------------- the live daemon */

const assets = path.join(fs.realpathSync(tmp), 'assets');
fs.mkdirSync(assets, { recursive: true });
const BYTES = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
const film = (name) => {
  const p = path.join(assets, name);
  fs.writeFileSync(p, BYTES);
  return p;
};

const cfg = {
  port: 0,
  host: '127.0.0.1',
  baseUrl: 'http://127.0.0.1',
  token: 'assetvideo-test-token',
  actor: 'beadcause-test',
  me: ['you@gmail.com'],
  workspaces: [{ name: 'beadcause', dir: path.join(tmp, 'beadcause', '.beads') }],
  assetRoots: [assets],
  openSessions: false,
  autoDispatch: false,
  claudeSessions: false,
  pollSeconds: 3600,
  terminal: false,
  ntfy: { enabled: false },
  advocates: { enabled: false, workspaces: [] },
};

const app = createApp(cfg);
const servers = listen(cfg, app.handler);
const port = await boundPort(servers);

const get = (file, headers = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: `/api/asset?p=${encodeURIComponent(file)}`, headers: { 'x-beadcause-token': cfg.token, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }
    );
    req.on('error', reject);
    req.end();
  });

const EXPECTED_TYPE = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };

await run(async () => {
  for (const [ext, type] of Object.entries(EXPECTED_TYPE)) {
    const res = await get(film(`cut.${ext}`));
    assert.equal(res.status, 200, `.${ext} is served`);
    assert.equal(res.headers['content-type'], type);
    assert.deepEqual(res.body, BYTES);
  }
}, '/api/asset serves every video type with a real content type, where it answered 415 before');

await run(async () => {
  for (const ext of ['mp4', 'm4v', 'webm', 'mov', 'avi', 'mkv', 'flv', 'wmv']) {
    const res = await get(film(`probe.${ext}`));
    const playable = VIDEO_EXT_RE.test(`probe.${ext}`);
    assert.equal(res.status === 200, playable, `.${ext}: served=${res.status === 200}, card plays=${playable}`);
    if (!playable) assert.equal(res.status, 415);
  }
}, 'what the card sorts into a film player and what /api/asset serves as video are the same set');

await run(async () => {
  const part = await get(film('range.mp4'), { range: 'bytes=0-1' });
  assert.equal(part.status, 206, 'the Safari opener probe is answered as a range');
  assert.equal(part.headers['content-range'], 'bytes 0-1/256');
}, 'a film is served by range, which iOS needs before it will start a <video>');

servers.forEach((s) => s.close());
app.stop?.();
cleanupTmp(tmp);

console.log(`\n${failures ? `${failures}/${ran} failed` : `${ran} checks passed`}`);
process.exit(failures ? 1 : 0);
