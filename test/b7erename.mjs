#!/usr/bin/env node
/**
 * bin/b7e-rename — renames the calling session in both stores with no rename-session.sh.
 *
 *     node test/b7erename.mjs
 *
 * bc-xl7n.296. Drives the real command over a fabricated CLAUDE_CONFIG_DIR (sessions/ and
 * projects/) and HOME, so nothing of the real ~/.claude is touched. The test process's own
 * pid is the "claude" pid: the command's ppid walk has to find `<this pid>.json`, which is
 * how it finds the calling session in a worker window.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CMD = path.join(ROOT, 'bin', 'b7e-rename');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-rename-'));
const claude = path.join(tmp, '.claude');
const SID = '11111111-2222-3333-4444-555555555555';
const cwd = path.join(tmp, 'work');
fs.mkdirSync(cwd, { recursive: true });
fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
// A first run of loadConfig announces the config it writes; seed one so stdout is the answer alone.
fs.mkdirSync(path.join(tmp, '.config', 'beadcause'), { recursive: true });
fs.writeFileSync(path.join(tmp, '.config', 'beadcause', 'config.json'), '{}\n');
const slug = cwd.replace(/[^a-zA-Z0-9]/g, '-');
const transcript = path.join(claude, 'projects', slug, `${SID}.jsonl`);
fs.mkdirSync(path.dirname(transcript), { recursive: true });
fs.writeFileSync(transcript, '{"type":"user"}\n');
const recordFile = path.join(claude, 'sessions', `${process.pid}.json`);
const writeRecord = (name) =>
  fs.writeFileSync(recordFile, JSON.stringify({ pid: process.pid, sessionId: SID, cwd, name }));
writeRecord('Beadcause - bc-x some title');

const run = (args) =>
  spawnSync(process.execPath, [CMD, ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: tmp, CLAUDE_CONFIG_DIR: claude },
  });
const rec = () => JSON.parse(fs.readFileSync(recordFile, 'utf8'));
const lastTitle = () => {
  const lines = fs.readFileSync(transcript, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return lines.filter((l) => l.type === 'custom-title').pop()?.customTitle;
};

let failures = 0;
const t = (name, fn) => {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}\n      ${String(err.message).split('\n').slice(0, 6).join('\n      ')}`);
  }
};

t('--show prints the current name found by walking up to the own session record', () => {
  const r = run(['--show']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'Beadcause - bc-x some title');
});

t('--queued prepends QUEUED- in the record and appends a custom-title to the transcript', () => {
  const r = run(['--queued']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^renamed Beadcause - bc-x some title -> QUEUED-Beadcause - bc-x some title \(record ✓ transcript ✓\)$/m);
  assert.equal(rec().name, 'QUEUED-Beadcause - bc-x some title');
  assert.equal(lastTitle(), 'QUEUED-Beadcause - bc-x some title');
  assert.equal(run(['--show']).stdout.trim(), 'QUEUED-Beadcause - bc-x some title');
});

t('--queued again changes nothing and says so', () => {
  const before = fs.readFileSync(transcript, 'utf8');
  const r = run(['--queued']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^already QUEUED-/);
  assert.equal(fs.readFileSync(transcript, 'utf8'), before);
});

t('a plain title sets the name whole', () => {
  const r = run(['Beadcause - bc-y', 'a', 'title']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(rec().name, 'Beadcause - bc-y a title');
  assert.equal(lastTitle(), 'Beadcause - bc-y a title');
});

t('--bead with a title builds the opening name without asking bd', () => {
  const r = run(['--bead', 'bc-z.1', 'doing the thing']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(rec().name, 'Beadcause - bc-z.1 doing the thing');
});

t('a missing transcript still renames the record and says ✗', () => {
  fs.rmSync(transcript);
  const r = run(['--queued']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /record ✓ transcript ✗/);
});

t('neither store written exits 1', () => {
  const r = run(['--pid', '999999', 'x']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot read session record/);
});

t('bad usage exits 2', () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(['--queued', '--show']).status, 2);
  assert.equal(run(['--nope']).status, 2);
});

cleanupTmp(tmp);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
