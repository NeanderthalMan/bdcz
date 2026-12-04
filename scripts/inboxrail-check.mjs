#!/usr/bin/env node
//
// The Inbox's inner rail of efforts, in a real layout. bc-dbecx.
//
//   node scripts/inboxrail-check.mjs [--baseline] [--shots]
//
// `node test/epicgroups.mjs` covers which section shows and what the rail lists. What it
// cannot see is the layout, and every item below is part of that:
//
//   • **the rail is a column on the left**, and the one effort's cards sit beside it, not
//     under it.
//   • **a tall rail must not stretch the cards.** The rail spans every row beside it in a
//     grid, and a spanning item taller than its rows gets its height divided among them.
//     That would open gaps between cards. The rail is a zero-height sticky box for exactly
//     that reason, and here it is measured as the gap between two cards staying the
//     list's own 12px with ten efforts on the rail.
//   • **tapping another effort swaps the cards.**
//   • **at phone width the rail is a strip across the top**, scrolling sideways and not
//     pushing the page wider than the screen.
//
// Real public/*.js and public/style.css in a headless Chrome, against fixtures served from
// this process. Nothing here touches a real bead or needs a daemon.
//
// `--baseline` serves the committed public/; at baseline there is no rail and the rail
// checks must fail.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toQuestion } from '../lib/decision.js';
import { CHROME, launchChrome } from './helpers/chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const DESK = { width: 1280, height: 900, dpr: 1, mobile: false };
const PHONE = { width: 393, height: 852, dpr: 3, mobile: true };
const TOKEN = 'inboxrail-check-token';
const BASELINE = process.argv.includes('--baseline');
const SHOTS = process.argv.includes('--shots');
const SHOT_DIR = path.join(ROOT, '.claude', 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(CHROME)) {
  console.error(`Google Chrome not found at ${CHROME}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(PUBLIC, 'vendor', 'purify.js'))) {
  console.error('public/vendor is missing — run `npm run vendor` first.');
  process.exit(1);
}

/* ---------------------------------------------------------------- fixtures */

const WS = 'demo';

/**
 * Ten efforts and one stray. The first effort holds two questions, so there are two cards
 * to measure the gap between; every other effort holds one. Ten rail entries are far
 * taller than two cards, which is what would stretch them if the rail took up height.
 */
const EPICS = Array.from({ length: 10 }, (_, i) => ({
  workspace: WS,
  id: `bc-e${i}`,
  title: `Effort number ${i}`,
  priority: 2,
}));
const BEADS = [
  { id: 'bc-e0.1', epic: 0 },
  { id: 'bc-e0.2', epic: 0 },
  ...EPICS.slice(1).map((e, i) => ({ id: `${e.id}.1`, epic: i + 1 })),
  { id: 'bc-stray', epic: null },
];
const QUESTIONS = BEADS.map((b) => ({
  ...toQuestion(WS, {
    id: b.id,
    title: `Which way should ${b.id} go?`,
    issue_type: 'task',
    status: 'open',
    priority: 2,
    created_at: '2026-11-01T09:00:00Z',
    updated_at: '2026-11-01T09:00:00Z',
    comment_count: 0,
    dependent_count: 0,
    description: 'Which way should this go?',
  }),
  comments: [],
}));
const ROW_EPICS = Object.fromEntries(BEADS.filter((b) => b.epic !== null).map((b) => [`${WS}/${b.id}`, EPICS[b.epic]]));

/* ------------------------------------------------------------------ server */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
const BASE_FILES = ['/app.js', '/style.css', '/index.html'];
const committed = (p) => {
  try {
    return execFileSync('git', ['show', `HEAD:public${p}`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};

function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const json = (body, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (p === '/api/questions') {
      return json({
        questions: QUESTIONS,
        requests: [],
        consoles: [],
        workspaces: [WS],
        spaces: [],
        scope: 'human',
        rootboard: { roots: [], under: {}, unhomed: {}, owned: false, epics: ROW_EPICS },
        summary: { questions: QUESTIONS.length, sessions: 0, proposals: 0 },
        seq: 1,
      });
    }
    if (p === '/api/poll') {
      const timer = setTimeout(() => json({ events: [], seq: 1 }), 30_000);
      return req.on('close', () => clearTimeout(timer));
    }
    if (p.startsWith('/api/')) return json({});
    const rel = p === '/' ? '/index.html' : p;
    if (BASELINE && BASE_FILES.includes(rel)) {
      const bodyOut = committed(rel);
      if (!bodyOut) return res.writeHead(404).end('no');
      res.writeHead(200, { 'content-type': TYPES[path.extname(rel)] || TYPES['.html'] });
      return res.end(bodyOut);
    }
    const file = path.join(PUBLIC, rel.replace(/^\/+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return res.writeHead(404).end('no');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/* -------------------------------------------------------------------- probes */

const evalJs = async (s, expr) => {
  const r = await s.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails)
    throw new Error(`${r.exceptionDetails.exception?.description || 'eval failed'}\n  in: ${expr.slice(0, 140)}`);
  return r.result.value;
};
const waitFor = async (s, expr, tries = 60, gap = 120) => {
  for (let i = 0; i < tries; i++) {
    if (await evalJs(s, expr)) return true;
    await sleep(gap);
  }
  return false;
};

/** Everything the layout can get wrong, in one round trip. */
const LAYOUT = `(() => {
  const r = (el) => (el ? el.getBoundingClientRect() : null);
  const rail = document.querySelector('#list > .inbox-rail');
  const items = [...document.querySelectorAll('.rail-item')];
  const cards = [...document.querySelectorAll('#list > .card[data-key]')];
  const cb = cards.map(r);
  return {
    rail: !!rail,
    items: items.map((b) => b.dataset.section),
    on: (document.querySelector('.rail-item.on') || {}).dataset?.section || '',
    railRight: items[0] ? Math.round(r(items[0]).right) : null,
    railBottom: items.length ? Math.round(r(items.at(-1)).bottom) : null,
    railTop: items[0] ? Math.round(r(items[0]).top) : null,
    railScrollW: rail ? rail.querySelector('.rail-in').scrollWidth : 0,
    railClientW: rail ? rail.querySelector('.rail-in').clientWidth : 0,
    cards: cards.map((c) => c.dataset.key),
    cardLeft: cb[0] ? Math.round(cb[0].left) : null,
    cardTop: cb[0] ? Math.round(cb[0].top) : null,
    gap: cb[1] ? Math.round(cb[1].top - cb[0].bottom) : null,
    pageWide: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

let shotN = 0;
async function shot(s, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const r = await s.send('Page.captureScreenshot', { format: 'png' });
  const out = path.join(SHOT_DIR, `inboxrail-${String(++shotN).padStart(2, '0')}-${name}.png`);
  fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
  console.log(`    · ${out}`);
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function view(s, base, vp) {
  await s.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.dpr,
    mobile: vp.mobile,
    screenWidth: vp.width,
    screenHeight: vp.height,
  });
  await s.send('Page.navigate', { url: `${base}/?t=${TOKEN}` });
  await sleep(300);
  // A picked section is remembered on the device; every pass starts from none.
  await evalJs(s, `(() => { try { localStorage.removeItem('beadcause.inboxSection'); } catch {} return true; })()`);
  await s.send('Page.reload', {});
  if (!(await waitFor(s, `!!document.querySelector('#list .card[data-key]')`))) throw new Error('the inbox never rendered');
  await sleep(300);
  return evalJs(s, LAYOUT);
}

const server = await serve();
const BASE = `http://127.0.0.1:${server.address().port}`;
const { s, close } = await launchChrome('beadcause-inboxrail-');

try {
  await s.send('Page.enable');
  await s.send('Runtime.enable');
  console.log(`\n${BASELINE ? 'BASELINE (HEAD:public/)' : 'working copy'} · ${BASE}\n`);

  console.log(`desktop ${DESK.width}x${DESK.height}`);
  const d = await view(s, BASE, DESK);
  await shot(s, 'desktop');
  check('the rail lists every effort, then the stray questions', d.items.length === 11 && d.items.at(-1) === 'none', d.items.join(', '));
  check('the first effort is the one showing', d.on === `${WS}/bc-e0`, d.on);
  check('and only its cards are drawn', d.cards.join() === `${WS}/bc-e0.1,${WS}/bc-e0.2`, d.cards.join(', '));
  check('the cards sit to the right of the rail', d.railRight !== null && d.cardLeft > d.railRight, `rail right ${d.railRight}, cards left ${d.cardLeft}`);
  check('a rail taller than the cards does not stretch them apart', d.gap === 12, `gap ${d.gap}px, rail ends ${d.railBottom}`);

  await evalJs(s, `document.querySelector('.rail-item[data-section="${WS}/bc-e3"]').click(), true`);
  await sleep(300);
  const t = await evalJs(s, LAYOUT);
  await shot(s, 'desktop-picked');
  check('tapping another effort swaps the cards for its own', t.cards.join() === `${WS}/bc-e3.1` && t.on === `${WS}/bc-e3`, `${t.on}: ${t.cards.join(', ')}`);

  console.log(`\nphone ${PHONE.width}x${PHONE.height}`);
  const p = await view(s, BASE, PHONE);
  await shot(s, 'phone');
  check('the rail is a strip above the cards', p.rail && p.railBottom !== null && p.cardTop > p.railBottom - 1, `rail ${p.railTop}–${p.railBottom}, cards from ${p.cardTop}`);
  check('that scrolls sideways', p.railScrollW > p.railClientW, `${p.railScrollW} in ${p.railClientW}`);
  check('without making the page wider than the screen', !p.pageWide, '');
} finally {
  close();
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(
  failed.length
    ? `\n${failed.length} of ${results.length} failed${BASELINE ? ' (expected at baseline)' : ''}`
    : `\nall ${results.length} passed`
);
process.exit(failed.length && !BASELINE ? 1 : 0);
