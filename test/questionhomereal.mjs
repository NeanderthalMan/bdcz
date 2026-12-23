#!/usr/bin/env node
/**
 * bc-or3e3 against the real bd: a question lands under an effort, and never under the bead
 * it parks.
 *
 * The parks rule in lib/homing.js stands on one bd behaviour, measured on 1.2.1 — `dep add
 * <epic> <its own child>` is refused, because a block cascades to descendants — so this
 * pins that first, then drives `bin/ask.js` end to end the way a worker's brief runs it,
 * and `Bd.create` the way the daemon files a card. The rule itself, without a tracker:
 * test/questionhome.mjs.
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

console.log('\nevery question sits under an effort, against the real bd — bc-or3e3\n');

if (spawnSync('bd', ['version'], { encoding: 'utf8' }).error) {
  console.log('  —  skipped: no `bd` on PATH');
  console.log('\n0 passed\n');
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-questionhomereal-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const init = provisionBdWorkspace({ prefix: 'qh', destRoot: tmp });
if (!init.ok) {
  console.log(`  FAIL a temp workspace can be made — ${init.reason}`);
  process.exit(1);
}
const dir = path.join(tmp, '.beads');
fs.writeFileSync(
  path.join(process.env.BEADCAUSE_CONFIG_DIR, 'config.json'),
  JSON.stringify({ bdBin: 'bd', actor: 'beadcause-test', workspaces: [{ name: 'qh', dir }] }, null, 2)
);

// Spawned directly, never through a shell: ~/.zshenv rewrites BEADS_DIR from the cwd.
const env = { ...process.env, BEADS_DIR: dir, HOME: tmp, BEADCAUSE_CONFIG_DIR: process.env.BEADCAUSE_CONFIG_DIR };
const bdRun = (args) => spawnSync('bd', args, { env, cwd: tmp, encoding: 'utf8', timeout: 120_000 });
const made = (args) => {
  const r = bdRun([...args, '--silent']);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const show = (id) => JSON.parse(bdRun(['show', id, '--json']).stdout)[0];

const { Bd } = await import(path.join(ROOT, 'lib', 'bd.js'));

const effort = made(['create', '--title', 'An effort', '--type', 'epic']);
const sub = made(['create', '--title', 'A sub-epic', '--type', 'epic', '--parent', effort]);
const task = made(['create', '--title', 'A task', '--parent', sub]);
const lone = made(['create', '--title', 'A top-level epic', '--type', 'epic']);

const ASK_BODY = [
  'Which one?',
  '',
  '```decision',
  'question: Gross or net?',
  'options:',
  '  - id: gross',
  '    label: Gross',
  '    response: Gross.',
  '    recommended: true',
  '  - id: net',
  '    label: Net',
  '    response: Net.',
  '```',
  '',
].join('\n');
const ask = (args) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'ask.js'), '-w', 'qh', '-t', 'Gross or net?', ...args], {
    input: ASK_BODY,
    encoding: 'utf8',
    env,
  });
  return { status: r.status, id: (r.stdout || '').trim(), stderr: r.stderr || '' };
};
const blockedBy = (id) => (show(id).dependencies || []).filter((d) => d.dependency_type === 'blocks').map((d) => d.id);

await check('premise: bd refuses an epic blocked by its own child', () => {
  const kid = made(['create', '--title', 'child q', '--type', 'epic', '--parent', lone]);
  const r = bdRun(['dep', 'add', lone, kid]);
  assert.notEqual(r.status, 0, 'if bd ever allows this, the parks rule can be relaxed');
  assert.match(`${r.stderr}${r.stdout}`, /descendant/);
  bdRun(['delete', kid, '--force']);
});

await check('beadcause-ask --blocks <sub-epic> files the question under the effort above it, and parks it', () => {
  const r = ask(['--blocks', sub]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(show(r.id).parent, effort, 'one step above the parked bead');
  assert.ok(blockedBy(sub).includes(r.id), `the park went in: ${r.stderr}`);
});

await check('beadcause-ask --blocks <task> goes under the task’s effort, the top-level epic', () => {
  const r = ask(['--blocks', task]);
  assert.equal(r.status, 0, r.stderr);
  // Changed by bc-gjuje.1: was `sub`, the nearest epic. bc-gjuje.1: only a top-level bead is an effort, so a nested epic is not one and the question goes to the top.
  assert.equal(show(r.id).parent, effort);
  assert.ok(blockedBy(task).includes(r.id));
});

await check('beadcause-ask --blocks <top-level epic> is filed loose and parked, not refused', () => {
  const r = ask(['--blocks', lone]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!show(r.id).parent, 'no legal parent exists — the Inbox groups it by the edge');
  assert.ok(blockedBy(lone).includes(r.id));
});

await check('beadcause-ask --parent puts it where it is told', () => {
  const r = ask(['--parent', lone]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(show(r.id).parent, lone);
  assert.ok(show(r.id).labels.includes('human'));
  assert.ok(!show(r.id).labels.includes('effort'), 'born with its own labels only');
});

await check('beadcause-ask with nothing to say what it is for refuses, and files nothing', () => {
  const before = bdRun(['list', '--label', 'human', '--json', '--limit', '0']).stdout;
  const r = ask([]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /nothing was asked/);
  assert.match(r.stderr, /--parent <effort>/);
  assert.equal(bdRun(['list', '--label', 'human', '--json', '--limit', '0']).stdout, before);
});

await check('the daemon’s Bd.create files a card about a bead under that bead’s effort', async () => {
  const bd = new Bd({ bin: 'bd', actor: 'beadcause-test' });
  const id = await bd.create({ name: 'qh', dir }, { title: 'Merge it?', body: 'x', about: [task] });
  // Changed by bc-gjuje.1: was `sub`. bc-gjuje.1: only a top-level bead is an effort, so a nested epic is not one and the question goes to the top.
  assert.equal(show(id).parent, effort);
});

await check('a bead relabelled human is adopted under the effort its park points at', async () => {
  const bd = new Bd({ bin: 'bd', actor: 'beadcause-test' });
  const card = made(['create', '--title', 'Merge #7?']);
  assert.equal(bdRun(['dep', 'add', task, card]).status, 0);
  await bd.update({ name: 'qh', dir }, card, { addLabels: ['human'] });
  // Changed by bc-gjuje.1: was `sub`. bc-gjuje.1: only a top-level bead is an effort, so a nested epic is not one and the question goes to the top.
  assert.equal(show(card).parent, effort, 'above the parked task, at its effort');
});

console.log(`\n${failures ? `${failures} of ${ran} failed` : `${ran} passed`}\n`);
cleanupTmp(tmp);
process.exit(failures ? 1 : 0);
