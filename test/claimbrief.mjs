#!/usr/bin/env node
/**
 * The worker brief tells a worker to declare its claim before delivering — bc-eqn1.8.5.
 *
 *     node test/claimbrief.mjs
 *
 * lib/claimgate.js refuses a delivery while management is on unless the bead declares
 * something, so the brief has to say how. With management off the brief carries nothing
 * of it (beadcause runs with the layer absent, bc-7r4l). Management is switched on under
 * a temp BEADCAUSE_CONFIG_DIR; the real install is never touched.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupTmp } from './helpers/tmp.mjs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-claimbrief-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { claimStepFor, workPromptFor } = await import(LIB('session.js'));
const { setManagement } = await import(LIB('management.js'));
const { NO_CLAIM_LABEL } = await import(LIB('claimgate.js'));

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}\n       ${String(err.message).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

console.log('\nthe brief declares its claim\n');

const row = { id: 'zz-1', title: 'work', labels: [] };
const pr = { base: 'main', autoMerge: true, deliver: 'node /x/bin/deliver.js' };
const brief = (claim) => workPromptFor('demo', row, 1, pr, 'Adam', { claim });

await check('management off: no step, and the brief is byte-identical to one without it', async () => {
  const claim = await claimStepFor('demo', row);
  assert.equal(claim, '');
  assert.equal(brief(claim), workPromptFor('demo', row, 1, pr, 'Adam'));
  assert.ok(!/beadcause-controls/.test(brief(claim)));
});

await setManagement(true, { reason: 'test', by: 'test' });

await check('management on: both commands, with the real workspace and bead, ahead of the delivery', async () => {
  const text = brief(await claimStepFor('demo', row));
  const declare = text.indexOf('beadcause-controls declare demo zz-1');
  const none = text.indexOf('beadcause-controls none demo zz-1');
  const deliver = text.indexOf('node /x/bin/deliver.js');
  assert.ok(declare > 0 && none > 0, 'both commands are in the brief');
  assert.ok(deliver > declare && deliver > none, 'both come before the delivery command');
  assert.ok(text.includes(NO_CLAIM_LABEL), 'the label is named from claimgate, not retyped');
});

await check('management on: a bead that already declares a claim needs no step', async () => {
  assert.equal(await claimStepFor('demo', { ...row, labels: [NO_CLAIM_LABEL] }), '');
});

await cleanupTmp(tmp);
console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
process.exit(failures ? 1 : 0);
