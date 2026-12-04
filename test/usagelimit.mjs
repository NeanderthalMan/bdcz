#!/usr/bin/env node
/**
 * A worker window stuck on a Claude usage limit — bc-xl7n.251.
 *
 *     node test/usagelimit.mjs
 *
 * The fixture is the real shape Claude Code wrote on 2026-11-23: a synthetic assistant
 * entry carrying the limit sentence, then a system notice that the automatic continue
 * was cancelled. What must hold: a window that *ends* there is stuck and the reset time
 * is read in the message's own zone; anything after it (a tool call, a prompt) or merely
 * mentioning the sentence is live.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupTmp } from './helpers/tmp.mjs';
import { usageLimitIn, usageLimitVerdict, usageLimitComment, resetAtFrom, readTranscriptTail } from '../lib/usagelimit.js';

const LIMIT = "You've hit your weekly limit · resets 9am (America/Halifax)";
const brief = { type: 'user', timestamp: '2026-11-23T15:55:00.000Z', message: { role: 'user', content: 'brief' } };
const limit = { type: 'assistant', timestamp: '2026-11-23T15:55:10.397Z', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: LIMIT }] } };
const stopped = { type: 'system', subtype: 'informational', timestamp: '2026-11-24T01:10:05.930Z', content: 'Automatic continue stopped · your login changed or ended · send a prompt to continue' };
const noise = [{ type: 'last-prompt' }, { type: 'cost-state' }];

// Reset time: 9am Halden (UTC-4 in November → AST, UTC-4) after 15:55Z is the next 9am = 13:00Z on the 24th.
const reset = resetAtFrom(LIMIT, new Date('2026-11-23T15:55:10Z'));
assert.equal(reset.toISOString(), '2026-11-24T13:00:00.000Z');
assert.equal(resetAtFrom('resets 3:30pm (UTC)', new Date('2026-11-23T10:00:00Z')).toISOString(), '2026-11-23T15:30:00.000Z');
assert.equal(resetAtFrom('resets Nov 27, 9am (UTC)', new Date('2026-11-23T10:00:00Z')).toISOString(), '2026-11-27T09:00:00.000Z');
assert.equal(resetAtFrom('no time here'), null);

// Ends on the limit, with and without the cancelled continue and trailing bookkeeping.
let hit = usageLimitIn([brief, limit, ...noise]);
assert.ok(hit && !hit.stopped);
hit = usageLimitIn([brief, limit, stopped, ...noise]);
assert.ok(hit.stopped);
assert.equal(hit.message, LIMIT);
assert.equal(hit.resetAt.toISOString(), '2026-11-24T13:00:00.000Z');

// Anything after it means the window went on.
assert.equal(usageLimitIn([brief, limit, { type: 'user', message: { role: 'user', content: 'continue' } }]), null);
assert.equal(usageLimitIn([brief, limit, { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }]), null);
// A session that only quotes the sentence is not stuck.
assert.equal(usageLimitIn([brief, { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit' }] } }, { type: 'user', message: { content: `grep says: ${LIMIT}` } }]), null);
assert.equal(usageLimitIn([]), null);

// Verdict: held until the reset while it is in the future, nothing to hold once past.
const before = usageLimitVerdict([brief, limit, stopped], { now: new Date('2026-11-24T02:00:00Z') });
assert.ok(before.stuck && before.resetKnown);
assert.equal(before.holdUntil.toISOString(), '2026-11-24T13:00:00.000Z');
const after = usageLimitVerdict([brief, limit, stopped], { now: new Date('2026-11-24T14:00:00Z') });
assert.ok(after.stuck && after.holdUntil === null);
assert.equal(usageLimitVerdict([brief]).stuck, false);
const noTime = usageLimitVerdict([brief, { ...limit, message: { content: [{ type: 'text', text: "You've hit your usage limit" }] } }], { now: new Date('2026-11-23T16:00:00Z') });
assert.ok(noTime.stuck && !noTime.resetKnown && noTime.holdUntil > new Date('2026-11-23T16:00:00Z'));

const comment = usageLimitComment(before, { sessionId: '05abef6f-0000' });
assert.match(comment, /05abef6f/);
assert.match(comment, /2026-11-24T13:00:00/);
assert.match(comment, /no attempt charged/);

// And off a real file, whose tail starts mid-line.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usagelimit-'));
try {
  const f = path.join(dir, 's.jsonl');
  const filler = { type: 'user', message: { content: 'x'.repeat(3000) } };
  fs.writeFileSync(f, [filler, filler, brief, limit, stopped].map((e) => JSON.stringify(e)).join('\n') + '\n');
  assert.ok(usageLimitVerdict(readTranscriptTail(f, 2000)).stuck);
  assert.deepEqual(readTranscriptTail(path.join(dir, 'missing.jsonl')), []);
} finally {
  await cleanupTmp(dir);
}
console.log('usagelimit: ok');
