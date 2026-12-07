#!/usr/bin/env node
/**
 * bin/b7e-stores — the command's exit codes are what a person or a cron line reads, so they are
 * checked as exit codes: no hub is a refusal (2) rather than a silent no-op, `--init` makes a
 * hub, a sync and a check against it agree (0), and a check that finds a store differing from
 * the hub exits 1 — which is the whole of "fails loudly" for acceptance 4 of bc-ip8t0.1.
 *
 *     node test/b7estores.mjs
 */
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-stores');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-b7estores-'));

let failures = 0;
let ran = 0;
const check = (name, cond, detail = '') => {
  ran += 1;
  if (cond) console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  else {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    if (detail) console.log(`      ${detail}`);
  }
};

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd, args, input) => execFileSync('git', args, { cwd, input, encoding: 'utf8', env: ENV }).trim();

// One workspace with a checkout and a bead prefix, in a config directory of its own.
const cfgDir = path.join(tmp, 'cfg');
const beads = path.join(tmp, 'beads', 'bc', '.beads');
const repo = path.join(tmp, 'repo');
fs.mkdirSync(cfgDir, { recursive: true });
fs.mkdirSync(beads, { recursive: true });
fs.mkdirSync(repo);
fs.writeFileSync(path.join(beads, 'metadata.json'), JSON.stringify({ dolt_database: 'bc' }));
g(repo, ['init', '--quiet', '-b', 'main']);
const blob = g(repo, ['hash-object', '-w', '--stdin'], '{"id":"x"}');
const tree = g(repo, ['mktree'], `100644 blob ${blob}\tmeta.json\n`);
g(repo, ['update-ref', 'refs/beadcause/sessions/bc-1', g(repo, ['commit-tree', tree, '-m', 's'])]);
const hub = path.join(tmp, 'hub.git');
const cfg = (stores) =>
  fs.writeFileSync(
    path.join(cfgDir, 'config.json'),
    JSON.stringify({ workspaceRoots: [], workspaces: [{ name: 'bc', dir: beads }], sessionDirs: { bc: repo }, ...(stores ? { stores } : {}) })
  );
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...ENV, BEADCAUSE_CONFIG_DIR: cfgDir }, encoding: 'utf8' });

cfg(null);
let r = run();
check('no hub is a refusal, exit 2', r.status === 2 && /no hub/.test(r.stderr), r.stderr);
r = run('--nonsense');
check('an unknown flag is exit 2', r.status === 2);

cfg({ hub });
r = run('--init');
check('--init creates the hub', r.status === 0 && fs.existsSync(path.join(hub, 'HEAD')), r.stderr + r.stdout);

r = run('--check');
check('before a sync, the check exits 1 and says DIVERGED', r.status === 1 && /DIVERGED/.test(r.stdout), r.stdout + r.stderr);

r = run();
check('a sync exits 0 and pushes the session', r.status === 0 && /1 pushed/.test(r.stdout), r.stdout + r.stderr);

r = run('--check', '--json');
let v = null;
try {
  v = JSON.parse(r.stdout);
} catch {}
check('after it, the check agrees and exits 0', r.status === 0 && v && v.diverged === false, r.stdout + r.stderr);

r = run('--hub', 'git@github.com:someone/beadcause.git');
check('a github hub is refused for the checkout, exit 1, nothing pushed', r.status === 1 && /public git host/.test(r.stdout), r.stdout + r.stderr);

await cleanupTmp(tmp);
console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n${ran} passed\n`);
process.exit(failures ? 1 : 0);
