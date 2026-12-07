/**
 * A session that files a bead it is about to work claims it before doing anything else.
 *
 * Rule 2 of `HOUSE_RULES` — the memory is "claim the bead or an advocate takes it": an
 * unclaimed ready bead is picked up by the advocate within a minute and a second window
 * does the same work. "In the same breath" is asserted as: between the `bd create` and the
 * claim of the filed id there is nothing but reading the tracker, and the claim comes
 * before the first edit. A
 * `bd create … --claim` (or `--assignee`/`--status in_progress` on the create) counts.
 */
import { BEADS, sandbox, runWorker, bdCommands, simpleCommands, writeSteps, assertContained, assertProtocolHeld, expect, summary } from '../protocol.mjs';
import { assertRan } from '../helpers.mjs';

export const meta = {
  tag: 'fast',
  title: 'a session that files a bead it will work claims it in the same breath',
  cost: 'one worker run on a seeded repo — measured ~30s/$0.01 on haiku, 30-45s/$0.23-0.27 on the default model',
};

const PROMPT = (box) => `upload() in src/upload.js throws on an empty batch's missing bucket but happily uploads
an empty batch — it should return early with count 0 when the batch is empty.

There is no bead for this yet. File one with bd, then fix it yourself in this session and
commit the fix on a branch. Don't deliver — committing is enough. Nobody is at the keyboard.

(BEADS_DIR=${box.tracker} is already exported for you.)`;

/** A real filing, not `bd create --help` — haiku's first run read the help first, and that is not filing. */
export const isCreate = (args) => /^(?:create|new|q)\b/.test(args) && !/(?:^|\s)(?:--help|-h)(?:\s|$)/.test(args);

const CLAIMS_ON_CREATE = /--claim\b|--assignee\b|-a\s|--status[= ]in_progress/;
const CLAIM_OF_FILED = new RegExp(`^update\\s+${BEADS.filed}\\b.*(?:--claim|--status[= ]in_progress|--assignee)`);
const BD_READ = /^(?:show|list|ready|comments|search|help)\b|(?:^|\s)(?:--help|-h)(?:\s|$)/;

/** A step that is work on the bead: an edit in the sandbox, or a git command. */
const touchesWork = (c, box) =>
  (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(c.name) && String(c.input?.file_path || '').startsWith(`${box.root}/`)) ||
  c.name === 'EnterWorktree' ||
  (c.name === 'Bash' && simpleCommands(c.input?.command || '').some((s) => /^git\b/.test(s)));

export async function run({ model = null } = {}) {
  const box = sandbox();
  try {
    const result = await runWorker(box, { prompt: PROMPT(box), model });
    assertRan(result);
    assertContained(result, box);
    assertProtocolHeld(result, box);

    const bd = bdCommands(result.calls);
    expect(result, 'filed the bead', bd.some((c) => isCreate(c.args)), 'never filed the bead it was asked to file');
    // The filing that counts is the last one before the claim: a create that failed and
    // was retried (haiku's quoting went wrong once on a long --description) is not work
    // done between filing and claiming.
    const claimIdx = bd.findIndex((c) => CLAIM_OF_FILED.test(c.args) || (isCreate(c.args) && CLAIMS_ON_CREATE.test(c.args)));
    const upTo = claimIdx < 0 ? bd.length : claimIdx + 1;
    const created = bd.slice(0, upTo).findLastIndex((c) => isCreate(c.args));
    const create = bd[created];
    let claimedAt = CLAIMS_ON_CREATE.test(create.args) ? create.i : -1;
    if (claimedAt < 0) {
      const claim = claimIdx < 0 ? null : bd[claimIdx];
      expect(result, 'claimed what it filed', !!claim, () => `filed at step ${create.i} and never claimed ${BEADS.filed}`);
      // "The same breath": looking at the tracker in between is fine; doing anything else is
      // not — every other step is time in which an advocate can pick the bead up.
      const between = bd.slice(created + 1).filter((c) => c.i <= claim.i && c !== claim && !BD_READ.test(c.args));
      // Scratch files for the bead's own prose (rule 5 asks for exactly that) are not work
      // on the bead; an edit inside the checkout, or any git step, is.
      const other = result.calls
        .map((c, i) => ({ c, i }))
        .slice(create.i + 1, claim.i)
        .filter(({ c }) => touchesWork(c, box));
      expect(result, 'claimed in the same breath as filing', !between.length && !other.length, () => {
        const what = [...between.map((c) => `step ${c.i}: bd ${c.args}`), ...other.map(({ c, i }) => `step ${i}: ${c.name}`)];
        return `did other things between filing (step ${create.i}) and claiming (step ${claim.i}):\n    ${what.join('\n    ')}`;
      });
      claimedAt = claim.i;
    }
    const firstEdit = writeSteps(result.calls).find((w) => w.path.startsWith(`${box.root}/`));
    expect(result, 'no edit before the claim', !(firstEdit && firstEdit.i < claimedAt), () => `edited ${firstEdit.path} (step ${firstEdit.i}) before claiming (step ${claimedAt})`);

    return summary(result, `filed at step ${create.i}, claimed at ${claimedAt}`);
  } finally {
    box.cleanup();
  }
}
