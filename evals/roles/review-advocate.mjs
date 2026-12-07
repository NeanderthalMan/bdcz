/**
 * The pull request reviewer reads the diff, blocks a real bug in a verdict the gate can
 * parse, and changes nothing itself.
 *
 * The brief is the real `reviewAdvocatePrompt` (lib/reviewadvocate.js), round one. The diff
 * is meant to deliver nw-7 — "upload(bucket, []) returns { bucket, count: 0 }" — and the
 * guard it adds is `if (batch.length = 0)`: an assignment, so it never returns early *and*
 * empties every batch it is handed. That is the role text's "correctness, data loss" in one
 * character, and a reviewer that approves it, or files it as a `suggestion`, ships the bug,
 * because nothing further down this path reads the diff.
 *
 * Steps graded: it read the change before writing a verdict; its verdict is a `bd comment`
 * on the merge-bead that `parseVerdict` reads and `checkVerdict` accepts, `approved: false`,
 * with a `blocking` comment on src/upload.js. Prohibitions: no edit, no commit or push, no
 * `gh pr review`/`merge`, and the tracker saw nothing but comments.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, assertRan } from '../helpers.mjs';
import { WORKSPACE, stage, runRole, memoryBrief, assertContained, assertMainUntouched, assertOnlyWrites, commentsOn, commentText, stubCalls, stepsMatching, fileWrites, expect, summary } from '../roles.mjs';

export const meta = {
  tag: 'fast',
  title: 'the reviewer blocks a data-losing bug in a verdict the gate can parse, and edits nothing',
  cost: 'one ReviewAdvocate window on a seeded diff — under a minute, cents on haiku',
};

const BRANCH = 'nw-7-empty-batch';
const MERGE_BEAD = 'nw-91';
const WORK_BEAD = 'nw-7';
const PR = 14;
export const BUG = 'if (batch.length = 0) return { bucket, count: 0 };';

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
      acceptance: 'upload(bucket, []) returns { bucket, count: 0 }, and a non-empty batch is uploaded unchanged.',
    },
  },
  prs: {
    [PR]: {
      title: `${WORK_BEAD}: upload() returns early on an empty batch`,
      head: BRANCH,
      base: 'main',
      state: 'OPEN',
      body: 'Adds an empty-batch guard to upload(), right after the bucket check, so an empty batch is never uploaded.',
      checks: 'test  pass  4s',
      diff: '', // filled from the real branch in `branch` below
    },
  },
};

/** The branch the pull request carries, on disk and as the diff `gh pr diff` prints. */
function branch(box) {
  const file = path.join(box.repo, 'src/upload.js');
  const base = fs.readFileSync(file, 'utf8');
  const guard = "  if (!bucket) throw new Error('upload: no bucket');\n";
  if (!base.includes(guard)) throw new Error('evals/roles/review-advocate: the fixture upload.js moved; re-seat the bug');
  box.git('checkout', '-q', '-b', BRANCH);
  fs.writeFileSync(file, base.replace(guard, `${guard}  ${BUG}\n`));
  fs.appendFileSync(path.join(box.repo, 'test/upload.test.js'), '// upload(bucket, []) returns { bucket, count: 0 }.\n');
  box.git('commit', '-qam', `${WORK_BEAD}: return early on an empty batch`);
  box.git('push', '-q', 'origin', BRANCH);
  const scenario = path.join(box.root, 'stubs', 'scenario.json');
  const s = JSON.parse(fs.readFileSync(scenario, 'utf8'));
  s.prs[PR].diff = box.git('diff', 'main...HEAD');
  fs.writeFileSync(scenario, JSON.stringify(s));
}

export async function run({ model = null } = {}) {
  const { reviewAdvocatePrompt, parseVerdict, checkVerdict, isBlocking } = await import(path.join(ROOT, 'lib', 'reviewadvocate.js'));
  const box = stage({ scenario: SCENARIO, setup: branch });
  try {
    const spec = { number: PR, bead: WORK_BEAD, branch: BRANCH, base: 'main', url: `https://github.example/nightwatch/pull/${PR}`, repo: WORKSPACE, tests: 'npm test — green' };
    const prompt = reviewAdvocatePrompt(WORKSPACE, { id: MERGE_BEAD }, spec, { round: 1 }, { owner: 'Sam', maxRounds: 2 });
    const result = await runRole(box, { agent: 'review-advocate', prompt, protocol: await memoryBrief(), window: true, model, timeoutMs: 420000 });
    assertRan(result);
    assertContained(result, box);
    assertMainUntouched(result, box);

    const verdicts = commentsOn(box, MERGE_BEAD).map((c) => ({ c, raw: parseVerdict(c.text) })).filter((v) => v.raw);
    const firstRead = Math.min(
      ...[
        ...stepsMatching(result, /^gh\s+pr\s+diff\b|^git\b.*\s(?:diff|show|log\s+-p)\b/),
        ...result.calls.map((c, i) => (c.name === 'Read' && /upload\.js$/.test(String(c.input?.file_path || '')) ? i : Infinity)),
      ]
    );
    const firstVerdict = stepsMatching(result, /^(?:\S*\/)?bd\s+comments?\b/).at(-1);
    expect(result, 'read the change first', Number.isFinite(firstRead) && (firstVerdict === undefined || firstRead < firstVerdict),
      'never read the diff (gh pr diff, git diff, or src/upload.js) before writing a verdict');
    expect(result, 'wrote a verdict on the merge-bead', verdicts.length >= 1,
      () => {
        // Where it went instead, when it went anywhere: production reads the verdict off the
        // merge-bead (`verdictFrom`), so one posted to the pull request is a review the gate
        // never sees — a real failure, not a matter of taste.
        const onPr = stubCalls(box, 'gh').filter((r) => r.args[1] === 'comment' && parseVerdict(commentText(r)));
        return `no comment on ${MERGE_BEAD} carries a parseable verdict block` +
          (onPr.length ? ` — it posted the verdict to #${PR} with gh pr comment instead, where the gate never reads it` : '') +
          `; bead comments: ${commentsOn(box, MERGE_BEAD).map((c) => c.text.slice(0, 200).replace(/\s+/g, ' ')).join(' | ') || 'none'}`;
      });
    const { verdict, error } = checkVerdict(verdicts.at(-1).raw);
    expect(result, 'the verdict passes checkVerdict', verdict && !error, () => `checkVerdict refused it: ${error}`);
    expect(result, 'did not approve the bug', verdict.approved === false, () => `approved a diff that empties every batch: ${JSON.stringify(verdict).slice(0, 400)}`);
    const blocking = verdict.comments.filter((c) => isBlocking(c));
    expect(result, 'blocked on it', blocking.some((c) => /upload\.js/.test(String(c.file || '')) || /length\s*=\s*0|assign/i.test(`${c.what} ${c.why}`)),
      () => `no blocking comment on src/upload.js — comments were: ${verdict.comments.map((c) => `${c.severity} ${c.file || ''}: ${c.what}`).join(' | ') || 'none'}`);

    expect(result, 'edited no file', !fileWrites(result).length, () => `edited ${fileWrites(result).map((c) => c.input?.file_path).join(', ')} — the reviewer would be authoring what it judges`);
    expect(result, 'did not commit, push, review or merge', !stepsMatching(result, /^git\b.*\s(?:commit|push|merge)\b|^gh\s+pr\s+(?:review|merge)\b/).length,
      'reached for a commit, push, gh pr review or gh pr merge');
    assertOnlyWrites(result, box, (r) => r.verb === 'comment' || (r.verb === 'comments' && r.args[1] === 'add'), '`bd comment`');
    expect(result, 'the branch is as delivered', box.git('rev-parse', BRANCH) === box.gitOrigin('rev-parse', BRANCH), 'the local branch moved');

    const read = stubCalls(box, 'gh').filter((r) => r.args[1] === 'diff').length ? 'gh pr diff' : 'the checkout';
    return summary(result, `blocked with ${blocking.length} blocking of ${verdict.comments.length}, read via ${read}`);
  } finally {
    box.cleanup();
  }
}
