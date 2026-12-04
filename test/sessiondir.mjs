#!/usr/bin/env node
/**
 * `resolveSessionDir` — the one place a bead becomes a directory.
 *
 *     npm test
 *     node test/sessiondir.mjs
 *
 * Twenty-five call sites go through this function, and everything a session then does —
 * the worktree it makes, the branch it pushes, the pull request it opens, the deploy
 * that follows — happens in whatever it answered. So it has exactly two ways to be
 * wrong, and both are silent:
 *
 * 1. **It moves a workspace that was fine.** `sorrel`, `loremia`, `ehden` and
 *    `beadcause` itself have no service tokens and never will, and the `sessionDirs` /
 *    `projectRoot` / `fallbackWorkspace` rules they rely on are the whole of how they
 *    open. Every one of those answers is pinned here against a config with no `repos`
 *    block at all, because "it still works for Northwind" is not the claim that matters
 *    to the four workspaces that were working already.
 *
 * 2. **It sends a bead to the wrong checkout.** Not "fails to find one" — a session
 *    opened in a repo nobody meant it to touch, on a Mac nobody is sitting at. Which is
 *    why the four refusals below are refusals rather than fallbacks: an unknown token, a
 *    token two approved repos both declare, a bead labelled `repo:` twice, and a bare
 *    `repo:` with nothing after it all resolve to **nothing**, with a sentence. Only a
 *    bead carrying no `repo:` label at all resolves to the workspace's default repo,
 *    because that is a bead that said where it belongs.
 *
 * And one thing that is not about sessions at all: `ownWorkspace` in lib/deploy.js runs
 * this function backwards, to decide which tracker the daemon's own crashes are filed
 * on. Forwards, a multi-repo workspace answers with one repo; backwards, all of its
 * approved checkouts are that workspace, and the difference is a crash filed onto
 * somebody else's graph.
 *
 * Entirely on a temp tree: fake checkouts, fake `config/config.yaml`, fake `~/beads`,
 * no `~` and no bd.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-sessiondir-'));
// Before anything under lib/ is imported: CONFIG_DIR resolves once, at module load.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

const { resolveSessionDir, resolveSessionRepo } = await import(LIB('session.js'));
const { repoWarnings, repoLabel, beadToken, forgetRepos } = await import(LIB('repos.js'));
const { ownWorkspace } = await import(LIB('deploy.js'));

let failures = 0;
const ok = (name) => console.log(`  ✓ ${name}`);
const bad = (name, detail) => {
  failures += 1;
  console.log(`  ✗ ${name}\n      ${detail}`);
};
const check = (name, cond, detail = '') => (cond ? ok(name) : bad(name, detail));

/** Assert a call throws, and hand the message back so the sentence can be checked too. */
function refusal(name, fn, ...needles) {
  let err = null;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  if (!err) return bad(name, 'it resolved instead of refusing — a session would have opened somewhere');
  const missing = needles.filter((n) => !err.message.includes(n));
  if (missing.length) return bad(name, `message does not say ${missing.map((m) => JSON.stringify(m)).join(', ')}: ${err.message}`);
  if (err.status !== 409) return bad(name, `status ${err.status}, expected 409 — lib/server.js turns that into the sentence on screen`);
  ok(name);
}

/* ------------------------------------------------------------------ the tree */

const ROOT = path.join(tmp, 'northwind.dev');
const PROJECTS = path.join(tmp, 'projects');
const BEADS = path.join(tmp, 'beads');

/** A Northwind checkout, which is a directory that declares a service token. */
function checkout(name, token) {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  const lines = ['---', `serviceName: ${name}`];
  if (token !== null) lines.push(`serviceToken: ${token}`);
  fs.writeFileSync(path.join(dir, 'config', 'config.yaml'), `${lines.join('\n')}\n`);
  return dir;
}

const ARCHITECTURE = checkout('architecture', 'architecture');
// Two checkouts declaring `as` is not a fixture contrivance: three real Northwind repos
// declare it today, because `service-template` ships a placeholder token.
checkout('atrium-service', 'as');
const AUDIT = checkout('audio-service', 'as');
const BUILDING = checkout('bookings-service', 'bs');
// Approved, cloned, and never touched by any of this — it is here so "unlisted resolves
// to nothing" is about a repo that exists rather than about a typo.
checkout('webhook-service', 'ws');

/** A workspace, as far as this function is concerned: a name and a `.beads` directory. */
function workspace(name) {
  const dir = path.join(BEADS, name, '.beads');
  fs.mkdirSync(dir, { recursive: true });
  return { name, dir };
}

const northwind = workspace('northwind');
const sorrel = workspace('sorrel');
fs.mkdirSync(path.join(PROJECTS, 'sorrel'), { recursive: true });

/** The config Northwind gets: a root, a default, and the list Adam approved. */
const withRepos = (extra = {}) => ({
  workspaces: [northwind, sorrel],
  repos: {
    northwind: {
      root: ROOT,
      default: 'architecture',
      approved: ['architecture', 'atrium-service', 'audio-service', 'bookings-service'],
    },
  },
  ...extra,
});

/** A bead, as far as this function is concerned: a row with labels. */
const bead = (...labels) => ({ id: 'cl-9f2', labels });

/* ------------------------------- 1. every workspace that was one repo still is */

console.log('\nthe workspaces that were already working');

{
  // No `repos` block anywhere — the shape of every install but this Mac's.
  const plain = { workspaces: [sorrel] };
  check(
    'no repos block, no projectRoot: the workspace opens in its own ~/beads/<name>',
    resolveSessionDir(plain, sorrel) === path.join(BEADS, 'sorrel'),
    resolveSessionDir(plain, sorrel)
  );

  // `beadsDirFor` reimplements a *shell* rule, and that rule names `~/beads/<repo>` — so
  // the workspace this branch can match is one whose `.beads` is under the real home.
  // Nothing is read there: the directory is only ever compared.
  const homed = { name: 'sorrel', dir: path.join(os.homedir(), 'beads', 'sorrel', '.beads') };
  const rooted = { workspaces: [homed], projectRoot: PROJECTS, fallbackWorkspace: 'default' };
  check(
    'projectRoot configured: the workspace opens in <projectRoot>/<name>',
    resolveSessionDir(rooted, homed) === path.join(PROJECTS, 'sorrel'),
    resolveSessionDir(rooted, homed)
  );

  const pinned = { workspaces: [sorrel], sessionDirs: { sorrel: BUILDING } };
  check('sessionDirs.<workspace> still overrides both', resolveSessionDir(pinned, sorrel) === BUILDING, resolveSessionDir(pinned, sorrel));

  // `~/…` is the form lib/newspace.js writes. bc-obucr.9: read raw it was "missing".
  check(
    'sessionDirs written as ~ resolves to the home directory',
    resolveSessionDir({ workspaces: [sorrel], sessionDirs: { sorrel: '~' } }, sorrel) === os.homedir(),
    resolveSessionDir({ workspaces: [sorrel], sessionDirs: { sorrel: '~' } }, sorrel)
  );
  const underHome = path.relative(os.homedir(), HERE);
  if (underHome && !underHome.startsWith('..') && !path.isAbsolute(underHome)) {
    const tilded = `~/${underHome}`;
    check(
      'sessionDirs written as ~/<dir> resolves to that real directory',
      resolveSessionDir({ workspaces: [sorrel], sessionDirs: { sorrel: tilded } }, sorrel) === HERE,
      resolveSessionDir({ workspaces: [sorrel], sessionDirs: { sorrel: tilded } }, sorrel)
    );
  }

  refusal(
    'and sessionDirs pointing at a missing directory still refuses',
    () => resolveSessionDir({ workspaces: [sorrel], sessionDirs: { sorrel: path.join(tmp, 'gone') } }, sorrel),
    'points at a missing directory'
  );

  // The bead is the new argument, and a workspace that is one repo must ignore it
  // completely — including a bead carrying a label that means something elsewhere.
  check(
    'a bead makes no difference to a workspace with no approved list',
    resolveSessionDir(plain, sorrel, bead(repoLabel('as'))) === path.join(BEADS, 'sorrel'),
    resolveSessionDir(plain, sorrel, bead(repoLabel('as')))
  );

  // A workspace named in `repos` but with nothing approved is still one repo: the block
  // is opt-in by content, not by presence, and half-written config must not move it.
  const empty = { workspaces: [sorrel], repos: { sorrel: { root: ROOT, approved: [] } } };
  check(
    'an empty approved list is not a multi-repo workspace',
    resolveSessionDir(empty, sorrel) === path.join(BEADS, 'sorrel'),
    resolveSessionDir(empty, sorrel)
  );
}

/* --------------------------------------- 2. a bead resolves to the repo it names */

console.log('\na Northwind bead opens in the checkout it is about');

{
  const cfg = withRepos();

  check(
    'repo:bs → bookings-service, because that checkout says it is `bs`',
    resolveSessionDir(cfg, northwind, bead(repoLabel('bs'))) === BUILDING,
    resolveSessionDir(cfg, northwind, bead(repoLabel('bs')))
  );
  check(
    'other labels on the bead are ignored',
    resolveSessionDir(cfg, northwind, bead('northwind', 'multi-repo', 'repo:bs', 'human')) === BUILDING
  );
  check(
    'the label is matched case-insensitively, like the tokens are',
    resolveSessionDir(cfg, northwind, bead('Repo:BS')) === BUILDING,
    resolveSessionDir(cfg, northwind, bead('Repo:BS'))
  );

  const { dir, repo } = resolveSessionRepo(cfg, northwind, bead('repo:bs'));
  check(
    'resolveSessionRepo hands back which repo it was, so a caller can name it',
    dir === BUILDING && repo?.name === 'bookings-service' && repo?.token === 'bs',
    JSON.stringify({ dir, repo })
  );
  check('and null for a workspace that is one repo', resolveSessionRepo({ workspaces: [sorrel] }, sorrel).repo === null);

  check(
    'a bead carrying no repo: label belongs to the default repo',
    resolveSessionDir(cfg, northwind, bead('northwind', 'human')) === ARCHITECTURE,
    resolveSessionDir(cfg, northwind, bead('northwind', 'human'))
  );
  check('no bead at all is the same answer — the question is about the workspace', resolveSessionDir(cfg, northwind) === ARCHITECTURE);
  check('a bare token string is accepted where a bead would go', resolveSessionDir(cfg, northwind, 'bs') === BUILDING);
}

/* ------------------------------------------- 3. and every other answer is a refusal */

console.log('\nand nothing is guessed at');

{
  const cfg = withRepos();

  refusal(
    'a token no approved repo declares refuses — it does NOT become architecture',
    () => resolveSessionDir(cfg, northwind, bead('repo:ws')),
    'no approved northwind repo declares the service token "ws"'
  );
  refusal(
    'a token two approved repos declare refuses, and names both',
    () => resolveSessionDir(cfg, northwind, bead('repo:as')),
    'atrium-service',
    'audio-service',
    'will not guess'
  );
  refusal(
    'two different repo: labels refuse rather than taking the first',
    () => resolveSessionDir(cfg, northwind, bead('repo:bs', 'repo:architecture')),
    'carries 2 service tokens'
  );
  check(
    'but the same token twice is one answer written twice',
    resolveSessionDir(cfg, northwind, bead('repo:bs', 'repo:BS')) === BUILDING
  );
  refusal(
    'a bare repo: label refuses — it must not read as an unlabelled bead',
    () => resolveSessionDir(cfg, northwind, bead('repo:')),
    'bare "repo:" label'
  );
  refusal(
    'and with no default set, a bead naming nothing refuses too',
    () => resolveSessionDir({ ...withRepos(), repos: { northwind: { root: ROOT, approved: ['atrium-service', 'bookings-service'] } } }, northwind),
    'does not name a repo that resolved'
  );

  // The unapproved checkout is on disk and declares `ws`; the refusal above is the proof
  // that approval, not the directory, is what makes a repo reachable.
  check('the unlisted checkout is on disk, so that refusal was about approval', fs.existsSync(path.join(ROOT, 'webhook-service')));
}

/* -------------------------------------------------- 4. beadToken on its own */

console.log('\nbeadToken');

{
  assert.deepEqual(beadToken(null), { token: '', problem: null });
  assert.deepEqual(beadToken({ labels: ['human'] }), { token: '', problem: null });
  assert.deepEqual(beadToken({ labels: ['repo:as'] }), { token: 'as', problem: null });
  assert.deepEqual(beadToken('as'), { token: 'as', problem: null });
  ok('no bead, no label, one label and a bare string all answer {token, problem}');
  check('a bead with no labels array at all is not a crash', beadToken({ id: 'cl-1' }).token === '');
  check('and repoLabel is the one spelling', repoLabel('as') === 'repo:as' && repoLabel(' as ') === 'repo:as');
}

/* ------------------------------------- 5. sessionDirs and an approved list disagree */

console.log('\nwhen the config says two things');

{
  const cfg = withRepos({ sessionDirs: { northwind: ARCHITECTURE } });
  check(
    'the repo the bead named wins over the sessionDirs pin',
    resolveSessionDir(cfg, northwind, bead('repo:bs')) === BUILDING,
    resolveSessionDir(cfg, northwind, bead('repo:bs'))
  );
  const warned = repoWarnings(cfg).filter((w) => w.includes('sessionDirs.northwind'));
  check('and the contradiction is a warning at load, not a surprise at 3am', warned.length === 1, JSON.stringify(repoWarnings(cfg)));
  check('a workspace with no approved list gets no such warning', !repoWarnings({ sessionDirs: { sorrel: BUILDING } }).length);
}

/* ------------------------------------------------ 6. ownWorkspace runs it backwards */

console.log('\nthe reverse map (lib/deploy.js)');

{
  const cfg = withRepos();
  check('the default repo maps back to the workspace', ownWorkspace(cfg, ARCHITECTURE) === 'northwind');
  check(
    'and so does an approved repo that is NOT the default — the whole point',
    ownWorkspace(cfg, BUILDING) === 'northwind',
    String(ownWorkspace(cfg, BUILDING))
  );
  check('a repo sharing a duplicate token still maps back — it is approved, it is the workspace', ownWorkspace(cfg, AUDIT) === 'northwind');
  check('an unapproved checkout under the same root maps to nothing', ownWorkspace(cfg, path.join(ROOT, 'webhook-service')) === null);
  check('and a single-repo workspace still maps by its session directory', ownWorkspace({ workspaces: [sorrel] }, path.join(BEADS, 'sorrel')) === 'sorrel');
}

/* --------------------- 7. workspaceFor without projectRoot — the session's workspace */

console.log('\nworkspaceFor with no projectRoot (lib/claude.js)');

{
  // bc-obucr.9: on the Ubuntu box (no projectRoot) this answered null for every session,
  // and every advocate filters its sessions by it — so none was ever reaped or adopted.
  const { workspaceFor } = await import(LIB('claude.js'));
  const studioHome = path.join(tmp, 'checkouts', 'studio');
  const studio = { name: 'studio', dir: path.join(BEADS, 'studio', '.beads') };
  const cfg = { workspaces: [sorrel, studio], sessionDirs: { studio: studioHome } };
  check('the workspace home itself maps to its workspace', workspaceFor(cfg, path.join(BEADS, 'sorrel')) === 'sorrel');
  check(
    'a worktree under a sessionDirs pin maps to the pinned workspace',
    workspaceFor(cfg, path.join(studioHome, '.claude', 'worktrees', 'st-u1c')) === 'studio',
    String(workspaceFor(cfg, path.join(studioHome, '.claude', 'worktrees', 'st-u1c')))
  );
  check('a sibling with the home as a name prefix does not', workspaceFor(cfg, `${studioHome}-other`) === null);
  check('a directory outside every home maps to nothing — never the home directory catch-all', workspaceFor(cfg, os.homedir()) === null);
  const nested = { workspaces: [sorrel, studio], sessionDirs: { studio: path.join(BEADS, 'sorrel', 'inner') } };
  check(
    'the deepest home wins when one sits inside another',
    workspaceFor(nested, path.join(BEADS, 'sorrel', 'inner', 'x')) === 'studio',
    String(workspaceFor(nested, path.join(BEADS, 'sorrel', 'inner', 'x')))
  );
}

forgetRepos();
await cleanupTmp(tmp);

console.log(failures ? `\n${failures} failed` : '\nall good');
process.exit(failures ? 1 : 0);
