#!/usr/bin/env node
/**
 * A deploy the router poisoned is noticed, retried once, and then said out loud — bc-lca3m.9.
 *
 *     node test/poisonedbuild.mjs
 *
 * `bin/router.js` condemns a build that dies at startup and keeps serving the one before it,
 * healthy and stale. The release sweep now reads the router's state at the end of each pass:
 *
 * 1. **The verdict** is only "poisoned" when the poisoned build is the one on disk *and* an
 *    older one is serving — not an outage (the router shouts about that itself), not a build
 *    the files have already moved past.
 * 2. **One retry per build, ever**, recorded before it is asked for.
 * 3. **A failed retry files one bead**, labelled `human`, naming both builds.
 * 4. **When it clears, the record goes and the bead closes.**
 * 5. **No `router` passed, nothing happens** — every other caller and test is untouched.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-poisoned-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

let failures = 0;
let ran = 0;
const check = async (fn, name) => {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${String(err.message).split('\n')[0]}`);
  }
};

const { LEDGER_PATH, POISON_KEY, loadLedger, poisonVerdict, sweepReleases } = await import(LIB('release.js'));

const snap = (over = {}) => ({
  disk: 'new1',
  poisoned: 'new1',
  serving: true,
  active: { pid: 42, build: 'old0' },
  ...over,
});

const tracker = () => {
  const t = { created: [], closed: [] };
  t.create = async (ws, spec) => {
    t.created.push({ ws: ws.name, ...spec });
    return `bc-p${t.created.length}`;
  };
  t.close = async (ws, id, reason) => {
    t.closed.push({ ws: ws.name, id, reason });
  };
  for (const m of ['listLabel', 'show', 'label', 'update', 'comment']) t[m] = async () => (m === 'listLabel' ? [] : null);
  return t;
};

const routerOf = (states, swapReply = { ok: false, error: 'exited with code 1 before it was healthy' }) => {
  const r = { swaps: 0, workspace: 'beadcause' };
  let i = 0;
  r.state = async () => states[Math.min(i++, states.length - 1)];
  r.swap = async () => {
    r.swaps += 1;
    return swapReply;
  };
  return r;
};

const CFG = { workspaces: [{ name: 'beadcause' }], release: { beads: true } };
const BOARD = { repos: [] };
const forget = () => fs.rmSync(LEDGER_PATH, { force: true });
const sweep = (bd, router, cfg = CFG) => sweepReleases(bd, cfg, BOARD, { deploys: [], now: Date.now(), router });

console.log('\nthe verdict\n');
await check(() => assert.deepEqual(poisonVerdict(snap()), { build: 'new1', serving: 'old0', pid: 42 }), 'disk poisoned, old build serving: stale');
await check(() => assert.equal(poisonVerdict(snap({ poisoned: null })), null), 'nothing poisoned: nothing owed');
await check(() => assert.equal(poisonVerdict(snap({ disk: 'new2' })), null), 'files moved past the poisoned build: the router tries the new one itself');
await check(() => assert.equal(poisonVerdict(snap({ active: null, serving: false })), null), 'nothing serving: an outage, which the router reports itself');
await check(() => assert.equal(poisonVerdict(snap({ active: { pid: 1, build: 'new1' } })), null), 'the disk build is serving after all');
await check(() => assert.equal(poisonVerdict(null), null), 'no router answered');

console.log('\nretry once, then file\n');
forget();
{
  const bd = tracker();
  const r = routerOf([snap()]);
  const out = await sweep(bd, r);
  await check(() => assert.equal(r.swaps, 1), 'the first sight retries the swap');
  await check(() => assert.equal(bd.created.length, 1), 'and the failed retry files one bead');
  const b = bd.created[0] || {};
  await check(() => assert.ok(b.title.includes('new1') && b.title.includes('old0')), 'whose title names the poisoned build and the stale one');
  await check(() => assert.ok(b.labels.includes('human')), 'labelled human, so it is a card');
  await check(() => assert.ok(b.body.includes('exited with code 1')), "carrying the router's own reason");
  await check(() => assert.equal(b.ws, 'beadcause'), "in the workspace the router hook names");
  await check(() => assert.equal(out.poison.bead, 'bc-p1'), 'and the sweep reports it');
  const led = loadLedger()[POISON_KEY];
  await check(() => assert.ok(led.retriedAt && led.bead === 'bc-p1'), 'the ledger holds the spent retry and the bead');

  await sweep(bd, r);
  await check(() => assert.equal(r.swaps, 1), 'a second pass does not retry again');
  await check(() => assert.equal(bd.created.length, 1), 'nor file again');

  const clear = routerOf([snap({ disk: 'new2', poisoned: null, active: { pid: 7, build: 'new2' } })]);
  const after = await sweep(bd, clear);
  await check(() => assert.deepEqual(bd.closed.map((c) => c.id), ['bc-p1']), 'when the poison clears, the bead closes');
  await check(() => assert.equal(loadLedger()[POISON_KEY], undefined), 'and the record is forgotten');
  await check(() => assert.equal(after.poison.cleared, true), 'and the sweep says so');
}

console.log('\na retry that works\n');
forget();
{
  const bd = tracker();
  const r = routerOf([snap()], { ok: true, active: { build: 'new1' } });
  const out = await sweep(bd, r);
  await check(() => assert.equal(r.swaps, 1), 'retried');
  await check(() => assert.equal(bd.created.length, 0), 'nothing filed');
  await check(() => assert.equal(out.poison.ok, true), 'reported as recovered');
  const again = routerOf([snap()]);
  await sweep(bd, again);
  await check(() => assert.equal(again.swaps, 0), 'and if it is somehow poisoned again on the same build, the one retry is spent');
  await check(() => assert.equal(bd.created.length, 1), 'so it files instead');
}

console.log('\na different poisoned build is a fresh case\n');
forget();
{
  const bd = tracker();
  await sweep(bd, routerOf([snap()]));
  const r = routerOf([snap({ disk: 'new3', poisoned: 'new3' })]);
  await sweep(bd, r);
  await check(() => assert.equal(r.swaps, 1), 'its own retry');
  await check(() => assert.equal(bd.created.length, 2), 'its own bead');
}

console.log('\nwhat it leaves alone\n');
forget();
{
  const bd = tracker();
  await sweepReleases(bd, CFG, BOARD, { deploys: [], now: Date.now() });
  await check(() => assert.equal(loadLedger()[POISON_KEY], undefined), 'no router passed: no record, no bead');
  const silent = routerOf([null]);
  await sweep(bd, silent);
  await check(() => assert.equal(silent.swaps + bd.created.length, 0), 'a router that does not answer: nothing done');
  const homeless = routerOf([snap()]);
  homeless.workspace = null;
  const out = await sweep(bd, homeless);
  await check(() => assert.equal(bd.created.length, 0), 'no workspace serves this repo: nothing filed');
  await check(() => assert.ok(out.skipped.some((s) => s.includes('new1') && s.includes('old0'))), 'but the sweep still says it');
}

console.log(`\n${failures ? `\x1b[31m${failures} of ${ran} failed\x1b[0m` : `\x1b[32mall ${ran} passed\x1b[0m`}\n`);
await cleanupTmp(tmp);
process.exit(failures ? 1 : 0);
