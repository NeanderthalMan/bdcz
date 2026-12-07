#!/usr/bin/env node
/**
 * A daemon deploys its own checkout when no workspace of its serves that repo — bc-obucr.25.
 *
 *     node test/ownrelease.mjs
 *
 * After beadcause's graph moved to studio the laptop daemon serves only cl-, so the repo it
 * runs from is no longer on its board and the release sweep never saw it merge. `board.own`
 * is that repo's card; these checks are the two halves of the claim:
 *
 * 1. **It deploys, through the settle window that already exists** — armed in the ledger,
 *    one deploy for a batch, never twice.
 * 2. **It touches nothing else.** No bead filed, labelled or closed, no `since` watermark,
 *    no entry under the repo's own key (which is the serving daemon's).
 *
 * And the other branch: a repo a workspace *does* serve keeps filing, as before.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-ownrelease-'));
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

const { LEDGER_PATH, loadLedger, ownDeployCfg, sweepReleases } = await import(LIB('release.js'));

const MIN = 60000;
const ago = (m) => new Date(Date.now() - m * MIN).toISOString();
const row = (n) => ({ number: n, title: `pr ${n}`, merged: true, pushed: true, deployed: false, mergedAt: ago(30), mergeCommit: 'a'.repeat(40) });
const own = (prs) => ({ key: 'beadcause', workspace: 'beadcause', repo: 'acme/beadcause', dir: tmp, base: 'main', prs, own: true, deployTracked: true, deployDeclared: true, error: null });

const tracker = () => {
  const t = { calls: 0 };
  for (const m of ['create', 'close', 'listLabel', 'show', 'label', 'update', 'comment']) {
    t[m] = async () => {
      t.calls += 1;
      return m === 'listLabel' ? [] : null;
    };
  }
  return t;
};
const shipper = () => {
  const s = {
    calls: [],
    fn: async (ws, queue, opts) => {
      s.calls.push({ ws: ws.name, numbers: opts.numbers, key: opts.key, own: opts.card?.own });
      return { id: 'd-1' };
    },
  };
  return s;
};
const CFG = { workspaces: [{ name: 'architecture' }], release: { beads: true, settleSeconds: 60, settleMaxSeconds: 300 } };
const forget = () => fs.rmSync(LEDGER_PATH, { force: true });

console.log("\nthe daemon's own checkout\n");

forget();
{
  const bd = tracker();
  const s = shipper();
  const t0 = Date.now();
  const sweep = (prs, at) => sweepReleases(bd, CFG, { repos: [], own: own(prs) }, { deploys: [], now: at, ship: s.fn });

  const first = await sweep([row(7)], t0);
  await check(() => assert.equal(s.calls.length, 0), 'a merge arms the settle window and deploys nothing on sight');
  await check(() => assert.equal(first.armed.length, 1), 'and says it armed');
  await check(() => assert.ok(loadLedger()['self:beadcause'].armedAt), 'the window lives in the ledger, not in a timer');

  await sweep([row(7), row(8)], t0 + 30000);
  await check(() => assert.equal(s.calls.length, 0), 'a merge inside the window joins it');

  await sweep([row(7), row(8)], t0 + 2 * MIN);
  await check(() => assert.equal(s.calls.length, 1), 'the window closing deploys once');
  await check(() => assert.deepEqual(s.calls[0].numbers, [7, 8]), 'for the whole batch');
  await check(() => assert.ok(s.calls[0].own && s.calls[0].key === 'beadcause'), 'handed the own card and the deploy key');

  await sweep([row(7), row(8)], t0 + 10 * MIN);
  await check(() => assert.equal(s.calls.length, 1), 'a deploy that has not landed is not retried — one attempt per merge');

  await check(() => assert.equal(bd.calls, 0), 'the tracker is never touched: nothing filed, labelled or closed');
  const led = loadLedger();
  await check(() => assert.equal(led.beadcause, undefined), "nothing under the repo's own key — that is the serving daemon's");
  await check(() => assert.ok(!led['self:beadcause'].since), 'and no watermark');
}

forget();
{
  const s = shipper();
  await sweepReleases(tracker(), CFG, { repos: [], own: own([{ ...row(1), deployed: true }]) }, { deploys: [], now: Date.now(), ship: s.fn });
  await check(() => assert.equal(loadLedger()['self:beadcause'].armedAt ?? null, null), 'a merge already in the running build arms nothing');
}

console.log('\nthe other branch — a workspace serves the repo\n');
forget();
{
  const bd = tracker();
  const s = shipper();
  const card = { workspace: 'demo', key: 'demo', repo: 'acme/demo', base: 'main', error: null, deployTracked: false, deployDeclared: true, prs: [] };
  const cfg = { ...CFG, workspaces: [{ name: 'demo' }] };
  await sweepReleases(bd, cfg, { repos: [card] }, { deploys: [], now: Date.now(), ship: s.fn });
  await check(() => assert.ok(loadLedger().demo.since), 'a served repo still gets its watermark and its own ledger entry');
  await check(() => assert.equal(loadLedger()['self:demo'], undefined), 'with no self entry');
}

console.log('\nthe deploy config\n');
{
  const cfg = { deploys: { beadcause: { command: ['true'], restarts: true } } };
  const o = ownDeployCfg(cfg, { key: 'beadcause', dir: '/x/beadcause', base: 'main' });
  await check(() => assert.equal(o.deploys.beadcause.dir, '/x/beadcause'), 'gives the entry the checkout it is running from');
  await check(() => assert.equal(cfg.deploys.beadcause.dir, undefined), 'without mutating the live config');
  await check(() => assert.equal(ownDeployCfg({ deploys: {} }, { key: 'beadcause', dir: '/x', base: 'main' }), null), 'no declared deploy, nothing to do');
  const pinned = ownDeployCfg({ deploys: { beadcause: { command: ['true'], dir: '/y' } } }, { key: 'beadcause', dir: '/x', base: 'main' });
  await check(() => assert.equal(pinned.deploys.beadcause.dir, '/y'), 'an entry that names its own dir keeps it');
}

console.log(`\n${failures ? `\x1b[31m${failures} of ${ran} failed\x1b[0m` : `\x1b[32mall ${ran} passed\x1b[0m`}\n`);
await cleanupTmp(tmp);
process.exit(failures ? 1 : 0);
