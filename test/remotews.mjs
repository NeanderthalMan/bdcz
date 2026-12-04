#!/usr/bin/env node
/**
 * `remoteWorkspaces` — workspaces another beadcause daemon serves (bc-obucr.24).
 *
 *     node test/remotews.mjs
 *
 * 1. A named workspace is never discovered, even when a root holds a directory for it.
 * 2. A client can still resolve it (`findWorkspace`) to a local `.beads` dir.
 * 3. `daemonFor` sends its POSTs to the remote url with the remote token; anything else
 *    keeps loopback and this install's token; an explicit override keeps this token.
 * 4. A malformed entry is a problem and is ignored, not guessed at.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-remotews-'));
process.env.HOME = tmp;
for (const n of ['alpha', 'beta']) fs.mkdirSync(path.join(tmp, 'beads', n, '.beads'), { recursive: true });

const { discoverWorkspaces } = await import(LIB('workspaceroots.js'));
const { remoteWorkspaces, findWorkspace, clientWorkspaces, daemonFor } = await import(LIB('remotews.js'));

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}\n      ${detail}`);
  }
};

const cfg = {
  port: 4318,
  token: 'local-token',
  workspaceRoots: [path.join(tmp, 'beads')],
  remoteWorkspaces: {
    beta: { url: 'http://studio.example:4318/', token: 'studio-token' },
    bad: { token: 'x' },
  },
};
cfg.workspaces = discoverWorkspaces(cfg);

check('discovery leaves the remote workspace out', cfg.workspaces.map((w) => w.name).join() === 'alpha', JSON.stringify(cfg.workspaces));
check('a malformed entry is reported and dropped', remoteWorkspaces(cfg).problems.length === 1 && !('bad' in remoteWorkspaces(cfg).remote));
const beta = findWorkspace(cfg, 'beta');
check('a client resolves it to its local .beads dir', beta?.dir === path.join(tmp, 'beads', 'beta', '.beads') && beta.remote === true, JSON.stringify(beta));
check('local workspaces resolve as before', findWorkspace(cfg, 'alpha')?.dir === cfg.workspaces[0].dir && !findWorkspace(cfg, 'alpha').remote);
check('an unknown name is undefined', findWorkspace(cfg, 'nope') === undefined);
check('clientWorkspaces lists both', clientWorkspaces(cfg).map((w) => w.name).join() === 'alpha,beta');
const d = daemonFor(cfg, 'beta');
check('remote workspace posts to its daemon with its token', d.base === 'http://studio.example:4318' && d.token === 'studio-token' && d.remote);
const l = daemonFor(cfg, 'alpha');
check('local workspace keeps loopback and own token', l.base === 'http://127.0.0.1:4318' && l.token === 'local-token' && !l.remote);
const o = daemonFor(cfg, 'beta', 'http://x:1/');
check('an explicit override wins and keeps own token', o.base === 'http://x:1' && o.token === 'local-token');
check('no remoteWorkspaces changes nothing', discoverWorkspaces({ workspaceRoots: cfg.workspaceRoots }).length === 2);

{
  // The laptop's shape: its only root is a work checkout, and the personal tracker's
  // `.beads` pointer lives under ~/beads. Guessing the first root sent /bdcz nowhere.
  const work = path.join(tmp, 'work');
  fs.mkdirSync(path.join(tmp, 'beads', 'gamma', '.beads'), { recursive: true });
  const laptop = { workspaceRoots: [work], workspaces: [], remoteWorkspaces: { gamma: { url: 'http://studio.example:4318' }, delta: { url: 'http://studio.example:4318' } } };
  check('with no dir, the root that holds <name>/.beads wins over the first root', findWorkspace(laptop, 'gamma')?.dir === path.join(tmp, 'beads', 'gamma', '.beads'), JSON.stringify(findWorkspace(laptop, 'gamma')));
  check('and with none holding it, the first root as before', findWorkspace(laptop, 'delta')?.dir === path.join(work, 'delta', '.beads'), JSON.stringify(findWorkspace(laptop, 'delta')));
}

cleanupTmp(tmp);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nremotews: ok');
