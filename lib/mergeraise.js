/**
 * Handing a merge back — the third of the failure path's three outcomes.
 *
 * bc-r941.4. Adam's sentence was *on failure attempt to assess and resolve, or raise it
 * to user in actionable notification*, and the three outcomes are in that order for a
 * reason: **resolve it** (a resolver window, lib/resolvers.js), **retry it** (the attempt
 * budget in lib/mergebead.js), and only then **raise it**. This module is the last one.
 *
 * ## The merge-bead becomes the card
 *
 * Not "files a card", which was the obvious design and is wrong. A merge-bead is already
 * a blocker on the work bead — that is the whole mechanism — so filing a *second* bead
 * beside it would leave the work bead behind two of them, and answering either would be
 * reported as having closed a bead that neither could close. That is bc-ec6 exactly, and
 * `clearOpenCards` in bin/deliver.js is the scar tissue from it.
 *
 * ## Three ways in, one card
 *
 * A merge that was refused, a space that asks Adam to approve before anything merges, and
 * — since bc-36xx.7 — a **review** that ended without one: the reviewer refused outright,
 * or it and the worker did not agree inside `MAX_REVIEW_ROUNDS`. All three come through
 * this one function rather than through a raiser apiece, for the reason above: the second
 * bead is the bug, whatever raised it. The three differ only in the sentence the card
 * opens with, which is `deliveryBody`'s job.
 *
 * So the queue entry is relabelled into the card it needs to be: `human` puts it in the
 * inbox, `pr-delivery` makes the four answers work, and the description is rewritten with
 * `deliveryBody` — the same body a worker used to file, from the same `beadpr` block that
 * was already on the bead. One bead, one blocker, one tap, and **Merge** answers it
 * through `resolveDeliveryFor` in lib/server.js, which is the door that already exists.
 *
 * The queue stops looking at it the moment it carries the `human` label, because
 * `queueFor` only ever wanted beads assigned to the merge advocate and this hands
 * ownership over. That is the intended reading: raised means it is not the queue's any
 * more.
 *
 * ## What the card must say
 *
 * The sentence that refused it, in the words of whatever refused — `bin/deliver.js`'s
 * `refused` vocabulary, which is why `deliveryBody` already has a parameter for it. Plus
 * the one thing a worker's card could never say, because a worker only ever tried once:
 * **how many times this was attempted and what happened each time.** A card that says
 * "checks failed" over a pull request the queue has tried three times reads as a first
 * look, and the natural response to it — press Merge — is the one that was already
 * refused.
 */
import { deliveryBlock, deliveryBody, DELIVERY_LABEL } from './delivery.js';
import { baselineNote, failureNote } from './mergeadvocate.js';
import { MAX_ATTEMPTS, MERGE_LABEL, STRANDED_LABEL, queueState, withQueueBlock } from './mergebead.js';

/**
 * What the notification and the card open with, given how this got here.
 *
 * The attempt tally is about *merging*, so it is dropped for both of the openings that
 * are not a merge that failed. An approval wait has no sentence at all — nothing refused
 * it. A review escalation has the reviewer's sentence and only that: it is stopped before
 * the queue has tried anything, and "Tried 0 times" beside a deadlocked review would be
 * counting the wrong thing at a person who is trying to work out what to do about it.
 */
export function raiseOpening(state, why, { approval = false, review = false, stranded = false } = {}) {
  if (approval) return '';
  if (review || stranded) return String(why || '').trim();
  const tries = Number(state?.attempts) || 0;
  if (!tries) return String(why || '').trim();
  const count = `Tried ${tries} time${tries === 1 ? '' : 's'}${tries >= MAX_ATTEMPTS ? ' — that was the last' : ''}.`;
  return `${String(why || '').trim()} ${count}`.trim();
}

/**
 * The card for a pull request that merged into a dead base — bc-xl7n.321.3.
 *
 * bc-t408a's merged path: the pull request *did* merge, but into a stacked base that had
 * already merged itself, so its commits went nowhere and the work bead is left open. The
 * ordinary delivery card is wrong for that in every part. Its opening says the queue
 * "tried to merge it and could not", when GitHub already merged it. Its **Merge** answer
 * goes through `resolveDeliveryFor`, which can only put the merge-bead back on the queue,
 * where the next sweep finds the same merged pull request on the same dead base and
 * raises it again. No answer on that card could ever resolve it.
 *
 * So this card offers no Merge. Its `beadpr` block is marked `stranded: true`, which is what
 * makes it not a delivery: lib/decision.js's `toQuestion` leaves `q.delivery` unset (so the
 * phone draws the options below, not Merge #N), and `resolveDeliveryFor` refuses any delivery
 * marker sent against it. It takes `pr-stranded` instead of `pr-delivery` (`STRANDED_LABEL`),
 * and its title becomes `Re-land #N — …` (`strandedTitle`). It is a plain decision card: both answers close it,
 * which takes it off the work bead as a blocker, and they differ only in the sentence they
 * leave for the next reader. What actually fixes it is a new pull request onto `into` and
 * the work bead closed by hand, and the card says so because no tap can do either.
 *
 * The `beadpr` block stays in the body, ahead of the question, because `mergeSpec` reads
 * every merge-bead through it (the stranded-PR cover in lib/mergequeue.js counts cards by
 * it). The `decision` block comes last, which is where `decisionTail` wants it.
 */
export function strandedTitle(title, number) {
  const t = String(title || '').trim();
  if (/^Merge #\d+/.test(t)) return t.replace(/^Merge #(\d+)\??/, 'Re-land #$1');
  return `Re-land #${number}${t ? ` — ${t}` : ''}`.slice(0, 160);
}

export function strandedBody(spec, issue, refused, { into = '', context = '' } = {}) {
  // The heading names the pull request, not the card: the merge-bead title opens with
  // `Merge #N — `, and repeating it here offered Merge on the one card that cannot use it.
  const what = String(issue?.title || spec.title || '')
    .replace(/^(?:Merge|Re-land) #\d+\??\s*(?:[—-]\s*)?/, '')
    .trim();
  const d = { ...spec, title: what, stranded: true };
  const onto = into ? `\`${into}\`` : 'the branch it was meant to reach';
  const target = into || 'the live base';
  const bead = d.bead || 'the work bead';
  const parts = [
    `**${d.repo || d.workspace}** — the ${d.workspace} worker finished **${bead}** and #${d.number} was merged, ` +
      `**but into a branch that leads nowhere:** ${refused}`,
    `Merging again cannot fix that, so this card offers no **Merge** — the queue would only take #${d.number} back ` +
      `and raise it again on its next sweep. What it needs is #${d.number}'s commits put on ${onto} with a new pull ` +
      `request, and **${bead}** closed by hand once they are there. Either answer below closes this card, which ` +
      `stops it blocking ${bead}; neither closes ${bead} itself.`,
    `### [#${d.number} — ${d.title || d.branch}](${d.url})`,
  ];
  if (context) parts.push(context.trim());
  parts.push(`\`${d.branch}\` → \`${d.base}\` (already merged)`);
  parts.push(['_The pull request this card is about, in the form the server reads it:_', '', deliveryBlock(d)].join('\n'));
  parts.push(
    [
      '```decision',
      `question: "#${d.number} merged into a dead branch — how does ${bead}'s work reach ${target}?"`,
      'options:',
      '  - id: reland',
      '    label: Re-land it with a new PR',
      `    response: "Re-land it: put #${d.number}'s commits on ${target} with a new pull request, and close ${bead} by hand once that merges."`,
      `    hint: closes this card; ${bead} is unblocked, not closed`,
      '    recommended: true',
      '  - id: handled',
      '    label: Already handled',
      `    response: "Already handled: #${d.number}'s commits reached ${target} some other way, or are not wanted — I will close ${bead} by hand."`,
      `    hint: closes this card; ${bead} is yours to close`,
      'links:',
      `  - [#${d.number} on GitHub](${d.url})`,
      '```',
    ].join('\n')
  );
  return parts.join('\n\n');
}

/**
 * Turn a merge-bead into the card that asks Adam, and say so on the pull request.
 *
 * Best-effort in the same way `clearOpenCards` is: the pull request is open and the work
 * is pushed by the time any of this runs, so a tracker that will not take a label is a
 * reason to leave the bead in the queue, not to fail a tick. It returns false in that
 * case, and the caller leaves the state alone — which means the next tick tries to raise
 * it again, which is the right retry to have.
 */
export async function raiseMergeCard(
  bd,
  ws,
  entry,
  why,
  {
    approval = false,
    review = false,
    stranded = false,
    into = '',
    baseline = [],
    shipHint = '',
    context = '',
    notify = null,
    prComment = null,
    owner = 'Adam',
  } = {}
) {
  const { issue, spec } = entry;
  const state = entry.state || queueState(issue);
  const refused = raiseOpening(state, why, { approval, review, stranded });
  const over = baselineNote(baseline);
  /**
   * And what the check actually said, when something red is why this is a card at all —
   * bc-xl7n.116.
   *
   * Off the queue's own block rather than fetched here: the tick that refused already
   * read it and wrote it down (`record` in lib/mergequeue.js), and a card raised three
   * ticks later has no business going back to GitHub for a log about a run nothing has
   * touched since. Empty on an approval wait and on a review escalation, because neither
   * has a red check to explain — and empty whenever the read failed, which is the card
   * exactly as it was before.
   *
   * In `context` rather than in `refused`: `deliveryBody` puts the refusal sentence in the
   * middle of a paragraph about what to press, and a log tail belongs under it rather than
   * inside it.
   */
  const said = approval || review || stranded ? '' : failureNote(state.failure);

  const body = stranded
    ? strandedBody(spec, issue, refused, { into, context })
    : deliveryBody(
        { ...spec, title: issue.title || spec.title || '' },
        {
          context: [[context, over].filter(Boolean).join(' '), said].filter(Boolean).join('\n\n'),
          refused,
          approval,
          review,
          ship: shipHint,
        }
      );

  try {
    await bd.update(ws, issue.id, {
      description: body,
      // The queue's own state stays on the bead rather than being cleared. It is the
      // record of what was tried, it is what a resolver window reads when one is opened
      // later, and a card that lost it would be a card claiming to be a first look.
      notes: withQueueBlock(issue.notes || '', { ...state, at: new Date().toISOString(), resolving: false }),
      // A stranded card is not a delivery (see `strandedBody`): `pr-stranded` keeps it
      // merge genre for lib/reenter.js and lib/orphancensus.js, while `pr-delivery` would
      // have lib/landed.js close it as a delivery whose pull request merged.
      ...(stranded ? { title: strandedTitle(issue.title, spec.number) } : {}),
      addLabels: stranded ? ['human', STRANDED_LABEL] : ['human', DELIVERY_LABEL],
      // `merge-queue` comes off, and that removal is the handover: the label is what
      // `queueFor` selects on, so a bead that keeps it is a bead the queue will pick up
      // again underneath the person now looking at it.
      removeLabels: stranded ? [MERGE_LABEL, DELIVERY_LABEL] : [MERGE_LABEL],
    });
  } catch {
    return false;
  }

  if (prComment) {
    await prComment(
      spec,
      approval
        ? `The beadcause merge queue stopped here: the checks are green, but this space asks for an approving review before anything merges. It is ${owner}'s call — see ${issue.id}.`
        : review
          ? `The beadcause review loop stopped here: ${refused} It is ${owner}'s call now — see ${issue.id}.`
          : stranded
            ? `The beadcause merge queue found this merged into a branch that leads nowhere: ${refused} It is ${owner}'s call now — see ${issue.id}.`
            : `The beadcause merge queue tried to merge this and could not: ${refused} It is ${owner}'s call now — see ${issue.id}.`
    ).catch(() => {});
  }

  if (notify) {
    await notify({
      workspace: ws?.name || ws,
      bead: issue.id,
      work: spec.bead,
      number: spec.number,
      url: spec.url,
      repo: spec.repo,
      title: issue.title || '',
      refused,
      approval,
      review,
      stranded,
    }).catch(() => {});
  }

  return true;
}
