#!/usr/bin/env node
/**
 * The worker brief promises a reviewer only where one exists — bc-ip8t0.2.
 *
 *     npm test
 *     node test/unreviewedloop.mjs
 *
 * The brief used to tell every delivering worker "the ReviewAdvocate reads what you
 * delivered", unconditionally. With `pr.reviewRequired` off — the shipped default, and
 * the live setting on both machines when this was written — `reviewGated`
 * (lib/reviewgate.js) does not apply, no reviewer window is ever opened, and green checks
 * alone merge the branch. Combined with `autoEndorse` and `autoMerge`, an agent's bead
 * can be filed, worked and merged with nobody reading the diff, and the one sentence that
 * claimed otherwise was the brief.
 *
 * Three things pinned here:
 *
 * 1. **Both brief variants.** Gated: the reviewer paragraph and the three-word answer
 *    protocol. Ungated: neither, and a sentence saying nothing reads the diff — with the
 *    requireApproval wording where the owner's tap is still between the queue and main.
 * 2. **`prMode` carries the switch** from the same resolver the queue reads, so the brief
 *    and the gate cannot disagree about a workspace.
 * 3. **`unreviewedLoop`** is true only for the three-switch combination, and it reaches
 *    the Settings payload (`spaceDetail`) — the page reads it off the daemon rather than
 *    re-deriving it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// A stub `gh` so prMode gets as far as the policy — the same seam test/land.mjs uses.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-unreviewed-'));
const BIN = path.join(tmp, 'bin');
const REPO = path.join(tmp, 'repo');
fs.mkdirSync(BIN, { recursive: true });
fs.mkdirSync(REPO, { recursive: true });
fs.writeFileSync(
  path.join(BIN, 'gh'),
  `#!/bin/sh
case "$1 $2" in
  "auth status") exit 0 ;;
  "repo view") echo '{"nameWithOwner":"NeanderthalMan/beadcause","defaultBranchRef":{"name":"main"}}'; exit 0 ;;
  "--version "*) echo 'gh version 2.0.0'; exit 0 ;;
esac
echo 'gh version 2.0.0'
exit 0
`,
  { mode: 0o755 }
);
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;
// Before the first import that reaches lib/config.js, which fixes CONFIG_DIR at module load
// — the same reason test/land.mjs gives: otherwise this would read the machine's own config.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');

const { workPromptFor, prMode } = await import(path.join(HERE, '..', 'lib', 'session.js'));
const { unreviewedLoop, spaceDetail } = await import(path.join(HERE, '..', 'lib', 'spaces.js'));

let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n    ${String(err?.message || err).split('\n').join('\n    ')}`);
  }
};

const BEAD = { id: 'bc-rev', title: 'something a worker delivers' };
const MODE = (over = {}) => ({
  repo: 'NeanderthalMan/beadcause',
  base: 'main',
  method: 'merge',
  autoMerge: true,
  deliver: 'beadcause-deliver',
  ...over,
});
const brief = (over) => workPromptFor('beadcause', BEAD, 1, MODE(over), 'Adam');

console.log('the brief');

await check('review gated: the ReviewAdvocate paragraph and the answer protocol are there', () => {
  const t = brief({ reviewRequired: true });
  assert.match(t, /The ReviewAdvocate — another agent, not Adam — reads what you delivered/);
  assert.match(t, /a window is opened again on bc-rev/);
  assert.match(t, /never the worker's claim/);
  assert.doesNotMatch(t, /Nothing reviews the diff here/);
});

await check('review off: no reviewer is promised, and the brief says nothing reads the diff', () => {
  for (const t of [brief({}), brief({ reviewRequired: false })]) {
    assert.doesNotMatch(t, /ReviewAdvocate/);
    assert.doesNotMatch(t, /opened again on bc-rev/);
    assert.doesNotMatch(t, /`changed`, ?\n?`clarify`/);
    assert.match(t, /\*\*Nothing reviews the diff here before it merges\.\*\*/);
    assert.match(t, /merges it on green checks\nalone/);
    assert.match(t, /last look this change\ngets before it is on `main`/);
  }
});

await check('review off with approval required: the owner’s approval is named, not "green checks alone"', () => {
  const t = brief({ requireApproval: true });
  assert.match(t, /Nothing reviews the diff here/);
  assert.match(t, /waits for Adam's approval/);
  assert.doesNotMatch(t, /green checks\nalone/);
  assert.doesNotMatch(t, /ReviewAdvocate/);
});

await check('the base named is the delivery base, not a hard-coded main', () => {
  assert.match(brief({ base: 'develop' }), /before it is on `develop`/);
});

console.log('\nprMode carries the switch');


await check('reviewRequired follows pr.reviewRequired, and is false wherever it is off', async () => {
  const on = await prMode({ pr: { autoMerge: true, reviewRequired: true } }, REPO);
  const off = await prMode({ pr: { autoMerge: true } }, REPO);
  if (!on || !off) {
    // No usable `gh` on this machine even with the stub — say so rather than pass silently.
    throw new Error(`prMode returned ${JSON.stringify({ on, off })}`);
  }
  assert.equal(on.reviewRequired, true);
  assert.equal(off.reviewRequired, false);
});

await check('and is false when auto-merge is off, where the delivery is a question anyway', async () => {
  const m = await prMode({ pr: { autoMerge: false, reviewRequired: true } }, REPO);
  assert.ok(m);
  assert.equal(m.reviewRequired, false);
});

cleanupTmp(tmp);

console.log('\nunreviewedLoop');

const LOOP = { autoEndorse: true, pr: { autoMerge: true, reviewRequired: false } };

await check('auto-endorse + auto-merge + review off is the loop', () => {
  assert.equal(unreviewedLoop(LOOP, 'beadcause'), true);
});

await check('any one switch the other way breaks it', () => {
  assert.equal(unreviewedLoop({ ...LOOP, autoEndorse: false }, 'beadcause'), false);
  assert.equal(unreviewedLoop({ ...LOOP, pr: { ...LOOP.pr, autoMerge: false } }, 'beadcause'), false);
  assert.equal(unreviewedLoop({ ...LOOP, pr: { ...LOOP.pr, reviewRequired: true } }, 'beadcause'), false);
  assert.equal(unreviewedLoop({ ...LOOP, pr: { ...LOOP.pr, requireApproval: true } }, 'beadcause'), false);
});

await check('the per-workspace answers are the ones read — the live config’s shape', () => {
  const cfg = { autoEndorsePerWorkspace: { beadcause: true }, pr: { autoMerge: true, reviewRequired: false } };
  assert.equal(unreviewedLoop(cfg, 'beadcause'), true);
  assert.equal(unreviewedLoop(cfg, 'northwind'), false, 'a workspace that holds its filings is not in the loop');
  const gated = { ...cfg, reviewRequiredPerWorkspace: { beadcause: true } };
  assert.equal(unreviewedLoop(gated, 'beadcause'), false);
});

await check('it reaches the Settings payload per repo, and reading it changes no config', () => {
  const cfg = {
    workspaces: [{ name: 'alpha' }, { name: 'beta' }],
    spaces: [{ name: 'Work', workspaces: ['alpha', 'beta'] }],
    autoEndorsePerWorkspace: { alpha: true },
    pr: { autoMerge: true },
  };
  const before = JSON.stringify(cfg);
  const d = spaceDetail(cfg, 'Work');
  const by = Object.fromEntries(d.repos.map((r) => [r.name, r]));
  assert.equal(by.alpha.unreviewed, true);
  assert.equal(by.beta.unreviewed, false);
  assert.equal(JSON.stringify(cfg), before);
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
