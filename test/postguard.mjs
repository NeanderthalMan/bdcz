#!/usr/bin/env node
//
// scripts/post-guard.sh + post-guard.mjs — the PreToolUse ask in front of posts that
// notify people (bc-xfjr7).
//
//   node test/postguard.mjs
//
// The pure decision on payloads first — off without config, off in a launched agent, the
// gh shapes that post and the near misses that do not, signed and unsigned — then the
// hook end to end through the shell half, with a config dir in a temp HOME, and the fast
// path proven spawn-free with a tripwire node.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commands, decide, ghPost, signatureRe } from '../scripts/post-guard.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SH = path.join(HERE, '..', 'scripts', 'post-guard.sh');

const cfg = {
  signature: 'Claude <Model> on behalf of Pat Example:',
  signed: { mcp__chat__send_message: 'chat message' },
  unsigned: { mcp__mail__send: 'email' },
};
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const SIGNED = 'Claude Opus 5.5 on behalf of Pat Example: looks good to me';

// tokenising
assert.deepEqual(commands(`a 'b c' "d \\"e\\"" f\\ g; h | i && j\nk`), [['a', 'b c', 'd "e"', 'f g'], ['h'], ['i'], ['j'], ['k']]);
assert.ok(signatureRe(cfg.signature).test(SIGNED));
assert.ok(!signatureRe(cfg.signature).test('Claude on behalf of Pat Example:'));
assert.equal(signatureRe(''), null);

// gh shapes that post, and the ones that do not
assert.equal(ghPost('gh pr comment 5 --body "hi"').kind, 'GitHub comment');
assert.equal(ghPost('gh issue comment 5 -b hi').body, 'hi');
assert.equal(ghPost('cd x && GH_TOKEN=1 gh pr review 5 -c -b ok').kind, 'GitHub PR review');
assert.equal(ghPost('gh api repos/o/r/issues/1/comments -f body=hello').body, 'hello');
assert.equal(ghPost('gh api -X PATCH repos/o/r/pulls/comments/9 -f body=x').kind, 'GitHub comment via API');
assert.equal(ghPost('gh api repos/o/r/pulls/1/comments'), null, 'a GET lists, it does not post');
assert.equal(ghPost('gh pr view 5 --comments'), null);
assert.equal(ghPost('echo "gh pr comment 5"'), null);
const bodyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'postguard-')), 'b.md');
fs.writeFileSync(bodyFile, SIGNED);
assert.equal(ghPost(`gh pr comment 5 --body-file ${bodyFile}`).body, SIGNED);

// the decision
assert.equal(decide(bash('gh pr comment 5 -b x'), null), null, 'no config: nothing asked');
assert.equal(decide(bash('gh pr comment 5 -b x'), cfg, { BEADCAUSE_AGENT: 'worker' }), null, 'a launched agent is never stalled');
assert.ok(decide(bash('gh pr comment 5 -b x'), { ...cfg, agents: true }, { BEADCAUSE_AGENT: 'worker' }), 'unless config says so');
assert.equal(decide(bash('gh pr comment 5 -b x'), { ...cfg, github: false }), null);
assert.match(decide(bash('gh pr comment 5 -b "a quick note"'), cfg).ask, /UNSIGNED: it does not open with 'Claude <Model> on behalf of Pat Example:'.*Preview: a quick note/);
assert.doesNotMatch(decide(bash(`gh pr comment 5 -b '${SIGNED}'`), cfg).ask, /UNSIGNED/);
assert.match(decide(bash('gh pr comment 5 --body-file /nonexistent'), cfg).ask, /signature not checked/);
assert.doesNotMatch(decide(bash('gh pr comment 5 -b x'), { github: true }).ask, /UNSIGNED/, 'no signature configured: ask, but nothing to check');
assert.equal(decide(bash('gh pr list'), cfg), null);
assert.equal(decide(bash('ls'), cfg), null);
const chat = decide({ tool_name: 'mcp__chat__send_message', tool_input: { channel: 'C1', text: 'hello everyone in the channel' } }, cfg).ask;
assert.match(chat, /^Outward post \(chat message\).*UNSIGNED/);
assert.doesNotMatch(decide({ tool_name: 'mcp__chat__send_message', tool_input: { text: SIGNED } }, cfg).ask, /UNSIGNED/);
assert.doesNotMatch(decide({ tool_name: 'mcp__mail__send', tool_input: { body: 'Hello, the report is attached here.' } }, cfg).ask, /UNSIGNED/, 'email is not signed by convention');
assert.equal(decide({ tool_name: 'mcp__chat__read_channel', tool_input: {} }, cfg), null, 'a tool the config does not list');
assert.equal(decide({ tool_name: 'hasOwnProperty', tool_input: {} }, cfg), null);

// end to end through the shell half
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'postguard-home-'));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
fs.mkdirSync(path.join(home, '.config', 'beadcause'), { recursive: true });
fs.writeFileSync(path.join(home, '.config', 'beadcause', 'config.json'), JSON.stringify({ postGuard: cfg }));
const env = { ...process.env, HOME: home };
delete env.BEADCAUSE_AGENT;
delete env.BEADCAUSE_CONFIG_DIR;
const hook = (payload, extra = {}) => {
  const r = spawnSync('bash', [SH, 'bash'], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env: { ...env, ...extra } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
};
const asked = hook(bash('gh pr comment 5 -b "hi there"'));
assert.equal(asked.permissionDecision, 'ask');
assert.match(asked.permissionDecisionReason, /^post-guard: Outward post \(GitHub comment\)/);
assert.equal(hook(bash('gh pr comment 5 -b x'), { BEADCAUSE_AGENT: 'worker' }), null);
assert.equal(hook({ tool_name: 'mcp__chat__send_message', tool_input: { text: 'a message long enough to preview' } }).permissionDecision, 'ask');
assert.equal(hook('not json'), null, 'fails open');
assert.equal(hook(''), null);

// the Bash fast path spawns nothing: a tripwire node on PATH never fires
const trip = path.join(home, 'tripbin');
fs.mkdirSync(trip);
fs.writeFileSync(path.join(trip, 'node'), '#!/bin/sh\necho TRIPPED >&2\nexit 3\n', { mode: 0o755 });
const fast = spawnSync('bash', [SH, 'bash'], { input: JSON.stringify(bash('git status && gh pr list')), encoding: 'utf8', env: { ...env, PATH: `${trip}:/usr/bin:/bin` } });
assert.equal(fast.status, 0);
assert.equal(fast.stderr, '', 'an ordinary Bash call must not reach node');

console.log('postguard: decision, gh shapes, signatures, agents skipped, hook end to end, fast path ok');
