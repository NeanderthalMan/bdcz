#!/usr/bin/env node
/**
 * An account's project list — picked from everything under `projectRoot`, edited one
 * project at a time from the app. bc-kxnox.
 *
 *     node test/accountprojects.mjs
 *
 * The bug that started it: a bead-space served on this machine but outside the one
 * account was hidden from the space picker, and "＋ Add a bead-space" then refused it as
 * already existing — a project you could neither see nor add. What has to hold now:
 *
 * - The candidates are the checkouts under the project folder, and not the worktrees
 *   beside them (a `.git` *file*), which outnumber them five to one on a busy machine.
 * - A bead-space outside the folder is still a candidate, or it is the one thing no
 *   account could be given.
 * - Adding or removing one project leaves the rest of the account alone, and taking one
 *   off an account that owns everything writes the rest down rather than emptying it.
 * - The roster hands the form the list *as written*, so a project with no bead-space yet
 *   survives being edited and saved.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupTmp } from './helpers/tmp.mjs';
import { listProjects, projectRows } from '../lib/projects.js';
import { accountRoster, withProject } from '../lib/accounts.js';

let failures = 0;
let ran = 0;
const check = (name, cond, detail = '') => {
  ran += 1;
  if (cond) return console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  failures += 1;
  console.log(`  \x1b[31m✗\x1b[0m ${name}`);
  if (detail) console.log(`      ${detail}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-accountprojects-'));
const root = path.join(tmp, 'projects');
const mk = (name, git) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  if (git === 'dir') fs.mkdirSync(path.join(dir, '.git'));
  if (git === 'file') fs.writeFileSync(path.join(dir, '.git'), 'gitdir: /elsewhere\n');
};
mk('alpha', 'dir');
mk('beta', 'dir');
mk('alpha-wt-123', 'file');
mk('notes', null);
mk('.hidden', 'dir');
fs.writeFileSync(path.join(root, 'README'), 'not a directory');

/* ------------------------------------------------------------------ candidates */

{
  const names = listProjects(root).map((p) => p.name);
  check('a checkout is a project and a worktree is not', names.join() === 'alpha,beta', names.join());
  check('a directory with no .git is not a project', !names.includes('notes'));
  check('an unreadable or absent root is no projects, not an error', listProjects(path.join(tmp, 'nope')).length === 0 && listProjects(null).length === 0);

  const rows = projectRows(root, ['beta', 'slack-only']);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  check('a project with a bead-space says so', by.beta.project && by.beta.beadspace);
  check('a project with no bead-space yet is still offered', by.alpha.project && !by.alpha.beadspace);
  check('a bead-space outside the folder is still offered', by['slack-only'] && !by['slack-only'].project && by['slack-only'].beadspace);
  check('rows are sorted and each name appears once', rows.map((r) => r.name).join() === 'alpha,beta,slack-only');
}

/* ------------------------------------------------------------------ the toggle */

const cfg = {
  accounts: [
    { email: 'me@home.example', label: 'Personal', workspaces: ['beta'], repos: { beta: ['x'] } },
    { email: 'me@work.example', label: 'Work', workspaces: ['*'] },
  ],
};
const known = ['alpha', 'beta', 'gamma'];

{
  const added = withProject(cfg, 'me@home.example', 'studio', true, { known });
  check('adding puts the project on the list', added[0].workspaces.join() === 'beta,studio');
  check('adding leaves the label and the repo narrowing alone', added[0].label === 'Personal' && added[0].repos.beta[0] === 'x');
  check('adding twice does not list it twice', withProject({ accounts: added }, 'me@home.example', 'studio', true, { known })[0].workspaces.length === 2);
  check('removing takes it off', withProject(cfg, 'me@home.example', 'beta', false, { known })[0].workspaces.length === 0);
  check('the other account is untouched', added[1].email === 'me@work.example');
  const fromAll = withProject(cfg, 'me@work.example', 'beta', false, { known });
  check('taking one off an everything-account writes the rest down', fromAll[1].workspaces.join() === 'alpha,gamma', JSON.stringify(fromAll[1]));
  check('adding to an everything-account changes nothing', withProject(cfg, 'me@work.example', 'beta', true, { known })[1].workspaces.join() === '*');
  check('an unknown account is refused', withProject(cfg, 'nobody@x.example', 'beta', true, { known }) === null);
  check('the wildcard cannot be added as a project', withProject(cfg, 'me@home.example', '*', true, { known }) === null);
}

/* ------------------------------------------------------------------ the roster */

{
  const roster = accountRoster({ accounts: [{ email: 'me@home.example', workspaces: ['beta', 'studio'] }] }, {}, known);
  check('the scoped list holds only what is served', roster[0].workspaces.join() === 'beta');
  check('the list as written keeps a project with no bead-space yet', roster[0].listed.join() === 'beta,studio');
  const all = accountRoster({ accounts: [{ email: 'me@home.example' }] }, {}, known);
  check('an everything-account has no written list', all[0].listed === null && all[0].everything);
}

await cleanupTmp(tmp);
console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
