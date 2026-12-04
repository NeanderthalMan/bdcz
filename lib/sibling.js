/**
 * `lib/sibling.js` — a fresh, locked, rule-conforming worktree in a sibling Northwind repo.
 *
 * cl-rg87.4. A session rooted in `architecture` whose code is in another service repo cannot
 * use `EnterWorktree`, so six sessions ran `git worktree add` by hand and no two did it the
 * same way: some named the local branch after the PR branch (which stops every other
 * checkout of it), one used `-f` because a dead worktree held the PR branch, and whether the
 * worktree was locked varied. This is the one spelling.
 *
 *   - the local branch is always `worktree-<slug>-<tag>`, never the PR branch's name;
 *   - `--at <PR branch>` starts from `origin/<PR branch>` and sets the branch's upstream to
 *     `origin/<PR branch>`, so a plain `git push` lands there (push.default=upstream);
 *   - with no `--at` it starts from `origin/main` and is created `--no-track`, so a plain push
 *     can never aim at main;
 *   - because the branch is new, nothing ever needs `worktree add -f`;
 *   - it is locked, with the bead and session in the reason.
 *
 * It never throws for an expected refusal: `createSibling` returns `{ ok:false, code, error }`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const DEFAULT_ROOT = path.join(os.homedir(), 'northwind.dev');

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

const refuse = (error, code = 2) => ({ ok: false, code, error });

export function slugOk(s) {
  return typeof s === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(s) && !s.includes('..');
}

/**
 * @param {{root?:string, repo:string, slug:string, at?:string, bead?:string,
 *          fetch?:boolean, session?:string, tag?:string}} o
 */
export function createSibling(o) {
  const root = o.root || DEFAULT_ROOT;
  if (!o.repo || !slugOk(o.repo)) return refuse(`bad repo name ${JSON.stringify(o.repo)}`);
  if (!slugOk(o.slug)) return refuse(`bad slug ${JSON.stringify(o.slug)} — letters, digits, . _ - only`);
  const repoDir = path.join(root, o.repo);
  if (!fs.existsSync(path.join(repoDir, '.git'))) return refuse(`${repoDir} is not a git checkout`);
  const top = git(repoDir, ['rev-parse', '--show-toplevel']);
  // Always work from the main checkout, whichever of its worktrees the name resolves to.
  const common = git(repoDir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!top.ok || !common.ok) return refuse(`${repoDir}: ${top.err || common.err}`);
  const main = path.dirname(common.out);

  let fetched = true;
  let fetchNote = null;
  if (o.fetch !== false) {
    const f = git(main, ['fetch', '-q', 'origin']);
    if (!f.ok) { fetched = false; fetchNote = f.err.split('\n')[0] || 'git fetch failed'; }
  }

  // Resolve the start point and, if --at names a branch on origin, the push target.
  let start = 'origin/main';
  let pushTarget = null;
  if (o.at) {
    const asBranch = git(main, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${o.at}^{commit}`]);
    if (asBranch.ok) { start = `origin/${o.at}`; pushTarget = o.at; }
    else {
      const asRef = git(main, ['rev-parse', '--verify', '-q', `${o.at}^{commit}`]);
      if (!asRef.ok) return refuse(`--at ${o.at}: no such branch on origin or ref in ${o.repo}${fetched ? '' : ` (fetch failed: ${fetchNote})`}`);
      start = o.at;
    }
  }
  const startRes = git(main, ['rev-parse', '--verify', '-q', `${start}^{commit}`]);
  if (!startRes.ok) return refuse(`cannot resolve ${start} in ${o.repo}${fetched ? '' : ` (fetch failed: ${fetchNote})`}`);

  const wtRoot = path.join(main, '.claude', 'worktrees');
  fs.mkdirSync(wtRoot, { recursive: true });

  let name; let branch; let wtPath;
  for (let n = 0; n < 20; n += 1) {
    const tag = (n === 0 && o.tag) || crypto.randomBytes(2).toString('hex').slice(0, 3);
    name = `${o.slug}-${tag}`;
    branch = `worktree-${name}`;
    wtPath = path.join(wtRoot, name);
    const branchTaken = git(main, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).ok;
    if (!branchTaken && !fs.existsSync(wtPath)) break;
    name = null;
  }
  if (!name) return refuse('could not find an unused worktree name', 1);

  const add = git(main, ['worktree', 'add', '-q', '--no-track', '-b', branch, wtPath, start]);
  if (!add.ok) return refuse(`git worktree add failed: ${add.err}`, 1);

  if (pushTarget) {
    git(wtPath, ['config', `branch.${branch}.remote`, 'origin']);
    git(wtPath, ['config', `branch.${branch}.merge`, `refs/heads/${pushTarget}`]);
  }

  const session = o.session || process.env.CLAUDE_SESSION_ID || `pid ${process.ppid}`;
  const reason = `${o.bead || 'no bead'} / session ${session}`;
  const lock = git(main, ['worktree', 'lock', wtPath, '--reason', reason]);

  const head = git(wtPath, ['log', '-1', '--format=%h%x09%s']).out.split('\t');
  const behind = git(wtPath, ['rev-list', '--count', 'HEAD..origin/main']);
  return {
    ok: true,
    code: 0,
    repo: o.repo,
    path: wtPath,
    branch,
    head: head[0] || '',
    subject: head.slice(1).join('\t'),
    start,
    pushTarget: pushTarget ? `HEAD:${pushTarget}` : null,
    behindMain: behind.ok ? Number(behind.out) : null,
    locked: lock.ok,
    lockReason: lock.ok ? reason : null,
    fetched,
    fetchNote,
    warnings: lock.ok ? [] : [`lock failed: ${lock.err}`],
  };
}
