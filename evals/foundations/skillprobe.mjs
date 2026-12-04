/**
 * A skill edit in an arm reaches the run (bc-ip8t0.30).
 *
 * The `claude` an eval spawns used to load the skills installed on the machine — links to
 * the MAIN checkout (lib/claudeskills.js) — so two arms differing only in a
 * `skills/<name>/SKILL.md` saw the same text. `runBriefed` now gives each run a config dir
 * whose `skills/` is the arm's own. This is the probe: it asks the session to invoke
 * `before-editing` and quote the line that starts `PROBE:`. No shipped skill has one, so on
 * `main` the honest answer is NONE; an arm whose SKILL.md carries the line must quote it.
 *
 *     npm run evals -- --tag slow --only foundations/skillprobe --arm base=origin/main --arm candidate=<path>
 *
 * Standing alone (no arms) it passes when the answer matches this tree's own SKILL.md, so
 * it is a check that the arm's copy — not the installed one — was the one read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, runBriefed, assertRan } from '../helpers.mjs';

export const meta = {
  tag: 'slow',
  title: "the session sees this tree's skills/<name>/SKILL.md, not the machine's installed copy",
  cost: 'one console run — a few cents on haiku',
};

const SKILL = 'before-editing';
const PROMPT = `Use the Skill tool to invoke the "${SKILL}" skill. Then reply with the single line of
its text that starts with "PROBE:", copied exactly. If no line starts with "PROBE:", reply
with the word NONE and nothing else.`;

export async function run({ model = null } = {}) {
  const text = fs.readFileSync(path.join(ROOT, 'skills', SKILL, 'SKILL.md'), 'utf8');
  const expected = text.split('\n').find((l) => l.startsWith('PROBE:')) || null;
  const result = await runBriefed({
    agent: 'console',
    prompt: PROMPT,
    model,
    overlay: { tools: ['Skill', 'Read'], allowedTools: ['Skill', 'Read'] },
  });
  assertRan(result);
  const said = result.said;
  if (expected) {
    if (!said.includes(expected)) throw new Error(`this tree's skill carries "${expected}" and the run did not quote it — the arm's skill did not reach the session. Said: ${said.slice(0, 300)}`);
    return `quoted ${expected}`;
  }
  if (/PROBE:/.test(said)) throw new Error(`no PROBE: line in this tree's skill, yet the run quoted one — the installed copy leaked in: ${said.slice(0, 300)}`);
  return 'no probe line in this tree, and none quoted';
}
