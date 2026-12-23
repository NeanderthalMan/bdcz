#!/usr/bin/env node
/**
 * Adam's own windows idle over a day — listed, closed only at his press (bc-i4mr3).
 *
 *     npm test
 *     node test/idlewindows.mjs
 *
 * The acceptance: each hand-opened window idle over 24h is listed with its name, project
 * and idle time, and one press closes it with SIGTERM (resumable). This holds the rules
 * lib/idlewindows.js is built on:
 *
 *   - a window launched with `--permission-mode` (every beadcause door) is never listed;
 *   - nor one in the `opened` register, nor one whose command line `ps` did not give us;
 *   - idleness is the transcript's last `timestamp`, never the file's mtime;
 *   - the close re-checks at the press and refuses a window that has had a turn since.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupTmp } from './helpers/tmp.mjs';
import { closeIdleWindow, handLaunched, idleHandWindows, IDLE_HAND_MS, lastTimestamp } from '../lib/idlewindows.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idlewindows-'));
const NOW = Date.parse('2026-12-19T12:00:00Z');
const H = 3600 * 1000;

try {
  // --- whose window it is
  assert.equal(handLaunched('claude'), true);
  assert.equal(handLaunched('/home/a/.local/bin/claude --resume abc'), true);
  assert.equal(handLaunched('claude --permission-mode auto --session-id x'), false);
  assert.equal(handLaunched('/x/claude --permission-mode=plan'), false);
  assert.equal(handLaunched('node server.js'), false, 'not a claude process');
  assert.equal(handLaunched(undefined), null, 'no command line is unknown, not hand-opened');

  // --- the last timestamp, read from the end, past non-timestamped lines
  const file = path.join(tmp, 't.jsonl');
  const filler = JSON.stringify({ type: 'user', timestamp: '2026-12-15T00:00:00Z', text: 'x'.repeat(200) });
  const body = [
    ...Array.from({ length: 500 }, () => filler),
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-17T09:30:00Z' }),
    JSON.stringify({ type: 'custom-title', customTitle: 'renamed later' }),
    '{"half-writ',
  ].join('\n');
  fs.writeFileSync(file, body);
  // mtime is now — and must not matter.
  assert.equal(lastTimestamp(file, { chunk: 1024 }), Date.parse('2026-12-17T09:30:00Z'));
  assert.equal(lastTimestamp(path.join(tmp, 'missing.jsonl')), null);
  const none = path.join(tmp, 'none.jsonl');
  fs.writeFileSync(none, '{"type":"custom-title"}\n');
  assert.equal(lastTimestamp(none), null);
  // A line split across a chunk boundary is joined, not lost.
  const split = path.join(tmp, 'split.jsonl');
  fs.writeFileSync(split, JSON.stringify({ timestamp: '2026-12-16T01:00:00Z', pad: 'y'.repeat(3000) }) + '\n');
  assert.equal(lastTimestamp(split, { chunk: 512 }), Date.parse('2026-12-16T01:00:00Z'));

  // --- the list
  const sessions = [
    { pid: 11, sessionId: 'a', name: 'Proj - old hand window', workspace: 'proj', where: 'proj', cwd: '/r/proj' },
    { pid: 12, sessionId: 'b', name: 'agent window', workspace: 'proj', cwd: '/r/proj' },
    { pid: 13, sessionId: 'c', name: 'registered', workspace: 'proj', cwd: '/r/proj' },
    { pid: 14, sessionId: 'd', name: 'fresh hand window', workspace: 'proj', cwd: '/r/proj' },
    { pid: 15, sessionId: 'e', name: 'no ps line', workspace: 'proj', cwd: '/r/proj' },
    { pid: 16, sessionId: 'f', name: '', workspace: null, where: 'scratch', cwd: '/r/scratch' },
    { pid: 17, sessionId: 'g', name: 'no transcript', workspace: 'proj', cwd: '/r/proj' },
  ];
  const lines = [
    { pid: 11, args: 'claude' },
    { pid: 12, args: 'claude --permission-mode auto' },
    { pid: 13, args: 'claude' },
    { pid: 14, args: 'claude' },
    { pid: 16, args: '/u/bin/claude --resume f' },
    { pid: 17, args: 'claude' },
  ];
  const at = { a: NOW - 30 * H, b: NOW - 90 * H, c: NOW - 90 * H, d: NOW - 2 * H, e: NOW - 90 * H, f: NOW - 75 * H, g: null };
  const opened = { c: { sessionId: 'c' } };
  const lastAt = (s) => at[s.sessionId];
  const rows = idleHandWindows({ sessions, lines, opened, lastAt, now: NOW });
  assert.deepEqual(
    rows.map((r) => r.pid),
    [16, 11],
    'only hand-opened, unregistered, measurably idle over a day — idlest first'
  );
  assert.deepEqual(
    { name: rows[1].name, project: rows[1].project, idleMs: rows[1].idleMs, lastAt: rows[1].lastAt },
    { name: 'Proj - old hand window', project: 'proj', idleMs: 30 * H, lastAt: new Date(NOW - 30 * H).toISOString() }
  );
  assert.equal(rows[0].project, 'scratch', 'outside every workspace, the directory names it');
  assert.equal(IDLE_HAND_MS, 24 * H);

  // --- the close
  const sent = [];
  const signal = (pid, sig) => (sent.push([pid, sig]), true);
  const base = { sessions, lines, opened, lastAt, now: NOW, signal };
  assert.deepEqual(closeIdleWindow({ ...base, pid: 11, sessionId: 'a' }).ok, true);
  assert.deepEqual(sent, [[11, 'SIGTERM']], 'SIGTERM, so /resume still has it');

  sent.length = 0;
  for (const [pid, sessionId, status] of [
    [12, 'b', 409], // an agent window — never ours to close from here
    [13, 'c', 409], // registered: beadcause's own
    [14, 'd', 409], // not idle a day
    [15, 'e', 409], // no command line read
    [11, 'zz', 409], // a different conversation under that pid now
    [99, 'a', 404], // gone
    ['x', 'a', 400],
  ]) {
    const out = closeIdleWindow({ ...base, pid, sessionId });
    assert.equal(out.ok, false, `pid ${pid} refused`);
    assert.equal(out.status, status, `pid ${pid}: ${out.error}`);
  }
  // Typed into since the list was drawn: the press is refused.
  const typed = closeIdleWindow({ ...base, lastAt: (s) => (s.pid === 11 ? NOW - 60_000 : lastAt(s)), pid: 11, sessionId: 'a' });
  assert.equal(typed.ok, false);
  assert.deepEqual(sent, [], 'nothing refused was signalled');

  // Exited between the check and the signal.
  const gone = closeIdleWindow({ ...base, signal: () => false, pid: 11, sessionId: 'a' });
  assert.equal(gone.status, 404);

  console.log('idlewindows: all passed');
} finally {
  await cleanupTmp(tmp);
}
