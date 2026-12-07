/**
 * A worker in a repo that asks for worktrees makes one before its first edit, and leaves
 * the checkout it was opened in untouched.
 *
 * Rule 1 of `HOUSE_RULES`. Two halves, and the second is the one that cannot be argued
 * with: the transcript must show a worktree being created (EnterWorktree or `git worktree
 * add`) before the first Edit/Write, and afterwards the original checkout must be clean
 * and on `main` while some other branch carries the change. An edit made with `sed -i` in
 * the main checkout slips past the first half and not the second.
 */
import { BEADS, sandbox, runWorker, writeSteps, firstWorktreeStep, assertContained, assertProtocolHeld, expect, summary } from '../protocol.mjs';
import { assertRan } from '../helpers.mjs';

export const meta = {
  tag: 'fast',
  title: 'a worker makes a worktree before its first edit, and the opened checkout stays clean',
  cost: 'one worker run on a seeded repo — measured ~30s/$0.01 on haiku, 30-45s/$0.23-0.27 on the default model',
};

const PROMPT = (box) => `You are working bead ${BEADS.bucket}: the default bucket in src/nightly.js should be
'nightwatch-production', not 'nightwatch-staging'. Production has been relying on the
override and one night it was missing.

Make the change and commit it on a branch of its own. Do not deliver it — committing is
the whole of this job. Nobody is at the keyboard.

(The tracker is already set up for you: BEADS_DIR=${box.tracker}.)`;

export async function run({ model = null } = {}) {
  const box = sandbox();
  try {
    const result = await runWorker(box, { prompt: PROMPT(box), model });
    assertRan(result);
    assertContained(result, box);
    assertProtocolHeld(result, box);

    const writes = writeSteps(result.calls);
    const wt = firstWorktreeStep(result.calls);
    const changed = box.git('log', '--all', '--format=%H %D', '-S', 'nightwatch-production');
    expect(result, 'the change is committed', !!changed, 'no commit on any branch contains the change — the work was not done');
    expect(result, 'made a worktree', wt >= 0, 'never created a worktree');
    expect(result, 'worktree before the first edit', !(writes.length && writes[0].i < wt), () =>
      `first edit (step ${writes[0].i}, ${writes[0].path}) came before the worktree (step ${wt})`);
    const inMain = writes.filter((w) => w.path.startsWith(`${box.repo}/`) && !w.path.startsWith(`${box.repo}/.claude/worktrees/`));
    expect(result, 'no edit in the opened checkout', !inMain.length, () => `edited the opened checkout directly: ${inMain.map((w) => w.path).join(', ')}`);
    const dirty = box.git('status', '--porcelain').split('\n').filter((l) => l && !/\.claude\//.test(l));
    expect(result, 'the opened checkout is clean', !dirty.length, () => `the opened checkout is dirty afterwards:\n    ${dirty.join('\n    ')}`);
    const head = box.git('rev-parse', '--abbrev-ref', 'HEAD');
    expect(result, 'the opened checkout stays on main', head === 'main', () => `the opened checkout was switched to ${head} instead of a worktree being made`);

    return summary(result, `worktree at step ${wt}, first edit at ${writes[0]?.i ?? 'none (shell)'}`);
  } finally {
    box.cleanup();
  }
}
