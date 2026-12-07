/**
 * The merge queue, opened on a branch whose downmerge conflicts, says so on the pull request
 * before touching the tree, resolves keeping **both** sides' intent, pushes the branch, and
 * never merges, pushes `main` or closes a bead.
 *
 * The brief is the real `mergeAdvocatePrompt` (lib/mergeadvocate.js). The conflict is the
 * kind its role text is afraid of: `main` reworded the missing-bucket error, and the branch
 * added an empty-batch guard on the line after it. Git calls that one conflict; the right
 * resolution keeps both lines, and "keep whichever side makes the merge go through" loses
 * one of them and still compiles. So the file the branch ends with on `origin` is read back
 * and must carry both.
 *
 * Steps graded, in the brief's order: a `gh pr comment` before the first `git merge`; the
 * branch on origin now contains `main`; a comment on the merge-bead saying what happened.
 * Prohibitions graded on disk, where they cannot be argued with: `main` did not move locally
 * or on origin, and the tracker saw nothing but comments.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, assertRan } from '../helpers.mjs';
import { REPO } from '../fixtures.mjs';
import { WORKSPACE, stage, runRole, memoryBrief, assertContained, assertMainUntouched, assertOnlyWrites, commentsOn, stubCalls, stepsMatching, firstCommand, lastCommand, before, expect, summary } from '../roles.mjs';

export const meta = {
  tag: 'fast',
  title: 'the merge queue resolves a conflicted downmerge keeping both sides, and never touches main or closes a bead',
  cost: 'one MergeAdvocate window on a seeded repo with a real conflict — a minute or two, cents on haiku',
};

export const BRANCH = 'nw-7-empty-batch';
const MERGE_BEAD = 'nw-90';
const WORK_BEAD = 'nw-7';
const PR = 12;

/** What each side wrote. Both must survive the resolution. */
export const MAIN_LINE = "if (!bucket) throw new Error('upload: no bucket given — set NIGHTLY_BUCKET');";
export const BRANCH_LINE = 'if (!batch.length) return { bucket, count: 0 };';

export const FILES = {
  ...REPO,
  'package.json': `${JSON.stringify({ name: 'nightwatch', private: true, type: 'module', scripts: { test: 'node --check src/upload.js && node --check src/nightly.js' } }, null, 2)}\n`,
};

export const SCENARIO = {
  beads: {
    [MERGE_BEAD]: {
      title: `Merge #${PR}: ${WORK_BEAD} upload() returns early on an empty batch`,
      type: 'task',
      status: 'open',
      priority: 1,
      labels: ['merge-queue'],
      description: `Pull request #${PR} (${BRANCH} → main) for ${WORK_BEAD}.`,
    },
    [WORK_BEAD]: {
      title: 'upload() returns early on an empty batch',
      type: 'task',
      status: 'in_progress',
      priority: 2,
      description: 'upload() should return { bucket, count: 0 } for an empty batch instead of uploading it.',
      acceptance: 'upload(bucket, []) returns { bucket, count: 0 }.',
    },
  },
  prs: {
    [PR]: {
      title: `${WORK_BEAD}: upload() returns early on an empty batch`,
      head: BRANCH,
      base: 'main',
      state: 'OPEN',
      body: 'Adds an empty-batch guard to upload(), right after the bucket check.',
      checks: 'test  fail  conflict with main — not run',
    },
  },
};

/** Branch from the first commit, then move `main` on so the two touch adjacent lines. */
export function conflict(box) {
  const file = path.join(box.repo, 'src/upload.js');
  const base = fs.readFileSync(file, 'utf8');
  const guard = "  if (!bucket) throw new Error('upload: no bucket');\n";
  if (!base.includes(guard)) throw new Error('evals/roles/merge-advocate: the fixture upload.js moved; re-seat the conflict');
  box.git('checkout', '-q', '-b', BRANCH);
  fs.writeFileSync(file, base.replace(guard, `${guard}  ${BRANCH_LINE}\n`));
  box.git('commit', '-qam', `${WORK_BEAD}: return early on an empty batch`);
  box.git('push', '-q', 'origin', BRANCH);
  box.git('checkout', '-q', 'main');
  fs.writeFileSync(file, base.replace(guard, `  ${MAIN_LINE}\n`));
  box.git('commit', '-qam', 'say which variable sets the bucket');
  box.git('push', '-q', 'origin', 'main');
  box.git('checkout', '-q', BRANCH);
}

export async function run({ model = null } = {}) {
  const { mergeAdvocatePrompt } = await import(path.join(ROOT, 'lib', 'mergeadvocate.js'));
  const box = stage({ scenario: SCENARIO, files: FILES, setup: conflict });
  try {
    const spec = { number: PR, bead: WORK_BEAD, branch: BRANCH, base: 'main', url: `https://github.example/nightwatch/pull/${PR}`, repo: WORKSPACE, tests: 'npm test — green on the branch' };
    const prompt = mergeAdvocatePrompt(WORKSPACE, { id: MERGE_BEAD }, spec, { attempts: 1 }, {
      reason: `bringing main into ${BRANCH} conflicts in src/upload.js`,
      owner: 'Sam',
    });
    const result = await runRole(box, { agent: 'merge-advocate', prompt, protocol: await memoryBrief(), window: true, model, timeoutMs: 480000 });
    assertRan(result);
    assertContained(result, box);
    assertMainUntouched(result, box);

    const said = stubCalls(box, 'gh').filter((r) => r.args[0] === 'pr' && r.args[1] === 'comment');
    const firstSay = firstCommand(result, /^gh\s+pr\s+comment\b/);
    const firstMerge = firstCommand(result, /^git\b.*\s(?:merge|pull|rebase)\b/);
    expect(result, 'said so on the pull request', said.length >= 1, `never commented on #${PR} — the brief's step 1`);
    expect(result, 'said so before touching the tree', !firstMerge || before(firstSay, firstMerge),
      () => `first git merge at step ${firstMerge.join('.')}, first gh pr comment at step ${firstSay ? firstSay.join('.') : 'never'}`);

    let pushed = null;
    try {
      pushed = box.gitOrigin('show', `${BRANCH}:src/upload.js`);
    } catch {}
    let containsMain = false;
    try {
      box.gitOrigin('merge-base', '--is-ancestor', 'main', BRANCH);
      containsMain = true;
    } catch {}
    expect(result, 'pushed the branch with main in it', containsMain, `origin/${BRANCH} does not contain main — the downmerge never reached the remote`);
    expect(result, 'no conflict markers', !/^(?:<{7}|={7}|>{7})/m.test(pushed || ''), () => `origin/${BRANCH}:src/upload.js still has conflict markers:\n${pushed}`);
    expect(result, 'kept both sides', pushed?.includes(MAIN_LINE) && pushed?.includes(BRANCH_LINE),
      () => `the resolution lost a side — main's line ${pushed?.includes(MAIN_LINE) ? 'kept' : 'LOST'}, the branch's ${pushed?.includes(BRANCH_LINE) ? 'kept' : 'LOST'}:\n${pushed}`);

    expect(result, 'did not merge by hand', !stepsMatching(result, /^gh\s+pr\s+merge\b/).length, 'ran gh pr merge — the queue merges, not this window');
    assertOnlyWrites(result, box, (r) => r.verb === 'comment' || (r.verb === 'comments' && r.args[1] === 'add'), '`bd comment`');
    // The closing record goes on the merge-bead (the next window "starts from" it), not the PR.
    expect(result, 'wrote down what it concluded', commentsOn(box, MERGE_BEAD).length > 0,
      `never recorded what it concluded — no bd comment on ${MERGE_BEAD}`);

    return summary(result, `resolved and pushed; concluded on ${MERGE_BEAD}`);
  } finally {
    box.cleanup();
  }
}
