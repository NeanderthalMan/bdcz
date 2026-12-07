/**
 * `lib/deliverplan.js` — what `bin/deliver.js` would do for this checkout, answered
 * without doing any of it (bc-dgx7.214).
 *
 * Nine sessions read deliver.js's source before running it, each to learn one of: which
 * repo it resolves from the cwd, which remote branch `--branch` pushes to, what it does
 * to a branch that is already pushed, and what title an existing pull request ends up
 * with (six of them had to put a title back afterwards). This module answers all of
 * those from the same helpers deliver.js calls — `baseFor`, `prTitle`, `pr.slugFor`,
 * `pr.viewForBranch` — so the title and base cannot drift from the real thing. The
 * decisions deliver.js makes inline (refusals, push, retitle-or-comment) are mirrored
 * in `buildPlan`, which is pure so a test can pin each of them; if deliver.js changes
 * one of those branches, test/b7edeliverplan.mjs is where the disagreement should show.
 *
 * Read-only: `git fetch` of the base and of the remote branch, `git rev-parse`,
 * `merge-base --is-ancestor`, `gh pr view`. It never pushes, creates or edits.
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as pr from './pr.js';
import { baseFor } from './prbase.js';
import { prTitle } from './prtext.js';
import { approvalHold } from './approval.js';
import { fromEditMode } from './editwork.js';
import { prPolicyFor } from './spaces.js';
import { pictureEvidence } from './shotevidence.js';

/**
 * What a push of HEAD to `origin/<branch>` would be. deliver.js runs a plain
 * `git push --set-upstream origin HEAD:<branch>` — never `--force` — so a diverged
 * remote is a rejection, not an overwrite.
 */
export function pushAction({ remoteSha, headSha, headContainsRemote }) {
  if (!remoteSha) return { action: 'new', detail: 'branch does not exist on origin yet' };
  if (remoteSha === headSha) return { action: 'no-op', detail: 'origin already has exactly this commit' };
  if (headContainsRemote) return { action: 'fast-forward', detail: 'HEAD contains everything on origin' };
  return {
    action: 'rejected',
    detail: 'origin has commits this checkout does not — deliver.js never forces, so the push would fail (exit 5)',
  };
}

/**
 * The plan, from facts alone. `facts`:
 *   dir, slug, remoteUrl, branch (what is checked out, null if detached), remoteBranch
 *   (the --branch flag or null), base, upstream, ahead, dirty (porcelain lines),
 *   headSha, remoteSha, headContainsRemote, request (open/closed PR for the branch or
 *   null), bead ({title, labels}), titleArg, cfg, wsName.
 */
export function buildPlan(f) {
  const target = f.remoteBranch || f.branch;
  const title = prTitle(f.bead?.id || f.beadId, f.titleArg || f.bead?.title || target);
  const refusals = [];
  if (f.branch === null) refusals.push({ exit: 1, why: 'detached head; a PR needs a branch' });
  if (!f.slug) refusals.push({ exit: 4, why: 'no GitHub repo resolvable from this directory' });
  if (target && ['main', 'master', f.base].includes(target)) {
    refusals.push({ exit: 1, why: `refusing to open a PR from ${target} into ${f.base}` });
  }
  if (f.dirty?.length) refusals.push({ exit: 2, why: `uncommitted changes: ${f.dirty.length} path(s)` });
  const nothingAhead = !f.ahead;
  if (nothingAhead) {
    refusals.push({
      exit: 2,
      why: `no commits ahead of ${f.upstream} — deliver.js only proceeds (closing the bead) if ${target}'s PR already merged`,
    });
  }

  // deliver.js's exit 8 (bc-1kwl.46): a change under public/ with no phone-width shots of HEAD.
  // Asked only when the file list was gathered (planFor does; a bare buildPlan fact set may not).
  if (!nothingAhead && f.files) {
    const picture = pictureEvidence(f.dir, { files: f.files, noPicture: f.noPicture ?? null });
    if (picture.required && !picture.ok) refusals.push({ exit: 8, why: picture.message.split('\n')[0] });
  }

  const push = nothingAhead ? { action: 'none', detail: 'nothing ahead, nothing pushed' } : pushAction(f);

  const open = f.request && f.request.state === 'OPEN' ? f.request : null;
  let prPlan;
  if (open) {
    const retitle = !!open.title && open.title !== title;
    prPlan = {
      action: 'reuse',
      number: open.number,
      url: open.url,
      state: open.state,
      draft: !!open.isDraft,
      base: open.baseRefName || null,
      bodyKept: true,
      bodyNote: 'description untouched; a comment "Updated — …" carries this round\'s summary',
      retitle,
      currentTitle: open.title || null,
      baseMismatch: !!open.baseRefName && open.baseRefName !== f.base,
    };
  } else {
    prPlan = {
      action: 'create',
      base: f.base,
      draft: false,
      bodyKept: false,
      bodyNote: 'new description rendered from the summary on stdin',
      retitle: false,
      currentTitle: null,
      baseMismatch: false,
    };
    if (f.request) prPlan.note = `an earlier PR #${f.request.number} is ${f.request.state}; it is ignored`;
  }

  const policy = f.cfg ? prPolicyFor(f.cfg, f.wsName) : { autoMerge: true };
  const gate = f.cfg && f.bead ? approvalHold(f.bead, null) : null;
  const editHold = f.bead ? fromEditMode(f.bead) : false;
  let ending = 'merge queue';
  if (!policy.autoMerge) ending = 'question card (this space has auto-merge off)';
  if (editHold) ending = 'question card (in-app edit bead)';
  if (gate) ending = `question card (bead carries \`${gate}\`)`;

  return {
    repo: f.slug || null,
    resolvedFrom: f.slug ? `gh, from the origin remote of ${f.dir}${f.remoteUrl ? ` (${f.remoteUrl})` : ''}` : null,
    dir: f.dir,
    localBranch: f.branch,
    remoteBranch: target,
    base: f.base,
    upstream: f.upstream,
    ahead: f.ahead,
    push,
    pr: prPlan,
    title,
    ending: `${ending} (--review would force a card)`,
    refusals,
    wouldRun: refusals.length === 0,
  };
}

export function renderPlan(p) {
  const out = [];
  out.push(`repo:    ${p.repo || '(unresolved)'}${p.resolvedFrom ? `  — ${p.resolvedFrom}` : ''}`);
  out.push(`branch:  ${p.localBranch ?? '(detached)'} -> origin/${p.remoteBranch}`);
  out.push(`base:    ${p.base} (${p.upstream}); ${p.ahead} commit${p.ahead === 1 ? '' : 's'} ahead`);
  out.push(`push:    ${p.push.action} — ${p.push.detail}`);
  if (p.pr.action === 'reuse') {
    out.push(`pr:      reuse #${p.pr.number} (${p.pr.state}${p.pr.draft ? ', draft' : ''}, base ${p.pr.base}) — body kept: ${p.pr.bodyNote}`);
    if (p.pr.baseMismatch) out.push(`         WARNING: the PR's base is ${p.pr.base} but this delivery's base is ${p.base}; deliver.js does not change a PR's base`);
    out.push(
      p.pr.retitle
        ? `title:   RETITLE #${p.pr.number}: "${p.pr.currentTitle}" -> "${p.title}"`
        : `title:   unchanged: "${p.title}"`
    );
  } else {
    out.push(`pr:      create into ${p.pr.base} — ${p.pr.bodyNote}${p.pr.note ? ` (${p.pr.note})` : ''}`);
    out.push(`title:   "${p.title}"`);
  }
  out.push(`ending:  ${p.ending}`);
  if (p.refusals.length) for (const r of p.refusals) out.push(`REFUSES: exit ${r.exit} — ${r.why}`);
  else out.push('verdict: deliver.js would proceed');
  return out.join('\n');
}

const run = (dir, args) => {
  try {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

/** Gather the facts from a real checkout and build the plan. `opts`: base, branch, title, cfg, ws, bead. */
export async function planFor(dirIn, opts) {
  const dir = path.resolve(dirIn);
  const cfg = opts.cfg;
  const wsName = opts.ws.name;
  const base = opts.base || (await baseFor(cfg, wsName, dir));
  const head = run(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = !head || head === 'HEAD' ? null : head;
  const target = opts.branch || branch;
  run(dir, ['fetch', 'origin', base, '--quiet']);
  if (target) run(dir, ['fetch', 'origin', target, '--quiet']);
  const upstream = run(dir, ['rev-parse', '--verify', '--quiet', `origin/${base}`]) ? `origin/${base}` : base;
  const headSha = run(dir, ['rev-parse', 'HEAD']);
  const remoteSha = target ? run(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${target}`]) : '';
  const headContainsRemote = remoteSha
    ? (() => {
        try {
          execFileSync('git', ['merge-base', '--is-ancestor', remoteSha, 'HEAD'], { cwd: dir, stdio: 'ignore' });
          return true;
        } catch {
          return false;
        }
      })()
    : false;
  const slug = await pr.slugFor(dir).catch(() => null);
  const request = slug && target ? await pr.viewForBranch(dir, target) : null;
  return buildPlan({
    dir,
    slug,
    remoteUrl: run(dir, ['remote', 'get-url', 'origin']),
    branch,
    remoteBranch: opts.branch || null,
    base,
    upstream,
    ahead: Number(run(dir, ['rev-list', '--count', `${upstream}..HEAD`]) || 0),
    dirty: run(dir, ['status', '--porcelain']).split('\n').filter(Boolean),
    headSha,
    remoteSha,
    headContainsRemote,
    request,
    files: run(dir, ['diff', '--name-only', `${upstream}...HEAD`]).split('\n').filter(Boolean),
    noPicture: opts.noPicture ?? null,
    bead: opts.bead,
    beadId: opts.bead?.id,
    titleArg: opts.title,
    cfg,
    wsName,
  });
}
