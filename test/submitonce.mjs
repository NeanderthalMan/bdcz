#!/usr/bin/env node
/**
 * A queued inbox write sent twice is written once — bc-ip8t0.11.
 *
 * public/submitqueue.js keeps every answer the page accepted and the daemon has not
 * acknowledged on the phone, and replays it on the next load. A tab reaped with the
 * write *on the wire* cannot know whether the daemon got it, so the replay can be a
 * second copy of a write that landed. lib/submitonce.js is what stops it: the page
 * sends the nonce it minted on the tap as `x-beadcause-once`, and the daemon answers a
 * nonce it has already seen from the first response, writing nothing.
 *
 * Covered against the real route, through `createApp`, with a fake `bd` that logs:
 *
 * - a replay after the first copy landed writes nothing, and says `replayed`;
 * - a replay arriving while the first is still running waits for it, not races it —
 *   the reload-mid-write case, with `bd` still holding the Dolt lock;
 * - the memory survives a daemon restart, because this daemon restarts on every merge
 *   and a phone may be reopened hours later;
 * - without the header, nothing changes: two posts are two writes;
 * - a nonce that is not the page's shape is ignored rather than trusted.
 *
 * The page half — that a reload with a pending submit replays it with the same nonce —
 * is test/submitqueue.mjs. `npm test`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers/net.mjs';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) return console.log(`  ✓ ${name}`);
  failures += 1;
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-submitonce-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const WS = { name: 'so', dir: path.join(tmp, 'ws') };
fs.mkdirSync(path.join(WS.dir, '.beads'), { recursive: true });

const BIN = path.join(tmp, 'bd');
const LOG = path.join(tmp, 'calls.log');
fs.writeFileSync(
  BIN,
  `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.BD_FAKE_LOG, JSON.stringify(args) + '\\n');
if (args[0] === 'show') {
  process.stdout.write(JSON.stringify([{ id: args[1], issue_type: 'task', status: 'open', comment_count: 2, dependencies: [] }]));
  process.exit(0);
}
// A write that holds the lock a while, so a second copy can arrive mid-write.
const slow = Number(process.env.BD_FAKE_SLOW || 0);
const end = Date.now() + (args[0] === 'comment' ? slow : 0);
while (Date.now() < end) {}
process.stdout.write('[]');
process.exit(0);
`,
  { mode: 0o755 }
);
process.env.BD_FAKE_LOG = LOG;

const calls = () =>
  fs
    .readFileSync(LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const reset = () => fs.writeFileSync(LOG, '');
const comments = () => calls().filter((a) => a[0] === 'comment');

const { createApp, listen } = await import(path.join(HERE, '..', 'lib', 'server.js'));
const cfg = {
  port: 0,
  host: '127.0.0.1',
  token: 'submitonce-test-token',
  workspaces: [WS],
  spaces: [],
  claudeSessions: false,
  openSessions: false,
  advocates: { enabled: false, workspaces: [] },
  ntfy: {},
  bdBin: BIN,
  actor: 'beadcause',
};

const boot = async () => {
  const servers = listen(cfg, createApp(cfg).handler);
  return { servers, port: await boundPort(servers) };
};
const stop = (servers) => Promise.all(servers.map((s) => new Promise((r) => s.close(r))));

// `/api/dismiss` rather than `/api/respond`: it is one of the three guarded routes and
// its whole write is one `bd comment`, so "written once" is one line in the log.
const post = (port, body, once) =>
  fetch(`http://127.0.0.1:${port}/api/dismiss`, {
    method: 'POST',
    headers: {
      'x-beadcause-token': cfg.token,
      'content-type': 'application/json',
      ...(once ? { 'x-beadcause-once': once } : {}),
    },
    body: JSON.stringify(body),
  });

console.log('\nsubmit once — a replayed write is not written twice\n');

let first = await boot();
try {
  /* ------------------------------------------------ the copy that already landed */
  reset();
  const body = { workspace: WS.name, id: 'so-1', reason: 'not this quarter' };
  const a = await post(first.port, body, 'nonce-landed-0001');
  const aBody = await a.json();
  const b = await post(first.port, body, 'nonce-landed-0001');
  const bBody = await b.json();
  check('the first copy is written', a.status === 200 && aBody.dismissed === true, JSON.stringify(aBody));
  check('the replay gets the same answer', b.status === 200 && bBody.dismissed === true, JSON.stringify(bBody));
  check('and is told it was a replay', bBody.replayed === true && !aBody.replayed, JSON.stringify(bBody));
  check('one comment on the thread, not two', comments().length === 1, JSON.stringify(comments()));

  /* ---------------------------------------- a second copy arriving mid-write */
  reset();
  process.env.BD_FAKE_SLOW = '400';
  const both = await Promise.all([
    post(first.port, { workspace: WS.name, id: 'so-2', reason: 'racing' }, 'nonce-racing-0002'),
    new Promise((r) => setTimeout(r, 60)).then(() =>
      post(first.port, { workspace: WS.name, id: 'so-2', reason: 'racing' }, 'nonce-racing-0002')
    ),
  ]);
  delete process.env.BD_FAKE_SLOW;
  const bodies = await Promise.all(both.map((r) => r.json()));
  check('both copies are answered', both.every((r) => r.status === 200), both.map((r) => r.status).join(','));
  check('the one that arrived mid-write waited, and was told so', bodies[1].replayed === true, JSON.stringify(bodies));
  check('still one comment', comments().length === 1, JSON.stringify(comments()));

  /* ------------------------------------------------ no header, no change */
  reset();
  await (await post(first.port, { workspace: WS.name, id: 'so-3', reason: 'twice on purpose' })).json();
  await (await post(first.port, { workspace: WS.name, id: 'so-3', reason: 'twice on purpose' })).json();
  check('without a nonce two posts are two writes, as before', comments().length === 2, JSON.stringify(comments()));

  /* ------------------------------------------------ not the page's shape */
  reset();
  await (await post(first.port, { workspace: WS.name, id: 'so-4', reason: 'odd nonce' }, 'x')).json();
  await (await post(first.port, { workspace: WS.name, id: 'so-4', reason: 'odd nonce' }, 'x')).json();
  check('a nonce too short to be one of ours is ignored, not trusted', comments().length === 2, JSON.stringify(comments()));

  /* ------------------------------ the chat composer's delivery (bc-ip8t0.64) */
  // A message on the wire when the tab died is sent again by the page with the same
  // nonce. The route needs a console to run for real; what matters here is that the
  // guard is in front of it, so the second copy is answered from the first's response
  // and never reaches the handler.
  const msg = (once) =>
    fetch(`http://127.0.0.1:${first.port}/api/console/message`, {
      method: 'POST',
      headers: { 'x-beadcause-token': cfg.token, 'content-type': 'application/json', 'x-beadcause-once': once },
      body: JSON.stringify({ id: 'no-such-chat', text: 'said mid-turn' }),
    });
  const m1 = await msg('nonce-chat-0001');
  const m1b = await m1.json();
  const m2 = await msg('nonce-chat-0001');
  const m2b = await m2.json();
  check('a chat message is guarded by the nonce', m2b.replayed === true && m2.status === m1.status, JSON.stringify([m1b, m2b]));
  check('and the first copy was not marked as a replay', !m1b.replayed, JSON.stringify(m1b));
} finally {
  await stop(first.servers);
}

/* ------------------------------------------------ across a daemon restart */
reset();
const second = await boot();
try {
  const r = await post(second.port, { workspace: WS.name, id: 'so-1', reason: 'not this quarter' }, 'nonce-landed-0001');
  const rb = await r.json();
  check('a replay after a restart is still recognised', rb.replayed === true, JSON.stringify(rb));
  check('and writes nothing', comments().length === 0, JSON.stringify(comments()));
  check(
    'the memory is a file in the config dir',
    fs.existsSync(path.join(process.env.BEADCAUSE_CONFIG_DIR, 'submitonce.json'))
  );
} finally {
  await stop(second.servers);
}

/* ------------------------------------------------ the module on its own */
const { createOnce } = await import(path.join(HERE, '..', 'lib', 'submitonce.js'));
{
  let t = 0;
  const once = createOnce({ now: () => t, ttlMs: 1000, max: 2 });
  const fakeRes = () => {
    const r = { statusCode: 200, writeHead(c) { r.statusCode = c; }, end() {} };
    return r;
  };
  const req = (n) => ({ headers: { 'x-beadcause-once': n } });
  for (const n of ['aaaaaaaa1', 'aaaaaaaa2', 'aaaaaaaa3']) {
    const res = fakeRes();
    await once.guard(req(n), res);
    res.end('{}');
  }
  t = 10;
  await once.guard(req('aaaaaaaa4'), fakeRes());
  check('the memory is capped', once.size() <= 3, `size ${once.size()}`);
  t = 5000;
  await once.guard(req('aaaaaaaa5'), fakeRes());
  check('and forgets past its TTL', once.size() === 1, `size ${once.size()}`);
}

cleanupTmp(tmp);
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
