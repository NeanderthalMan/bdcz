#!/usr/bin/env node
/**
 * dv-gr6.297 — `bin/ask.js --about <bead> --label …`, against the real bd.
 *
 * Four sessions finished a proposal by putting a card to Adam and each hit "Unhomed
 * questions" because a proposal parks nothing, so `--blocks` had nothing to home it by.
 * `--about` homes the card by the effort above the bead it is about, `--label` adds the
 * labels they had been adding by hand, and a body that would be refused later (a "keep it
 * open" option with no `closes: false`) is refused before anything is created.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { provisionBdWorkspace } from './helpers/bdtemplate.mjs';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

let failures = 0;
let ran = 0;
const check = async (name, fn) => {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 8).join('\n       ')}`);
  }
};

console.log('\nask --about, against the real bd — dv-gr6.297\n');

if (spawnSync('bd', ['version'], { encoding: 'utf8' }).error) {
  console.log('  —  skipped: no `bd` on PATH');
  console.log('\n0 passed\n');
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-askabout-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const init = provisionBdWorkspace({ prefix: 'ah', destRoot: tmp });
if (!init.ok) {
  console.log(`  FAIL a temp workspace can be made — ${init.reason}`);
  process.exit(1);
}
const dir = path.join(tmp, '.beads');
fs.writeFileSync(
  path.join(process.env.BEADCAUSE_CONFIG_DIR, 'config.json'),
  JSON.stringify({ bdBin: 'bd', actor: 'beadcause-test', workspaces: [{ name: 'ah', dir }] }, null, 2)
);

const env = { ...process.env, BEADS_DIR: dir, HOME: tmp, BEADCAUSE_CONFIG_DIR: process.env.BEADCAUSE_CONFIG_DIR };
const bdRun = (args) => spawnSync('bd', args, { env, cwd: tmp, encoding: 'utf8', timeout: 120_000 });
const made = (args) => {
  const r = bdRun([...args, '--silent']);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const show = (id) => JSON.parse(bdRun(['show', id, '--json']).stdout)[0];

const effort = made(['create', '--title', 'An effort', '--type', 'epic']);
const task = made(['create', '--title', 'A task', '--parent', effort]);

const block = (resp = 'Net.') => [
  'Which one?', '', '```decision', 'question: Gross or net?', 'options:',
  '  - id: gross', '    label: Gross', '    response: Gross.', '    recommended: true',
  '  - id: net', '    label: Net', `    response: ${resp}`, '```', '',
].join('\n');
const ask = (args, input = block()) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'ask.js'), '-w', 'ah', '-t', 'Gross or net?', ...args], { input, encoding: 'utf8', env });
  return { status: r.status, out: (r.stdout || '').trim(), stderr: r.stderr || '' };
};
const count = () => JSON.parse(bdRun(['list', '--all', '--json', '--limit', '0']).stdout).length;

await check('--about <task> files under the task’s effort, labelled, on the first call, and says so', () => {
  const r = ask(['--about', task, '--label', 'needs-approval', '--label', 'author-decision']);
  assert.equal(r.status, 0, r.stderr);
  const id = r.out.split(' ')[0];
  assert.equal(r.out, `${id} under ${effort}, from ${task}`);
  const card = show(id);
  assert.equal(card.parent, effort);
  for (const l of ['human', 'needs-approval', 'author-decision']) assert.ok(card.labels.includes(l), l);
  assert.doesNotMatch(r.stderr, /Unhomed/);
});

await check('--about does not park the bead it is about', () => {
  const r = ask(['--about', task]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual((show(task).dependencies || []).filter((d) => d.dependency_type === 'blocks'), []);
});

await check('--about a bead that is not there is refused before anything is created', () => {
  const before = count();
  const r = ask(['--about', 'ah-nope']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no bead ah-nope/);
  assert.equal(count(), before);
});

await check('an option that says "keep it open" without closes: false is refused before the create', () => {
  const before = count();
  const r = ask(['--about', task], block('Wait: keep ah-1 open until it is in writing.'));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /closes: false/);
  assert.equal(count(), before);
});

await check('without --about, --blocks and --parent, it still refuses as unhomed', () => {
  const r = ask([]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /effort/);
});

console.log(`\n${failures ? `${failures} of ${ran} failed` : `${ran} passed`}\n`);
cleanupTmp(tmp);
process.exit(failures ? 1 : 0);
