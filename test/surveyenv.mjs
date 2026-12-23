#!/usr/bin/env node
/**
 * The advocate's survey is spawned with `BEADS_DIR` for the workspace it surveys (mp-cnx).
 *
 *     npm test
 *     node test/surveyenv.mjs
 *
 * The survey is `/bin/zsh -lc 'exec claude -p …'`, and it used to get `BEADS_DIR` only from
 * `~/.zshenv` deriving it from `$PWD` — true of the Mac and of nothing else. On the Linux
 * host no dotfile sets it, so the survey's bare `bd list`, `bd ready` and `bd blocked` all
 * said "no beads database found" against a workspace with six open beads, and an advocate
 * that believed them would have concluded the repo was finished. lib/dispatch.js has always
 * passed `{ BEADS_DIR: path.resolve(workspace.dir) }` to a worker; this holds the survey to
 * the same shape. What it pins:
 *
 *   1. **`surveyEnv` carries `BEADS_DIR`**, resolved exactly as dispatch.js resolves it.
 *   2. **A tier 3 grant env cannot repoint it**, and keeps everything else it sets.
 *   3. **It survives `agentEnv`** — the env the child actually gets, where an amended
 *      foundation `env` also cannot override it.
 *   4. **It takes the workspace object, not the name.** `a.workspace` is `{name, dir}`; a
 *      lookup by name handed the object finds nothing and silently adds no `BEADS_DIR`,
 *      which is exactly how the first attempt at this bead went wrong.
 *   5. **The wiring**, as source assertions: the survey spawn hands `surveyEnv(a.workspace,
 *      …)` to `agentEnv` as its `extra`, and dispatch.js still has the shape this copies.
 *      A survey spawns a ten-minute `claude`, so the seam is pinned where it is written,
 *      the shape test/surveybrief.mjs uses.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { surveyEnv } from '../lib/advocate.js';
import { agentEnv } from '../lib/foundation.js';
import { blankJs } from './helpers/blank.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => blankJs(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

let ran = 0;
let failures = 0;
const check = (name, fn) => {
  ran++;
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}\n    ${e.message.split('\n').join('\n    ')}`);
  }
};

const ws = { name: 'melody-app', dir: '/h/beads/melody-app/.beads' };

check('surveyEnv carries BEADS_DIR for the workspace, resolved as dispatch.js resolves it', () => {
  assert.equal(surveyEnv(ws).BEADS_DIR, path.resolve(ws.dir));
  // Relative in, absolute out: the child runs with its own cwd, so a relative dir would
  // point somewhere else by the time `bd` reads it.
  assert.equal(surveyEnv({ name: 'x', dir: 'rel/.beads' }).BEADS_DIR, path.resolve('rel/.beads'));
});

check('with no grant it is BEADS_DIR alone', () => {
  assert.deepEqual(surveyEnv(ws), { BEADS_DIR: path.resolve(ws.dir) });
  assert.deepEqual(surveyEnv(ws, undefined), { BEADS_DIR: path.resolve(ws.dir) });
});

check('a tier 3 grant env keeps its keys and cannot repoint BEADS_DIR', () => {
  const env = surveyEnv(ws, { BEADCAUSE_AGENT_REPO: '/repo', BEADS_DIR: '/elsewhere/.beads' });
  assert.equal(env.BEADCAUSE_AGENT_REPO, '/repo');
  assert.equal(env.BEADS_DIR, path.resolve(ws.dir));
});

check('it survives agentEnv, and an amended foundation env cannot override it either', () => {
  const f = { id: 'advocate', env: { BEADS_DIR: '/amended/.beads' } };
  assert.equal(agentEnv(f, surveyEnv(ws), null).BEADS_DIR, path.resolve(ws.dir));
});

check('it wants the workspace object — a bare name throws rather than silently adding nothing', () => {
  assert.throws(() => surveyEnv('melody-app'));
});

check('the survey spawn hands surveyEnv(a.workspace, …) to agentEnv as its extra', () => {
  const src = read('lib/advocate.js');
  const spawns = src.match(/env:\s*agentEnv\(f,\s*surveyEnv\(a\.workspace,\s*repo\?\.grant\.env\)/g) || [];
  assert.equal(spawns.length, 1, 'expected exactly one survey spawn passing surveyEnv(a.workspace, repo?.grant.env)');
  // And the old form, which carried no BEADS_DIR at all, is gone.
  assert.doesNotMatch(src, /agentEnv\(f,\s*repo\?\.grant\.env\s*\|\|\s*\{\}/);
});

check('dispatch.js still passes the shape this copies', () => {
  assert.match(read('lib/dispatch.js'), /agentEnv\(f,\s*\{\s*BEADS_DIR:\s*path\.resolve\(workspace\.dir\)\s*\}/);
});

console.log(failures ? `\n${failures} of ${ran} failed\n` : `\n${ran} passed\n`);
process.exit(failures ? 1 : 0);
