#!/usr/bin/env node
/**
 * lib/turnmeter.js and scripts/turn-meter.sh — the per-turn meter handed to a session
 * beadcause launched (bc-00q5q).
 *
 *   node test/turnmeter.mjs
 *
 * Pinned: prices match by longest prefix and price 1h cache writes at 2×; one response
 * written as several lines is counted once; subagent files count toward spend and not
 * context; a half-written last line waits for the next read; the transcript found under
 * another project slug (a session that entered a worktree) is read; the line says context,
 * share of window, tokens, cached share, ≈$ and elapsed; an unknown model says `+?`; the
 * throttle lets the first line through, holds the next for a minute, and lets a new tenth
 * of the window through at once; a reading over the window raises it to the long one;
 * `--model` is read off an argv; the shell wrapper says nothing without BEADCAUSE_AGENT,
 * and prints a PostToolUse additionalContext with it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  absorb,
  due,
  elapsed,
  emptyState,
  enabled,
  meterLine,
  modelArg,
  priceOf,
  readAppended,
  run,
  turnCost,
  windowFor,
} from '../lib/turnmeter.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
};

const turn = (id, usage, { ts = '2026-12-16T10:00:00.000Z', model = 'claude-opus-5-5', sidechain = false } = {}) =>
  JSON.stringify({ type: 'assistant', timestamp: ts, isSidechain: sidechain, message: { id, model, usage } });
const U = (input, read, write, output, extra = {}) => ({
  input_tokens: input,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  output_tokens: output,
  ...extra,
});

check('prices match by longest prefix; unknown models are null', () => {
  assert.deepEqual(priceOf('claude-opus-5-5'), [4, 20, 0.2]);
  assert.deepEqual(priceOf('claude-opus-5'), [5, 25, 0.5]);
  assert.deepEqual(priceOf('claude-sonnet-5-5[1m]'), [2, 10, 0.1]);
  assert.equal(priceOf('gpt-9'), null);
  assert.equal(priceOf(''), null);
});

check('cost: 5m cache writes at 1.25×, 1h at 2×, fast mode doubles', () => {
  const plain = turnCost('claude-opus-5-5', U(1_000_000, 0, 0, 0));
  assert.equal(plain, 4);
  assert.equal(turnCost('claude-opus-5-5', U(0, 0, 1_000_000, 0)), 5);
  const split = U(0, 0, 1_000_000, 0, { cache_creation: { ephemeral_1h_input_tokens: 1_000_000, ephemeral_5m_input_tokens: 0 } });
  assert.equal(turnCost('claude-opus-5-5', split), 8);
  assert.equal(turnCost('claude-opus-5-5', U(0, 1_000_000, 0, 1_000_000, { speed: 'fast' })), 40.4);
  assert.equal(turnCost('mystery', U(1, 1, 1, 1)), null);
});

check('one response written as several lines counts once, and its grown output is added', () => {
  const s = emptyState();
  absorb(s, [turn('m1', U(10, 1000, 100, 5)), turn('m1', U(10, 1000, 100, 50))].join('\n'));
  assert.equal(s.turns, 1);
  assert.equal(s.cacheRead, 1000);
  assert.equal(s.output, 50);
  assert.equal(s.context, 1110);
});

check('subagent files and sidechain turns count toward spend, not toward context or turns', () => {
  const s = emptyState();
  absorb(s, turn('m1', U(0, 5000, 0, 10)));
  absorb(s, turn('s1', U(0, 90_000, 0, 10)), { main: false });
  absorb(s, turn('s2', U(0, 80_000, 0, 10), { sidechain: true, ts: '2026-12-16T11:00:00.000Z' }));
  assert.equal(s.context, 5000);
  assert.equal(s.turns, 1);
  assert.equal(s.cacheRead, 175_000);
});

check('the line: context and share, tokens and cached share, ≈$, elapsed, turns', () => {
  const s = emptyState();
  absorb(s, turn('m1', U(2, 140_000, 2_000, 1000), { ts: '2026-12-16T10:00:00.000Z' }));
  s.limit = 200_000;
  const line = meterLine(s, Date.parse('2026-12-16T10:23:10.000Z'));
  assert.match(line, /^Meter: context 142k of 200k \(71%\) · 143k tokens, 99% cached · ≈\$0\.\d\d · 23m elapsed · 1 turn$/);
  s.context = 160_000;
  assert.match(meterLine(s, Date.now()), /\(80%, tight\)/);
  s.limit = null;
  assert.match(meterLine(s, Date.now()), /^Meter: context 160k ·/);
});

check('a model the table does not know is flagged, not silently priced at zero', () => {
  const s = emptyState();
  absorb(s, turn('m1', U(1000, 0, 0, 0)));
  absorb(s, turn('m2', U(1000, 0, 0, 0), { model: 'claude-new-9' }));
  assert.match(meterLine(s, Date.now()), /≈\$0\.00 \+\?/);
  const only = emptyState();
  absorb(only, turn('m3', U(1000, 0, 0, 0), { model: 'claude-new-9' }));
  assert.match(meterLine(only, Date.now()), /cost unknown/);
});

check('a reading above the recorded window proves it was the long one', () => {
  const s = emptyState();
  absorb(s, turn('m1', U(0, 300_000, 0, 0)));
  s.limit = 200_000;
  assert.match(meterLine(s, Date.now()), /300k of 1\.00M \(30%\)/);
});

check('elapsed reads as seconds, minutes, then hours', () => {
  assert.equal(elapsed(4_000), '4s');
  assert.equal(elapsed(23 * 60_000), '23m');
  assert.equal(elapsed(65 * 60_000), '1h 05m');
});

check('throttle: first always, then a minute, but a new tenth of the window at once', () => {
  const s = emptyState();
  s.limit = 100_000;
  s.context = 41_000;
  assert.ok(due(s, 1_000_000));
  s.lastEmitMs = 1_000_000;
  s.lastBand = 4;
  assert.ok(!due(s, 1_030_000), 'thirty seconds later, same tenth: held');
  assert.ok(due(s, 1_060_000), 'a minute later: due');
  s.context = 51_000;
  assert.ok(due(s, 1_001_000), 'crossed into the next tenth: due at once');
  s.context = 41_000;
  assert.ok(due(s, 1_000_001, 0), 'every=0 means every call');
});

check('a half-written last line is left for the next read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turnmeter-'));
  const file = path.join(dir, 't.jsonl');
  fs.writeFileSync(file, `${turn('m1', U(1, 2, 3, 4))}\n{"type":"assi`);
  const first = readAppended(file, 0);
  assert.equal(first.text.split('\n').filter(Boolean).length, 1);
  fs.appendFileSync(file, 'stant"}\n');
  const second = readAppended(file, first.offset);
  assert.equal(second.text, '{"type":"assistant"}\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

check('--model is read off an argv, either spelling; the env pin wins', () => {
  assert.equal(modelArg('/x/claude --permission-mode auto --model opus[1m] --name y'), 'opus[1m]');
  assert.equal(modelArg('claude --model=sonnet'), 'sonnet');
  assert.equal(modelArg('claude --name model'), '');
  assert.equal(windowFor({ CLAUDE_CTX_LIMIT: '500000' }, () => 'opus'), 500_000);
  assert.equal(windowFor({}, () => 'opus[1m]'), 1_000_000);
  assert.equal(windowFor({}, () => 'opus'), 200_000);
  assert.equal(windowFor({}, () => ''), null);
});

check('on for launched sessions, off by hand, and the switch overrides both', () => {
  assert.equal(enabled({ BEADCAUSE_AGENT: 'worker' }), true);
  assert.equal(enabled({}), false);
  assert.equal(enabled({ BEADCAUSE_TURN_METER: '1' }), true);
  assert.equal(enabled({ BEADCAUSE_AGENT: 'worker', BEADCAUSE_TURN_METER: '0' }), false);
});

/** A fake ~/.claude/projects with the session under two slugs and one subagent file. */
function fakeProjects() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turnmeter-'));
  const sid = 'abc-123';
  const a = path.join(dir, 'projects', '-repo');
  const b = path.join(dir, 'projects', '-repo--claude-worktrees-x');
  fs.mkdirSync(path.join(b, sid, 'subagents'), { recursive: true });
  fs.mkdirSync(a, { recursive: true });
  fs.writeFileSync(path.join(a, `${sid}.jsonl`), `${turn('m1', U(0, 1000, 0, 10), { ts: '2026-12-16T10:00:00.000Z' })}\n`);
  fs.writeFileSync(path.join(b, `${sid}.jsonl`), `${turn('m2', U(0, 2000, 0, 10), { ts: '2026-12-16T10:05:00.000Z' })}\n`);
  fs.writeFileSync(path.join(b, sid, 'subagents', 'agent-1.jsonl'), `${turn('s1', U(0, 50_000, 0, 10))}\n`);
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp);
  return { dir, sid, transcript: path.join(b, `${sid}.jsonl`), tmp };
}

check('run: every file of the session, the newest main-chain turn as context, throttled', () => {
  const f = fakeProjects();
  const env = { BEADCAUSE_AGENT: 'worker' };
  const now = Date.parse('2026-12-16T10:10:00.000Z');
  const payload = { session_id: f.sid, transcript_path: f.transcript };
  const line = run(payload, { env, nowMs: now, tmp: f.tmp, lookup: () => 'opus' });
  assert.equal(line, `Meter: context 2k of 200k (1%) · 53k tokens, 100% cached · ≈$0.01 · 10m elapsed · 2 turns`);
  assert.equal(run(payload, { env, nowMs: now + 1000, tmp: f.tmp, lookup: () => 'opus' }), '', 'held a second later');
  fs.appendFileSync(f.transcript, `${turn('m3', U(0, 3000, 0, 10), { ts: '2026-12-16T10:11:00.000Z' })}\n`);
  const later = run(payload, { env, nowMs: now + 61_000, tmp: f.tmp, lookup: () => 'opus' });
  assert.match(later, /context 3k of 200k .* 3 turns$/, 'only the appended turn is new');
  assert.equal(run(payload, { env: {}, nowMs: now + 999_000, tmp: f.tmp }), '', 'nothing without BEADCAUSE_AGENT');
  fs.rmSync(f.dir, { recursive: true, force: true });
});

check('the shell hook: silent by hand, a PostToolUse additionalContext when launched', () => {
  const f = fakeProjects();
  const payload = JSON.stringify({ session_id: f.sid, transcript_path: f.transcript, hook_event_name: 'PostToolUse' });
  const sh = (env) =>
    spawnSync('bash', [path.join(ROOT, 'scripts', 'turn-meter.sh')], {
      input: payload,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: f.dir, TMPDIR: f.tmp, CLAUDE_CTX_LIMIT: '1000000', ...env },
    });
  const quiet = sh({});
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stdout, '');
  const loud = sh({ BEADCAUSE_AGENT: 'worker' });
  assert.equal(loud.status, 0);
  const out = JSON.parse(loud.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(out.hookSpecificOutput.additionalContext, /^Meter: context 2k of 1\.00M \(0%\) · 53k tokens/);
  const junk = spawnSync('bash', [path.join(ROOT, 'scripts', 'turn-meter.sh')], {
    input: 'not json',
    encoding: 'utf8',
    env: { PATH: process.env.PATH, BEADCAUSE_AGENT: 'worker', TMPDIR: f.tmp },
  });
  assert.equal(junk.status, 0);
  assert.equal(junk.stdout, '');
  fs.rmSync(f.dir, { recursive: true, force: true });
});

if (failures) {
  console.log(`turnmeter: ${failures} failed`);
  process.exit(1);
}
console.log('turnmeter: all passed');
