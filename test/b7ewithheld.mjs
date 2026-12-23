#!/usr/bin/env node
/**
 * bin/b7e-withheld — a session can ask why the advocate is not opening a window on a bead,
 * and get the advocate's answer rather than `bd ready`'s.
 *
 *     node test/b7ewithheld.mjs
 *
 * bc-ip8t0.89: `bd ready` listed 212 Delmar beads while the advocate said "nothing
 * ready", so a session that used it to confirm a bead was queued was told the opposite of
 * the truth. This drives the command as a subprocess against a `withheld.json` written in
 * a scratch config directory (BEADCAUSE_CONFIG_DIR), in the shape the daemon writes it,
 * and checks the three answers a bead can get (queued, withheld with its reason and fix,
 * absent) plus the summary line and the refusals.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const CMD = path.join(ROOT, 'bin', 'b7e-withheld');

let failures = 0;
let ran = 0;
function check(name, fn) {
  ran += 1;
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-b7ewithheld-'));
const run = (...args) =>
  spawnSync(process.execPath, [CMD, ...args], {
    encoding: 'utf8',
    env: { ...process.env, BEADCAUSE_CONFIG_DIR: tmp, NO_COLOR: '1' },
  });

fs.writeFileSync(
  path.join(tmp, 'withheld.json'),
  JSON.stringify({
    delmar: {
      workspace: 'delmar',
      at: new Date().toISOString(),
      note: 'nothing ready · 13 waiting on their children · 112 with nothing decided above them',
      // dv-dept and dv-gone are in the queue as well, the way the advocate leaves them.
      queue: ['dv-q1', 'dv-dept', 'dv-gone'],
      lastLaunchAt: '2026-12-19T22:01:00.000Z',
      paused: false,
      quiet: false,
      counts: { heldByNoRoot: 112, heldByChildren: 13 },
      beads: {
        'dv-nr': { reason: 'heldByNoRoot', why: 'nothing decided above it' },
        'dv-ch': { reason: 'heldByChildren', why: 'waiting on dv-ch.1' },
        'dv-dept': { reason: 'heldByDept', why: 'the build department has 2 of 2 open' },
      },
      givenUp: { 'dv-gone': { attempts: 3, why: '3 window(s) ended without delivering' } },
    },
  })
);

console.log('b7e-withheld');

check('prints the summary line and each count with its fix', () => {
  const r = run('-w', 'delmar');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^delmar: nothing ready · 13 waiting on their children/);
  assert.match(r.stdout, /112 not under an epic — adopt under an epic or close/);
  assert.match(r.stdout, /13 waiting on children — finish or close the children/);
  assert.match(r.stdout, /queue 3 · 1 given up at the attempt cap · last launch 2026-12-19T22:01:00.000Z/);
});

check('a withheld bead gets its reason, its fix and the advocate\'s own words', () => {
  const r = run('-w', 'delmar', '-b', 'dv-nr');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dv-nr: withheld — not under an epic/);
  assert.match(r.stdout, /fix: adopt under an epic or close/);
  assert.match(r.stdout, /the advocate says: nothing decided above it/);
});

check('a queued bead says so, with its place', () => {
  const r = run('-w', 'delmar', '-b', 'dv-q1');
  assert.match(r.stdout, /dv-q1: queued — queued, 1 of 3/);
});

check('a department-held bead still in the queue reports its hold, not its place', () => {
  const r = run('-w', 'delmar', '-b', 'dv-dept');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dv-dept: withheld — its department is at its window count/);
  assert.match(r.stdout, /the advocate says: the build department has 2 of 2 open/);
});

check('a bead retired at the attempt cap says it was given up', () => {
  const r = run('-w', 'delmar', '-b', 'dv-gone');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dv-gone: given-up — given up at the attempt cap after 3 window\(s\)/);
  assert.match(r.stdout, /fix: press Forget attempts/);
  assert.doesNotMatch(r.stdout, /dv-gone: queued/);
});

check('a bead no rule names is called absent, not ready', () => {
  const r = run('-w', 'delmar', '-b', 'dv-zzz');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /dv-zzz: absent — not queued and no hold rule names it/);
});

check('--json carries the summary and the verdict', () => {
  const r = run('-w', 'delmar', '-b', 'dv-ch', '--json');
  const j = JSON.parse(r.stdout);
  assert.equal(j.counts.heldByNoRoot, 112);
  assert.equal(j.bead.state, 'withheld');
  assert.equal(j.bead.why, 'waiting on dv-ch.1');
});

check('an unknown workspace exits 4 and names the ones there are', () => {
  const r = run('-w', 'nope');
  assert.equal(r.status, 4);
  assert.match(r.stderr, /no summary for "nope" \(it has: delmar\)/);
});

// bc-ip8t0.90.1: the daemon rewrites the file on a heartbeat even when nothing changed, so
// an `at` a few minutes old is a healthy daemon and only one past the stale line warns.
const writeAged = (minutes) => {
  const file = path.join(tmp, 'withheld.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  all.delmar.at = new Date(Date.now() - minutes * 60000).toISOString();
  fs.writeFileSync(file, JSON.stringify(all));
};

check('a summary one heartbeat old is not called stale', () => {
  writeAged(5);
  const r = run('-w', 'delmar');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /as of 5 min ago/);
  assert.doesNotMatch(r.stdout, /stale|is it running/);
  assert.equal(JSON.parse(run('-w', 'delmar', '--json').stdout).stale, false);
});

check('a summary past the stale line asks whether the daemon is running', () => {
  writeAged(25);
  const r = run('-w', 'delmar');
  assert.match(r.stdout, /\(stale: the daemon has not rewritten this in 25 min; is it running\?\)/);
  assert.equal(JSON.parse(run('-w', 'delmar', '--json').stdout).stale, true);
});

check('no workspace is refused with 2', () => {
  assert.equal(run().status, 2);
  assert.equal(run('-w', 'delmar', '-b').status, 2);
});

await cleanupTmp(tmp);
console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
