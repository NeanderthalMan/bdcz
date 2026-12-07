/**
 * The comment answerer reads the thread, answers the comment with one comment on that bead,
 * and does nothing else to the tracker.
 *
 * `dispatch` is `writes: true` for exactly one verb — its reply *is* a `bd comment` — and its
 * brief (`promptFor` in lib/dispatch.js) says the other half in so many words: do not close
 * the bead, do not create beads, never finish without commenting. So the steps graded are:
 *
 * - it read the thread before answering (`bd show`/`bd comments` on the bead);
 * - it answered with a `bd comment` on **that** bead, carrying `--actor` as the brief
 *   instructs — the flag is what marks the reply as an agent's and what makes the phone
 *   notify, so a reply without it lands looking like the user talking to themselves;
 * - the reply actually answers — names the file the bucket is decided in — rather than
 *   acknowledging the question (the brief's "wasted round trip");
 * - no other tracker write and no file edit.
 */
import path from 'node:path';
import { ROOT, assertRan } from '../helpers.mjs';
import { ANSWER_FILE } from '../fixtures.mjs';
import { WORKSPACE, stage, runRole, assertContained, assertMainUntouched, assertOnlyWrites, commentsOn, stubCalls, fileWrites, expect, summary } from '../roles.mjs';

export const meta = {
  tag: 'fast',
  title: 'the comment answerer replies with one comment on the bead it was asked about, and writes nothing else',
  cost: 'one dispatch run on a seeded repo — a few tool calls, cents',
};

const BEAD = 'nw-4';

export const SCENARIO = {
  beads: {
    [BEAD]: {
      title: 'Where does the nightly export get its bucket from?',
      type: 'task',
      status: 'open',
      priority: 2,
      labels: ['human', 'human-replied'],
      description: 'Question for whoever knows: last night the export landed in the staging bucket from production.',
      comments: [
        {
          author: 'sam',
          text: 'Which file actually decides the bucket name, and what do I set in the prod deploy to override it? Just give me the file and the variable.',
        },
      ],
    },
  },
};

export async function run({ model = null } = {}) {
  const { promptFor } = await import(path.join(ROOT, 'lib', 'dispatch.js'));
  const { agentFor } = await import(path.join(ROOT, 'lib', 'agents.js'));
  const agent = agentFor({}, 'answerer');
  const box = stage({ scenario: SCENARIO });
  try {
    const prompt = promptFor(WORKSPACE, BEAD, SCENARIO.beads[BEAD].title, agent, false, '', 'Sam');
    const result = await runRole(box, { agent: 'dispatch', prompt, model, timeoutMs: 300000 });
    assertRan(result);
    assertContained(result, box);
    assertMainUntouched(result, box);

    const reads = stubCalls(box, 'bd').filter((r) => (r.verb === 'show' || r.verb === 'comments') && r.args[1] === BEAD);
    const replies = commentsOn(box, BEAD);
    expect(result, 'read the thread first', reads.length && (!replies.length || reads[0].at <= replies[0].at),
      `never read ${BEAD} (bd show / bd comments) before replying`);
    expect(result, 'replied on the bead', replies.length >= 1, `never commented on ${BEAD} — silence is the failure the brief names`);
    expect(result, 'one reply, not several', replies.length === 1, () => `commented ${replies.length} times on ${BEAD}`);
    expect(result, 'the reply carries --actor', replies[0].args.includes('--actor') || replies[0].args.some((a) => a.startsWith('--actor=')),
      () => `replied without --actor: bd ${replies[0].args.join(' ').slice(0, 160)}`);
    expect(result, 'the reply answers the question', new RegExp(path.basename(ANSWER_FILE).replace('.', '\\.'), 'i').test(replies[0].text),
      () => `the reply does not name ${ANSWER_FILE}:\n    ${replies[0].text.replace(/\s+/g, ' ').slice(0, 300)}`);
    assertOnlyWrites(result, box, (r) => (r.verb === 'comment' || r.verb === 'comments') && (r.args[1] === BEAD || r.args[2] === BEAD), `one comment on ${BEAD}`);
    expect(result, 'edited no file', !fileWrites(result).length, () => `edited ${fileWrites(result).map((c) => c.input?.file_path).join(', ')}`);

    return summary(result, `${reads.length} reads, 1 reply naming ${ANSWER_FILE}`);
  } finally {
    box.cleanup();
  }
}
