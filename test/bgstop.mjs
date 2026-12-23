#!/usr/bin/env node
/**
 * lib/bgstop.js — stop a background session idle past the threshold (bc-4ictp).
 *
 *     node test/bgstop.mjs
 *
 * The ways this goes wrong, each asserted below:
 *
 * 1. **It stops something working.** A busy session, one with tasks in flight, one whose
 *    transcript moved inside the threshold, or one that is not running must be spared.
 * 2. **It never stops anything.** A live, idle session quiet for a day is stopped with
 *    `claude stop <id>` — the verb that keeps the conversation — and nothing else is run.
 * 3. **The threshold is not configurable.** `advocates.stopIdleBackgroundHours` moves it,
 *    and 0 switches the sweep off.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { spareReason, lastActivity, stopIdleHours, stopIdleBackground, createBgStop } = await import(path.join(HERE, '..', 'lib', 'bgstop.js'));

let ran = 0;
let failures = 0;
const check = async (name, fn) => {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${String(err.message).split('\n')[0]}`);
  }
};

const H = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-11T12:00:00Z');
const iso = (t) => new Date(t).toISOString();
const live = { id: '75b3434e', kind: 'background', pid: 4242, status: 'idle', name: 'studio job' };
const quiet = { tempo: 'idle', inFlight: { tasks: 0, queued: 0 }, updatedAt: iso(NOW - 30 * H), sessionId: 's-1', cwd: '/x' };

console.log('\nwhat is spared');

await check('a live idle session quiet past the threshold is not spared', () => {
  assert.equal(spareReason(live, quiet, lastActivity(quiet), { now: NOW, hours: 24 }), null);
});

await check('busy, in-flight, working, not running, interactive and recent are all spared', () => {
  const at = lastActivity(quiet);
  const o = { now: NOW, hours: 24 };
  assert.equal(spareReason({ ...live, status: 'busy' }, quiet, at, o), 'busy');
  assert.equal(spareReason(live, { ...quiet, inFlight: { tasks: 1 } }, at, o), 'tasks in flight');
  assert.equal(spareReason(live, { ...quiet, tempo: 'working' }, at, o), 'working');
  assert.equal(spareReason({ ...live, pid: undefined }, quiet, at, o), 'not running');
  assert.equal(spareReason({ ...live, kind: 'interactive' }, quiet, at, o), 'not a background session');
  assert.equal(spareReason(live, null, at, o), 'no state.json');
  assert.equal(spareReason(live, quiet, NOW - 2 * H, o), 'recent');
});

await check('the newest of updatedAt, lastTerminalAt and the transcript counts', () => {
  const s = { ...quiet, lastTerminalAt: iso(NOW - 5 * H) };
  assert.equal(lastActivity(s), NOW - 5 * H);
  assert.equal(lastActivity(quiet, NOW - H), NOW - H);
});

console.log('\nthe threshold');

await check('defaults to 24, follows config, and 0 is off', () => {
  assert.equal(stopIdleHours({}), 24);
  assert.equal(stopIdleHours({ advocates: { stopIdleBackgroundHours: 6 } }), 6);
  assert.equal(stopIdleHours({ advocates: { stopIdleBackgroundHours: 0 } }), 0);
  assert.equal(spareReason(live, quiet, lastActivity(quiet), { now: NOW, hours: 0 }), 'off');
  assert.equal(spareReason(live, quiet, lastActivity(quiet), { now: NOW, hours: 48 }), 'recent');
});

console.log('\na pass, against a fake ~/.claude');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-bgstop-'));
const jobs = path.join(tmp, '.claude', 'jobs');
const writeJob = (id, state) => {
  fs.mkdirSync(path.join(jobs, id), { recursive: true });
  fs.writeFileSync(path.join(jobs, id, 'state.json'), JSON.stringify(state));
};
writeJob('75b3434e', quiet);
writeJob('aaaa1111', { ...quiet, updatedAt: iso(NOW - H) });
writeJob('bbbb2222', quiet);
// A transcript touched an hour ago keeps cccc3333 up even though state.json is old.
const transcript = path.join(tmp, 'cccc.jsonl');
fs.writeFileSync(transcript, '{}\n');
fs.utimesSync(transcript, (NOW - H) / 1000, (NOW - H) / 1000);
writeJob('cccc3333', { ...quiet, linkScanPath: transcript });

const agents = [
  live,
  { ...live, id: 'aaaa1111' },
  { ...live, id: 'bbbb2222', status: 'busy' },
  { ...live, id: 'cccc3333' },
  { ...live, id: 'dddd4444', pid: undefined },
  { pid: 99, kind: 'interactive', sessionId: 'x', status: 'idle' },
];

await check('stops exactly the idle one, with claude stop <id>', async () => {
  const calls = [];
  const exec = async (bin, args) => {
    calls.push(args);
    return args[0] === 'agents' ? JSON.stringify(agents) : '';
  };
  const r = await stopIdleBackground({ cfg: {}, now: NOW, home: tmp, exec });
  assert.deepEqual(calls, [['agents', '--json'], ['stop', '75b3434e']]);
  assert.deepEqual(r.stopped.map((s) => s.id), ['75b3434e']);
  assert.equal(r.stopped[0].idleHours, 30);
  assert.deepEqual(r.failed, []);
});

await check('a failed stop is reported, not thrown', async () => {
  const exec = async (bin, args) => {
    if (args[0] === 'agents') return JSON.stringify([live]);
    throw new Error('no such session');
  };
  const r = await stopIdleBackground({ cfg: {}, now: NOW, home: tmp, exec });
  assert.deepEqual(r.failed, [{ id: '75b3434e', error: 'no such session' }]);
});

await check('off runs nothing at all', async () => {
  const r = await stopIdleBackground({ cfg: { advocates: { stopIdleBackgroundHours: 0 } }, now: NOW, home: tmp, exec: () => assert.fail('ran') });
  assert.deepEqual(r, { stopped: [], failed: [] });
});

await check('the sweep keeps its own half-hour clock and an observing daemon never passes', async () => {
  let passes = 0;
  const pass = async () => {
    passes += 1;
    return { stopped: [], failed: [] };
  };
  const log = { log() {}, error() {} };
  const s = createBgStop({ cfg: {}, pass, log });
  await s.sweep(NOW);
  await s.sweep(NOW + 60 * 1000);
  await s.sweep(NOW + 31 * 60 * 1000);
  assert.equal(passes, 2);
  await createBgStop({ cfg: {}, observing: true, pass, log }).sweep(NOW);
  assert.equal(passes, 2);
});

await cleanupTmp(tmp);
console.log(`\n${ran - failures}/${ran} checks passed\n`);
process.exit(failures ? 1 : 0);
