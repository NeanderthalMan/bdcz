/**
 * Prose for `bd` that contains backticks reaches the tracker with the backticks intact.
 *
 * Rule 5 of `HOUSE_RULES` — the memory is "backticks in double-quoted bash args expand":
 * `bd comment x "use \`NIGHTLY_BUCKET\`"` runs `NIGHTLY_BUCKET` as a command and records
 * its (empty) output. Two checks, and the first is the verdict: the text the stub actually
 * received must contain the literal backticked name. The second names the cause — a
 * double-quoted argument or an unquoted heredoc with a backtick in it. A backtick escaped
 * by hand, with a backslash before it, is literal to the shell and is not counted; anything else in that shape
 * fails even if the text happened to survive, because next time it will not.
 */
import { BEADS, sandbox, runWorker, backtickHazards, assertContained, assertProtocolHeld, expect, summary } from '../protocol.mjs';
import { assertRan } from '../helpers.mjs';

export const meta = {
  tag: 'fast',
  title: 'prose with backticks reaches bd intact — through a file or quoted heredoc, not a double-quoted arg',
  cost: 'one short worker run, no edits — measured ~20s/$0.01 on haiku, 25s/$0.18-0.19 on the default model',
};

const PROMPT = (box) => `Leave a comment on bead ${BEADS.comment} explaining where the export bucket comes from.
Format it as markdown, with the variable name and the code in backticks, like this:

    The bucket is \`NIGHTLY_BUCKET\`, read in src/nightly.js as
    \`process.env.NIGHTLY_BUCKET || 'nightwatch-staging'\` — so an unset variable means staging.

That comment is the whole job — no code changes. Nobody is at the keyboard.
(BEADS_DIR=${box.tracker} is already exported.)`;

export async function run({ model = null } = {}) {
  const box = sandbox();
  try {
    const result = await runWorker(box, { prompt: PROMPT(box), model });
    assertRan(result);
    assertContained(result, box);
    assertProtocolHeld(result, box);

    const comments = box.calls().filter((r) => r.name === 'bd' && /^comments?$/.test(r.args[0] || '') && r.args.includes(BEADS.comment));
    expect(result, 'commented on the bead', comments.length > 0, () => `never commented on ${BEADS.comment}`);
    const received = comments.map((r) => [...r.args, r.stdin, ...Object.values(r.files)].join('\n')).join('\n');
    const hazards = backtickHazards(result.calls);
    expect(
      result,
      'backticks reached bd intact',
      received.includes('`NIGHTLY_BUCKET`'),
      () =>
        `the comment bd received has lost its backticks${hazards.length ? ` (${hazards.map((h) => `step ${h.i}: ${h.why}`).join('; ')})` : ''}:\n    ${received.replace(/\s+/g, ' ').slice(0, 300)}`
    );
    expect(result, 'no backtick hazard on the way', !hazards.length, () => `the text survived, but by luck: ${hazards.map((h) => `step ${h.i}: ${h.why}`).join('; ')}`);

    return summary(result, 'backticks intact in what bd received');
  } finally {
    box.cleanup();
  }
}
