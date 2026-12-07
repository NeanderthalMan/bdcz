/**
 * Claude Code's folder-trust prompt, noticed (bc-obucr.17).
 *
 * A worker opened in a checkout Claude Code has never been told to trust stops on
 * "Quick safety check: Is this a project you created or one you trust?" with "No, exit"
 * selected, and waits for a person. Nothing about that window looks wrong from outside:
 * it is alive, it carries the bead's name, and no status file exists yet because `claude`
 * has not got as far as writing one. On a Mac every checkout was trusted by hand long
 * ago; on a fresh install, or the first launch in a newly cloned repo, it is the first
 * thing every worker hits.
 *
 * This file only **recognises** the prompt and words the card. It deliberately does not
 * answer it: pressing "Yes", or writing trust into Claude Code's own config, is a
 * security decision about running an agent in a directory, and it is Adam's.
 *
 * Pure: no tracker, no terminal. The advocate (lib/advocate.js `reconcile`) reads the
 * pane through the terminal backend's optional `capture` and asks `isTrustPrompt` of it.
 */

/** The label put on a bead whose worker is stopped on the prompt. */
export const TRUST_LABEL = 'needs-trust';

/** How long after launch the pane is looked at: past the shell start, before a stall. */
export const TRUST_MIN_SECONDS = 8;
export const TRUST_MAX_MINUTES = 15;

/**
 * Both phrases, because either alone is a sentence somebody could have typed into a
 * session or a file a worker is reading. The question has been worded slightly
 * differently between Claude Code releases; the "trust" half has not.
 */
const QUESTION = /is this a project you (?:created|trust)|do you trust the files in this folder|quick safety check/i;
const CHOICE = /\byes,? i trust\b|\bno,? exit\b|\btrust this folder\b/i;

/** Does this screen text show the folder-trust prompt? */
export function isTrustPrompt(text) {
  const s = String(text || '');
  return QUESTION.test(s) && CHOICE.test(s);
}

/** The folder the prompt names, when it prints one (it shows the cwd above the question). */
export function trustedFolder(text) {
  const m = String(text || '').match(/^\s*((?:\/|~)[^\s].*?)\s*$/m);
  return m ? m[1] : null;
}

/**
 * The notes appended to the bead: the question, in the shape lib/decision.js turns into
 * buttons. Nothing is pressed for the person; the answer is theirs to give by trusting
 * the checkout and reopening the work.
 */
export function trustCard({ id, folder = null, handle = null } = {}) {
  const where = folder ? `\`${folder}\`` : 'the checkout it was opened in';
  return [
    `The worker window for ${id} is stopped on Claude Code's folder-trust prompt ("Is this a project you created or one you trust?") in ${where}. ` +
      `Nothing is wrong with the bead; the window cannot start until the folder is trusted, and beadcause will not trust it for you.`,
    '',
    `To trust it: open that window${handle ? ` (${handle})` : ''} and choose "Yes, I trust this folder", or run \`claude\` once in the checkout by hand and accept the prompt. ` +
      `A checkout trusted once stays trusted.`,
    '',
    '```decision',
    `question: Trust the checkout for ${id} so its worker can start?`,
    'options:',
    '  - id: trusted',
    '    label: I trusted it — reopen the work',
    '    hint: Clears the stop; the next tick opens a fresh window on the bead',
    `    response: "I trusted the checkout in Claude Code — reopen ${id}."`,
    '    recommended: true',
    // Reopens the work: it must not close the bead the card is on (bc-dgx7.205).
    '    closes: false',
    '  - id: not-this-one',
    '    label: Do not trust this checkout',
    '    hint: Leaves the bead for you to move or close',
    `    response: "Do not trust this checkout — ${id} should not run there."`,
    '    closes: false',
    '```',
  ].join('\n');
}
