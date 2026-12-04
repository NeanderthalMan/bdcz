/**
 * AGENT_TOKEN_DEFAULTS (lib/foundation.js): every `claude` an agent runs compacts at 40%
 * of its window unless something with more say has said otherwise.
 *
 * Both spawn paths are covered, because they are two renderings of one decision:
 * `agentEnv` (an env object for `spawn`) and `agentExports` (a shell line for the worker
 * window). The shell side is run in a real `/bin/sh`, since `${K:-v}` is only proven by a
 * shell expanding it.
 *
 *   node test/agenttokens.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-agenttokens-'));
// Before anything under lib/ is imported: CONFIG_DIR resolves once, at module load.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { agentEnv, agentExports, AGENT_TOKEN_DEFAULTS } = await import(path.join(HERE, '..', 'lib', 'foundation.js'));

const KEY = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE';

let failures = 0;
let ran = 0;
const check = (name, fn) => {
  ran += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${err.message}`);
  }
};

const withEnv = (value, fn) => {
  const was = process.env[KEY];
  if (value === undefined) delete process.env[KEY];
  else process.env[KEY] = value;
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env[KEY];
    else process.env[KEY] = was;
  }
};

/** Run an `agentExports` line in a real shell and read back what it left exported. */
const exported = (line, inherited) => {
  const env = { PATH: process.env.PATH };
  if (inherited !== undefined) env[KEY] = inherited;
  const r = spawnSync('/bin/sh', ['-c', `${line} && printf '%s' "$${KEY}"`], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

check('the default is 40, and a value safe to splice into ${K:-v}', () => {
  assert.equal(AGENT_TOKEN_DEFAULTS[KEY], '40');
  for (const v of Object.values(AGENT_TOKEN_DEFAULTS)) assert.match(v, /^[0-9]+$/);
  assert.ok(Object.isFrozen(AGENT_TOKEN_DEFAULTS));
});

check('a spawned agent gets it when nothing else has said', () => {
  withEnv(undefined, () => assert.equal(agentEnv({ id: 'advocate', env: {} })[KEY], '40'));
});

check("the daemon's own environment beats it", () => {
  withEnv('70', () => assert.equal(agentEnv({ id: 'advocate', env: {} })[KEY], '70'));
});

check("and so does the foundation's env", () => {
  withEnv('70', () => assert.equal(agentEnv({ id: 'advocate', env: { [KEY]: '55' } })[KEY], '55'));
});

check('a worker window exports it when the login shell has not', () => {
  assert.equal(exported(agentExports({ id: 'worker', env: {} }), undefined), '40');
});

check("the login shell's value survives", () => {
  assert.equal(exported(agentExports({ id: 'worker', env: {} }), '70'), '70');
});

check("the foundation's env, exported later, wins in the window too", () => {
  assert.equal(exported(agentExports({ id: 'worker', env: { [KEY]: '55' } }), '70'), '55');
});

await cleanupTmp(tmp);
console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
