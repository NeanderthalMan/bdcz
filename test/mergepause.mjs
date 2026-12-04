/**
 * The merge queue's pause switch — bc-7uw3j, lib/mergepause.js.
 *
 * Every case runs against a temporary directory, never the real `~/.config/beadcause`:
 * a test that paused the live queue would hold every pull request on this Mac until
 * somebody noticed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { PAUSE_FILE, describePause, parseDuration, pause, pauseState, readPause, resume } = await import(
  path.join(HERE, '..', 'lib', 'mergepause.js')
);

let failures = 0;
let ran = 0;
const check = (name, fn) => {
  ran += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mergepause-'));
const NOW = new Date('2026-11-08T12:00:00Z');

check('no file is a running queue', () => {
  assert.deepEqual(pauseState({ dir: tmp() }), { paused: false });
});

check('pause, then read it back; resume removes the file', () => {
  const dir = tmp();
  pause({ dir, reason: 'main is red', by: 'adam', now: NOW });
  const p = pauseState({ dir, now: NOW });
  assert.equal(p.paused, true);
  assert.equal(p.reason, 'main is red');
  assert.equal(p.by, 'adam');
  assert.equal(p.until, null);
  resume({ dir });
  assert.equal(fs.existsSync(path.join(dir, PAUSE_FILE)), false);
  assert.deepEqual(pauseState({ dir }), { paused: false });
});

check('resuming a queue that is not paused is not an error', () => {
  assert.deepEqual(resume({ dir: tmp() }), { paused: false });
});

check('a timed pause holds until its end and lapses after it, saying it ended', () => {
  const dir = tmp();
  pause({ dir, for: '2h', now: NOW });
  assert.equal(pauseState({ dir, now: new Date('2026-11-08T13:59:00Z') }).paused, true);
  const after = pauseState({ dir, now: new Date('2026-11-08T14:00:00Z') });
  assert.equal(after.paused, false);
  assert.equal(after.expired, true);
  assert.match(describePause(after), /pause ended/);
});

check('an unreadable pause file holds the queue rather than releasing it', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, PAUSE_FILE), '{ not json');
  const p = pauseState({ dir });
  assert.equal(p.paused, true);
  assert.match(p.reason, /not JSON/);
});

check('durations: m, h, d and bare minutes; garbage throws rather than pausing forever', () => {
  assert.equal(parseDuration('30m'), 30 * 60_000);
  assert.equal(parseDuration('2h'), 2 * 3_600_000);
  assert.equal(parseDuration('1d'), 86_400_000);
  assert.equal(parseDuration('15'), 15 * 60_000);
  assert.equal(parseDuration(null), null);
  assert.throws(() => parseDuration('soon'), /not a duration/);
  assert.throws(() => pause({ dir: tmp(), for: 'later' }), /not a duration/);
});

check('readPause is pure over a record', () => {
  assert.deepEqual(readPause(null), { paused: false });
  assert.deepEqual(readPause({ paused: false }), { paused: false });
  assert.equal(readPause({ paused: true }, NOW).paused, true);
});

check('describePause names who, why and how long', () => {
  const s = describePause({ paused: true, by: 'adam', at: NOW.toISOString(), reason: 'deploying', until: null });
  assert.match(s, /^PAUSED by adam/);
  assert.match(s, /until resumed/);
  assert.match(s, /deploying/);
  assert.equal(describePause({ paused: false }), 'running');
});

console.log(failures ? `\n\x1b[31m${ran - failures}/${ran} checks passed\x1b[0m` : `\n\x1b[32mall ${ran} checks passed\x1b[0m`);
process.exit(failures ? 1 : 0);
