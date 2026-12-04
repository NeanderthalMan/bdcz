#!/usr/bin/env node
//
// scripts/prompt-clock.sh — the UserPromptSubmit hook that hands each turn the current
// time and the session's name, so the banner the global CLAUDE.md asks for needs no
// `date` call (bc-lca3m.13).
//
//   npm test
//   node test/promptclock.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'scripts', 'prompt-clock.sh');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promptclock-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

function run(payload, env = {}) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const r = spawnSync('bash', [SCRIPT], { input, encoding: 'utf8', env: { ...process.env, TZ: 'UTC', ...env } });
  assert.equal(r.status, 0, `exit status: ${r.stderr}`);
  return r.stdout;
}

function context(stdout) {
  const out = JSON.parse(stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  return out.hookSpecificOutput.additionalContext;
}

function transcript(name, lines) {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

const NOW_RE = /^Now: (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) UTC \(\w{3}\) = (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) UTC\./;
let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

check('the time is the real time, local and UTC', () => {
  const ctx = context(run({ session_id: 's', prompt: 'hi' }));
  const m = ctx.match(NOW_RE);
  assert.ok(m, ctx);
  const shown = Date.parse(m[2].replace(' ', 'T') + ':00Z');
  assert.ok(Math.abs(Date.now() - shown) < 2 * 60_000, `${m[2]} is not now`);
  assert.doesNotMatch(ctx, /Session name/);
});

check('the local half follows TZ', () => {
  const ctx = context(run({ prompt: 'hi' }, { TZ: 'America/Los_Angeles' }));
  assert.match(ctx, /^Now: \d{4}-\d{2}-\d{2} \d{2}:\d{2} P[SD]T \(\w{3}\) = .* UTC\./);
});

check('the session name is the transcript\'s last custom-title', () => {
  const file = transcript('named.jsonl', [
    { type: 'user', message: { content: 'mentions "custom-title" in prose' } },
    { type: 'custom-title', customTitle: 'Beadcause - bc-x1 first', sessionId: 's' },
    { type: 'assistant', message: { content: 'ok' } },
    { type: 'custom-title', customTitle: 'QUEUED-Beadcause - bc-x1 first', sessionId: 's' },
  ]);
  const ctx = context(run({ session_id: 's', transcript_path: file, prompt: 'hi' }));
  assert.match(ctx, NOW_RE);
  assert.ok(ctx.endsWith(' Session name: QUEUED-Beadcause - bc-x1 first'), ctx);
});

check('a prose mention of custom-title after the real one does not hide it', () => {
  const file = transcript('prose-last.jsonl', [
    { type: 'custom-title', customTitle: 'Sorrel - sp-9k2 work', sessionId: 's' },
    { type: 'user', message: { content: 'what does "custom-title" mean?' } },
  ]);
  const ctx = context(run({ transcript_path: file }));
  assert.match(ctx, NOW_RE);
  assert.ok(ctx.endsWith(' Session name: Sorrel - sp-9k2 work'), ctx);
});

check('quotes and backslashes in a name survive into valid JSON', () => {
  const file = transcript('odd.jsonl', [{ type: 'custom-title', customTitle: 'a "quoted" \\ name' }]);
  assert.ok(context(run({ transcript_path: file })).endsWith('Session name: a "quoted" \\ name'));
});

check('no transcript, missing transcript, garbage payload: still the time, exit 0', () => {
  assert.match(context(run({ transcript_path: path.join(tmp, 'gone.jsonl') })), NOW_RE);
  assert.match(context(run('not json at all')), NOW_RE);
  assert.match(context(run('')), NOW_RE);
});

check('without jq it prints the time as plain stdout', () => {
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const tool of ['date', 'grep', 'tail', 'bash']) {
    const real = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    fs.symlinkSync(real, path.join(bin, tool));
  }
  const out = run({ prompt: 'hi' }, { PATH: bin });
  assert.match(out.trim(), NOW_RE);
  assert.throws(() => JSON.parse(out));
});

check('BEADCAUSE_PROMPT_CLOCK=0 says nothing', () => {
  assert.equal(run({ prompt: 'hi' }, { BEADCAUSE_PROMPT_CLOCK: '0' }), '');
});

console.log(`promptclock: ${passed} passed`);
