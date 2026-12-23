#!/usr/bin/env node
/**
 * A main checkout that cannot fast-forward raises one card, and the card closes itself
 * (bc-xl7n.319, the non-identical half of bc-i2fse).
 *
 *     node test/ffstuck.mjs
 *
 * Real git, in a temp directory, with a real `origin`: the refusal under test is git's own
 * ("untracked working tree files would be overwritten by merge"), and a fake git would
 * only prove the fake refuses. `bd` is an object that records what it was asked to write.
 * Nothing here touches the network, GitHub, a tracker or any repo of yours.
 *
 * What is asserted, in the order it costs if wrong:
 *
 * 1. **A collision that differs is refused, counted and named.** `landLocally` writes the
 *    record; the paths in it are git's, not the whole untracked list.
 * 2. **One card, not one a tick.** Stuck for three refusals over more than an hour files a
 *    card naming the paths; the next tick, still stuck, files nothing.
 * 3. **The card closes itself when the checkout moves**, and the record is forgotten, so a
 *    later jam gets a fresh card.
 * 4. **A burst is not a card.** Three refusals inside the span file nothing.
 * 5. **Far behind is a card on its own**, whatever the refusal count says.
 * 6. **A lost record does not double the card** — an open one with the same title is adopted.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}\n      ${detail}`);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-ffstuck-'));
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const ORIGIN = path.join(tmp, 'origin.git');
const REPO = path.join(tmp, 'repo');
const OTHER = path.join(tmp, 'other');
git(tmp, 'init', '--quiet', '--bare', '-b', 'main', ORIGIN);
git(tmp, 'clone', '--quiet', ORIGIN, OTHER);
git(OTHER, 'checkout', '--quiet', '-b', 'main');
fs.writeFileSync(path.join(OTHER, 'a.txt'), 'a\n');
git(OTHER, 'add', 'a.txt');
git(OTHER, 'commit', '--quiet', '-m', 'first');
git(OTHER, 'push', '--quiet', 'origin', 'main');
git(tmp, 'clone', '--quiet', ORIGIN, REPO);

/** Push one commit to origin, as a merge on GitHub would. */
const merge = (file, body) => {
  if (file) {
    fs.mkdirSync(path.dirname(path.join(OTHER, file)), { recursive: true });
    fs.writeFileSync(path.join(OTHER, file), body);
    git(OTHER, 'add', file);
  }
  git(OTHER, 'commit', '--quiet', '--allow-empty', '-m', `merge ${file || 'empty'}`);
  git(OTHER, 'push', '--quiet', 'origin', 'main');
};

const { landLocally } = await import(path.join(ROOT, 'lib', 'prboard.js'));
const ff = await import(path.join(ROOT, 'lib', 'ffstuck.js'));

/** A tracker that remembers what it was asked. */
const makeBd = () => {
  const bd = {
    created: [],
    closed: [],
    open: [],
    graph: async () => ({ issues: [], byId: new Map() }),
    create: async (_ws, spec) => {
      const id = `zz-c${bd.created.length + 1}`;
      bd.created.push({ id, ...spec });
      return id;
    },
    close: async (_ws, id, reason) => {
      bd.closed.push({ id, reason });
    },
    listLabel: async () => bd.open,
  };
  return bd;
};
const WS = { name: 'widgets', dir: tmp };
const HOUR = 3600 * 1000;

try {
  console.log('\nlandLocally keeps the record');

  // An untracked file the incoming commit writes, with different bytes: bc-i2fse will not
  // clear it, so git refuses.
  fs.mkdirSync(path.join(REPO, 'renders'), { recursive: true });
  fs.writeFileSync(path.join(REPO, 'renders', 'map.png'), 'mine\n');
  merge('renders/map.png', 'theirs\n');

  const first = await landLocally(REPO, 'main');
  check('a differing collision is refused', first.advanced === false, JSON.stringify(first));
  let rec = await ff.readRecord(REPO);
  check('  — and counted', rec?.refusals === 1, JSON.stringify(rec));
  check('  — naming the path git refused over', JSON.stringify(rec?.paths) === JSON.stringify(['renders/map.png']), JSON.stringify(rec));
  check('  — with landLocally\'s own note', /could not fast-forward/.test(rec?.note || ''), rec?.note);
  check('  — in the git dir, where git never looks', git(REPO, 'status', '--porcelain').split('\n').every((l) => !/beadcause-ff/.test(l)));

  merge('', '');
  await landLocally(REPO, 'main');
  rec = await ff.readRecord(REPO);
  check('a second refusal adds to the run', rec?.refusals === 2 && rec.first <= rec.last, JSON.stringify(rec));

  console.log('\nthe watcher');

  // A burst: three refusals, all inside the span.
  merge('', '');
  await landLocally(REPO, 'main');
  const bd = makeBd();
  let r = await ff.watchFastForward(bd, WS, REPO, { now: Date.now() });
  check('three refusals inside an hour file nothing', r.action === 'quiet' && bd.created.length === 0, JSON.stringify(r));

  // Age the run: the first refusal was hours ago.
  rec = await ff.readRecord(REPO);
  fs.writeFileSync(await ff.recordPath(REPO), JSON.stringify({ ...rec, first: rec.last - 5 * HOUR }));
  r = await ff.watchFastForward(bd, WS, REPO);
  check('three refusals over five hours file a card', r.action === 'filed' && bd.created.length === 1, JSON.stringify(r));
  const card = bd.created[0] || {};
  check('  — a human card', card.labels?.includes('human') && card.labels?.includes('card') && card.labels?.includes(ff.FF_LABEL), JSON.stringify(card.labels));
  check('  — naming the path', /renders\/map\.png/.test(card.body || ''), card.body);
  check('  — and the checkout', (card.title || '').includes(REPO) && (card.body || '').includes(REPO), card.title);
  check('  — with a decision block', /```decision/.test(card.body || ''));

  r = await ff.watchFastForward(bd, WS, REPO);
  check('the next tick, still stuck, files nothing more', r.action === 'held' && bd.created.length === 1, JSON.stringify(r));
  merge('', '');
  await landLocally(REPO, 'main');
  r = await ff.watchFastForward(bd, WS, REPO);
  check('  — nor after another refusal', r.action === 'held' && bd.created.length === 1, JSON.stringify(r));

  // Clear it by hand, as the card asks.
  fs.rmSync(path.join(REPO, 'renders', 'map.png'));
  const moved = await landLocally(REPO, 'main');
  check('once the path is moved, it fast-forwards', moved.advanced === true, JSON.stringify(moved));
  r = await ff.watchFastForward(bd, WS, REPO);
  check('  — and the card closes itself', r.action === 'closed' && bd.closed.length === 1 && bd.closed[0].id === card.id, JSON.stringify(bd.closed));
  check('  — and the record is forgotten', (await ff.readRecord(REPO)) === null);
  r = await ff.watchFastForward(bd, WS, REPO);
  check('  — and the tick after is quiet', r.action === 'quiet' && bd.closed.length === 1, JSON.stringify(r));

  console.log('\nfar behind is a card on its own');

  // Diverge the record from the refusal count: no refusals at all, just a long way behind.
  for (let i = 0; i < 6; i++) merge('', '');
  git(REPO, 'fetch', '--quiet', 'origin', 'main');
  const bd2 = makeBd();
  r = await ff.watchFastForward(bd2, WS, REPO, { behindLimit: 5 });
  check('more commits behind than the limit files a card', r.action === 'filed' && /6 commits behind/.test(r.why), JSON.stringify(r));
  check('  — saying how far', /6 commits behind/.test(bd2.created[0]?.body || ''), bd2.created[0]?.body);
  git(REPO, 'merge', '--quiet', '--ff-only', 'origin/main');
  r = await ff.watchFastForward(bd2, WS, REPO, { behindLimit: 5 });
  check('  — and closes once it catches up, even moved by hand', r.action === 'closed' && bd2.closed.length === 1, JSON.stringify(r));

  console.log('\na lost record does not double the card');

  for (let i = 0; i < 6; i++) merge('', '');
  git(REPO, 'fetch', '--quiet', 'origin', 'main');
  const bd3 = makeBd();
  bd3.open = [{ id: 'zz-old', title: ff.stuckTitle(REPO, 'main'), status: 'open' }];
  r = await ff.watchFastForward(bd3, WS, REPO, { behindLimit: 5 });
  check('an open card with this checkout\'s title is adopted', r.action === 'held' && r.card === 'zz-old' && bd3.created.length === 0, JSON.stringify(r));
  git(REPO, 'merge', '--quiet', '--ff-only', 'origin/main');
  r = await ff.watchFastForward(bd3, WS, REPO, { behindLimit: 5 });
  check('  — and closed like its own', r.action === 'closed' && bd3.closed[0]?.id === 'zz-old', JSON.stringify(bd3.closed));

  console.log('\nwhat is not a refusal');

  check('collisionPaths reads git\'s tab-indented block',
    JSON.stringify(ff.collisionPaths('error: The following untracked working tree files would be overwritten by merge:\n\ta b.txt\n\tc/d.txt\nPlease move or remove them before you merge.\nAborting'))
      === JSON.stringify(['a b.txt', 'c/d.txt']));
  check('a stuckWhy with nothing to say is empty', ff.stuckWhy(null, 0) === '' && ff.stuckWhy(null, null) === '');
  const notGit = path.join(tmp, 'not-a-repo');
  fs.mkdirSync(notGit);
  r = await ff.watchFastForward(makeBd(), WS, notGit);
  check('a directory that is not a checkout is quiet, not an error', r.action === 'quiet', JSON.stringify(r));
} finally {
  await cleanupTmp(tmp);
}

console.log(failures ? `\n${failures} failed` : '\nall ok');
process.exit(failures ? 1 : 0);
