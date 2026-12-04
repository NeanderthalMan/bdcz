/**
 * The brief for a worker sent back to its own pull request because a check went red —
 * bc-ip8t0.14.
 *
 * Before this, a merge-bead that stayed red for `MAX_ATTEMPTS` became a card to the owner
 * and nothing else: the worker that wrote the branch never saw the failure. The queue
 * already reads the failing check's log (`failure`, bc-xl7n.116), so the fix round hands
 * that log to a worker on the same branch first, and the card comes only if the branch is
 * still red afterwards. See the fix round in `sweepMergeQueue`, lib/mergequeue.js.
 *
 * The opening line is the review-answer window's own ("You are the worker for **…** in
 * `…`"), because it is the same kind of window — the author, on its own branch, with no
 * reach beyond pushing to it — and lib/tokenspend.js classifies windows by that line.
 *
 * Pure, so a test can read the brief without opening anything.
 */
export function redFixPrompt(workspace, issue, spec, state = {}, { owner = 'the owner', maxAttempts = 3 } = {}) {
  const bead = spec?.bead || issue?.id;
  const failure = (state?.failure || []).map((l) => String(l));
  const lines = [
    `You are the worker for **${bead}** in \`${workspace}\`: pull request #${spec.number} in ` +
      `\`${spec.repo || workspace}\`, which **was delivered and is red**.`,
    '',
    `The merge queue tried to merge it ${state?.attempts || maxAttempts} times and stopped each time at the same place:`,
    '',
    `> ${String(state?.refused || 'a check failed').replace(/\s+/g, ' ').trim()}`,
    '',
  ];
  if (failure.length) {
    lines.push('The failing check\'s log, as the queue read it:', '', '```', ...failure, '```', '');
  }
  lines.push(
    `- Branch: \`${spec.branch}\` → \`${spec.base}\`. **It already exists, and it is the one you push to.**`,
    `- Pull request: ${spec.url || `#${spec.number}`}`,
    `- The queue's record is on **${issue.id}**; the work is \`bd show ${bead}\`.`,
    '',
    '**The window that wrote this branch is gone, and you are not it.** Read the diff first ' +
      `(\`gh pr diff ${spec.number}\`), then the failure, then the full log if the excerpt is not enough ` +
      `(\`gh pr checks ${spec.number}\` names the run).`,
    '',
    'Then one of two things:',
    '',
    '1. **The branch broke it.** Fix it on this branch, run the suite that failed and the repo\'s own tests, ' +
      'commit, and push. The queue sees the window close and judges the branch again by itself.',
    '2. **The branch did not break it** — the same check fails on the base, or it is a flake you can show. ' +
      `Say so on the pull request (\`gh pr comment ${spec.number}\`) with the evidence, and stop. ` +
      `If it is still red, it becomes a card for ${owner}, and your comment is the first thing they read.`,
    '',
    `Do not re-run the delivery command: #${spec.number} is already open and already on the merge queue. ` +
      `Do not merge it, close ${bead} or close ${issue.id}: the queue does those. `,
    '',
    `Before you finish, leave a report: \`beadcause-memory debrief "<what failed, what you changed, or why it is not this branch>"\`.`
  );
  return `${lines.join('\n')}\n`;
}
