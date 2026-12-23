#!/usr/bin/env node
/**
 * The backstop for agent windows no park sweep reads (bc-o6wvm).
 *
 *     npm test
 *     node test/strayagents.mjs
 *
 * **The failure.** 38 idle `claude` windows on studio, 1–4 days quiet, closed by hand on
 * 2026-12-18: reviewers whose rows had been dropped, scion handoffs registered where no
 * advocate runs, and reviewers parked by a daemon that was replaced before it closed them.
 * `parkIdle` only reads the `opened` rows of advocated workspaces, so none of them was ever
 * looked at again. lib/strayagents.js decides about every live session instead.
 *
 * **What is pinned.** A window opened by hand is never a candidate. A window the park sweep
 * owns is never a candidate. Idle is measured from the transcript's last `timestamp`, never
 * from a file's mtime (Claude Code bumps it twelve hours after start), and an unreadable
 * transcript waits rather than closes. Each close says which register miss it was.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { agentLaunched, kindFromArgs, lastTurnAt, strayDecision, STRAY_DEFAULTS } = await import(
  path.join(HERE, '..', 'lib', 'strayagents.js')
);

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
};

const AGENT =
  '/home/u/.local/bin/claude --permission-mode auto --session-id 7829320e-8e61-42b5-aff7-b21fc4a13b11 ' +
  '--allowedTools Bash(bd show:*) You are the ReviewAdvocate for **bc-nwc0p** in `/home/u/beadcause`';
const HAND = '/home/u/.local/bin/claude';
const NOW = Date.parse('2026-12-19T12:00:00Z');
const S = { pid: 4242, sessionId: '7829320e-8e61-42b5-aff7-b21fc4a13b11', status: 'idle', name: 'beadcause - review PR 705' };
const HOUR_AGO = NOW - 61 * 60000;

check('an agent launch is one whose claude argv names a permission mode', () => {
  assert.equal(agentLaunched(AGENT), true);
  assert.equal(agentLaunched(`zsh -c claude --permission-mode=auto "brief"`), true);
});

check('a hand-typed claude is not an agent launch', () => {
  assert.equal(agentLaunched(HAND), false);
  assert.equal(agentLaunched('claude --resume 7829320e'), false);
  assert.equal(agentLaunched('vim notes-about --permission-mode'), false);
});

check('the kind is read off the brief, earliest match first', () => {
  assert.equal(kindFromArgs(AGENT), 'review-advocate');
  assert.equal(kindFromArgs('claude --permission-mode auto You are working bead **beadcause/bc-1** ...'), 'work');
  assert.equal(kindFromArgs('claude -n "handoff x" --permission-mode auto Read handoff scion/stw-m9z'), 'handoff');
  assert.equal(kindFromArgs('claude --permission-mode auto hello'), 'agent');
});

check('a hand-opened window is never closed, however long it has been quiet', () => {
  const d = strayDecision(S, { args: HAND, lastAt: NOW - 5 * 86400000, now: NOW });
  assert.equal(d.act, 'skip');
});

check('a registered window in an advocated workspace belongs to the park sweep', () => {
  const d = strayDecision(S, { args: AGENT, row: { workspace: 'beadcause' }, advocated: true, lastAt: HOUR_AGO, now: NOW });
  assert.equal(d.act, 'skip');
});

check('a window an advocate holds is skipped', () => {
  assert.equal(strayDecision(S, { args: AGENT, held: true, lastAt: HOUR_AGO, now: NOW }).act, 'skip');
});

check('an unregistered agent window idle an hour is closed, as a registration miss', () => {
  const d = strayDecision(S, { args: AGENT, lastAt: HOUR_AGO, now: NOW, idleMinutes: 60 });
  assert.equal(d.act, 'close');
  assert.match(d.why, /not in the open register/);
});

check('a row in a workspace with no advocate is closed too, and says so', () => {
  const d = strayDecision(S, { args: AGENT, row: { workspace: 'scion' }, advocated: false, lastAt: HOUR_AGO, now: NOW });
  assert.equal(d.act, 'close');
  assert.match(d.why, /scion, which has no advocate/);
});

check('under an hour waits; busy waits; an unreadable transcript waits', () => {
  assert.equal(strayDecision(S, { args: AGENT, lastAt: NOW - 59 * 60000, now: NOW }).act, 'wait');
  assert.equal(strayDecision({ ...S, status: 'busy' }, { args: AGENT, lastAt: HOUR_AGO, now: NOW }).act, 'wait');
  assert.equal(strayDecision(S, { args: AGENT, lastAt: null, now: NOW }).act, 'wait');
});

check('no command line, no decision', () => {
  assert.equal(strayDecision(S, { args: null, lastAt: HOUR_AGO, now: NOW }).act, 'skip');
});

check('the default quiet is an hour', () => {
  assert.equal(STRAY_DEFAULTS.parkStrayIdleMinutes, 60);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-stray-'));

check('idle comes from the last timestamp in the transcript, not its mtime', () => {
  const file = path.join(tmp, 't.jsonl');
  fs.writeFileSync(
    file,
    [
      '{"type":"user","timestamp":"2026-12-18T23:52:21.000Z"}',
      '{"type":"system","subtype":"turn_duration","timestamp":"2026-12-18T23:55:21.552Z"}',
      '{"type":"custom-title","customTitle":"x"}',
    ].join('\n') + '\n'
  );
  // As Claude Code does twelve hours in: the file is touched, the conversation is not.
  fs.utimesSync(file, new Date(NOW), new Date(NOW));
  assert.equal(lastTurnAt(file), Date.parse('2026-12-18T23:55:21.552Z'));
});

check('no transcript reads as unknown', () => {
  assert.equal(lastTurnAt(null), null);
  assert.equal(lastTurnAt(path.join(tmp, 'missing.jsonl')), null);
});

await cleanupTmp(tmp);
console.log(failures ? `\n${failures} failed\n` : '\nall good\n');
process.exit(failures ? 1 : 0);
