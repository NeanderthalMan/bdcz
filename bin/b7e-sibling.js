#!/usr/bin/env node
/**
 * `b7e-sibling` — one call makes a fresh, locked, rule-conforming worktree in a sibling
 * Northwind service repo.
 *
 *   b7e-sibling compass-backend audit-step --at JIRA-6639-v3-audit-step --bead cl-2yae
 *   b7e-sibling data-management-service encrypted-paths --bead cl-7su.8
 *   b7e-sibling microservice-support x --json --root /some/other/parent
 *
 * cl-rg87.4 — see lib/sibling.js for the history (six sessions, six spellings of `git worktree
 * add`). This file is the argv parsing and the printing around `createSibling`.
 *
 * Exit codes: `0` created. `2` refused — bad usage, not a git checkout, or an unresolvable
 * `--at`; nothing was created. `1` git failed part-way.
 *
 * b7e-sibling is deliberately NOT on DEFAULT_TOOL_LIST, for the reason b7e-worktree is: it
 * writes (a branch, a worktree, a lock), and its occasion is a worker session, whose
 * `allowedTools` is the unrestricted CLI default. `dispatch` never creates worktrees.
 *
 * @grant excluded
 */
import '../lib/skillcall.js';
import { createSibling, DEFAULT_ROOT } from '../lib/sibling.js';

const USAGE = `usage: b7e-sibling <repo> <slug> [--at <PR branch | ref>] [--bead <id>] [--json] [--no-fetch] [--root <dir>]

  <repo>       a repo name under ${DEFAULT_ROOT}
  <slug>       what the work is, letters/digits/-; the worktree is <slug>-<tag>
  --at <ref>   start from origin/<PR branch> (push target becomes HEAD:<PR branch>), or from
               any other ref. Default: origin/main
  --bead <id>  recorded in the lock reason
  --no-fetch   skip 'git fetch origin'
  --root <dir> the directory holding the repos (default ${DEFAULT_ROOT})

Prints the worktree path, branch (worktree-<slug>-<tag>), HEAD, the push target, whether HEAD
is behind origin/main, and the lock. The local branch is never named after the PR branch.`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) { console.log(USAGE); process.exit(0); }

function fail(msg) { console.error(`b7e-sibling: ${msg}`); process.exit(2); }
const opts = { fetch: true };
const pos = [];
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  const val = () => { const v = argv[i + 1]; if (v === undefined) fail(`${a} needs a value`); i += 1; return v; };
  if (a === '--at') opts.at = val();
  else if (a === '--bead') opts.bead = val();
  else if (a === '--root') opts.root = val();
  else if (a === '--no-fetch') opts.fetch = false;
  else if (a === '--json') opts.json = true;
  else if (a.startsWith('--')) fail(`unknown flag ${a}`);
  else pos.push(a);
}
if (pos.length !== 2) fail('need exactly <repo> <slug>\n' + USAGE);
[opts.repo, opts.slug] = pos;

const r = createSibling(opts);
if (opts.json) { console.log(JSON.stringify(r, null, 2)); process.exit(r.code); }
if (!r.ok) fail(r.error);

console.log(`worktree  ${r.path}`);
console.log(`branch    ${r.branch}`);
console.log(`head      ${r.head}  ${r.subject}  (from ${r.start})`);
console.log(`push      ${r.pushTarget ? `git push -u origin ${r.pushTarget}  (upstream set; plain git push lands there)` : 'no PR branch named — publish with: git push -u origin HEAD:<PR-branch>'}`);
console.log(r.behindMain ? `behind    HEAD is ${r.behindMain} commit(s) behind origin/main` : 'behind    not behind origin/main');
console.log(r.locked ? `locked    ${r.lockReason}` : 'locked    NO — lock failed');
if (!r.fetched) console.log(`fetch     FAILED (${r.fetchNote}) — start point may be stale`);
for (const w of r.warnings) console.error(`b7e-sibling: ${w}`);
process.exit(0);
