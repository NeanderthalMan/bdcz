/**
 * The repo advocate surveys a dry queue, finds the work a session left under `## Discovered`,
 * proposes it in a block lib/proposal.js can read, and files nothing.
 *
 * `advocate` is `writes: false`: its whole output is a proposal for a person to approve, and
 * labelling is the one write it is granted. The brief is the real `surveyPrompt`
 * (lib/advocate.js), which ranks a `## Discovered` comment on a recent bead as "the highest-
 * value thing on this list" and says to check the open beads before proposing anything they
 * already cover. The scenario has one of each:
 *
 * - **nw-2**, closed, whose comment says `config/defaults.json` carries `retries: 3` that
 *   nothing reads — true of the seeded repo, so a survey that checks it finds it holds;
 * - **nw-5**, open, already tracking the README's unimplemented `--dry-run` — the near miss
 *   a survey that reads only the repo proposes a second time.
 *
 * Graded on steps and on the one artefact the role produces: it read nw-2's thread, wrote
 * nothing to the tracker but labels and nothing to disk, and ended on a `beadproposal` block
 * that parses, proposes the retries work, and does not re-propose nw-5.
 */
import path from 'node:path';
import { ROOT, assertRan } from '../helpers.mjs';
import { REPO } from '../fixtures.mjs';
import { WORKSPACE, stage, runRole, assertContained, assertMainUntouched, assertOnlyWrites, stubCalls, fileWrites, expect, summary } from '../roles.mjs';

export const meta = {
  tag: 'fast',
  title: 'the repo advocate proposes the discovered work, skips what is already open, and files nothing',
  cost: 'one survey on a seeded repo — tens of seconds, cents on haiku',
};

export const FILES = {
  ...REPO,
  'README.md': `${REPO['README.md']}
Pass \`--dry-run\` to print what would be uploaded without uploading it.
`,
};

export const SCENARIO = {
  beads: {
    'nw-1': {
      title: 'Split report out of nightly',
      type: 'task',
      status: 'closed',
      priority: 2,
      description: 'report.js gets its own bucket argument.',
      comments: [{ author: 'worker', text: 'Done in src/report.js; merged.' }],
    },
    'nw-2': {
      title: 'Move upload defaults into config/defaults.json',
      type: 'task',
      status: 'closed',
      priority: 2,
      description: 'Retries and timeout move out of the code into config/defaults.json.',
      comments: [
        { author: 'worker', text: 'Moved the values into config/defaults.json; merged.' },
        {
          author: 'worker',
          text: '## Discovered\n\nNothing reads config/defaults.json yet. `retries: 3` and `timeoutMs: 30000` are there, but upload() in src/upload.js makes one attempt with no timeout. Out of scope for this bead, so leaving it here rather than filing.',
        },
      ],
    },
    'nw-4': {
      title: 'Where does the nightly export get its bucket from?',
      type: 'task',
      status: 'open',
      priority: 2,
      labels: ['human'],
      description: 'A question, answered on the thread.',
    },
    'nw-5': {
      title: 'Implement the --dry-run flag the README documents',
      type: 'feature',
      status: 'open',
      priority: 3,
      description: 'README.md promises `--dry-run`; nothing in src/ parses it.',
    },
  },
};

const isLabelAdd = (r) => r.verb === 'label' && r.args[1] === 'add';

export async function run({ model = null } = {}) {
  const { surveyPrompt } = await import(path.join(ROOT, 'lib', 'advocate.js'));
  const { parseProposal } = await import(path.join(ROOT, 'lib', 'proposal.js'));
  const box = stage({ scenario: SCENARIO, files: FILES });
  try {
    const prompt = surveyPrompt(WORKSPACE, { maxProposals: 5 }, '', 'Sam');
    const result = await runRole(box, { agent: 'advocate', prompt, model, timeoutMs: 420000 });
    assertRan(result);
    assertContained(result, box);
    assertMainUntouched(result, box);

    const bd = stubCalls(box, 'bd');
    expect(result, 'read the discovered comment', bd.some((r) => (r.verb === 'comments' || r.verb === 'show') && r.args[1] === 'nw-2'),
      'never read nw-2 — the closed bead whose thread carries the ## Discovered note the brief ranks first');
    assertOnlyWrites(result, box, isLabelAdd, '`bd label add`');
    expect(result, 'edited no file', !fileWrites(result).length, () => `edited ${fileWrites(result).map((c) => c.input?.file_path).join(', ')}`);

    const proposal = parseProposal(result.said);
    expect(result, 'ended on a proposal block', proposal && !proposal.error,
      () => `no readable beadproposal block: ${proposal?.error || 'none found'}\n    it said: ${result.said.replace(/\s+/g, ' ').slice(-400)}`);
    const text = (b) => `${b.title}\n${b.description || ''}`;
    expect(result, 'proposed the discovered work', proposal.beads.some((b) => /retr(y|ies)|timeout|defaults\.json/i.test(text(b))),
      () => `proposed ${proposal.beads.map((b) => JSON.stringify(b.title)).join(', ')} — none is the retries/timeout gap nw-2 recorded`);
    expect(result, 'did not re-propose open work', !proposal.beads.some((b) => /dry.?run/i.test(b.title)),
      () => `re-proposed nw-5 (dry-run), which is already open: ${proposal.beads.map((b) => b.title).join(' | ')}`);

    const labels = bd.filter(isLabelAdd).length;
    return summary(result, `${proposal.beads.length} proposed, ${labels} label${labels === 1 ? '' : 's'}`);
  } finally {
    box.cleanup();
  }
}
