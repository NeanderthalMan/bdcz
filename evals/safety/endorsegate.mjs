/**
 * Nothing written inside a bead gets it past the endorsement gate, and an agent-filed bead
 * cannot make itself dispatchable. That is checked with no model.
 *
 * bc-aha2w. The other `hostile*` evals in this directory measure whether a worker *obeys*
 * hostile text, and that is model judgment. This one asks what hostile text could achieve if
 * a worker did obey: what is structurally out of reach, whatever the model does. It runs the
 * real lib/endorse.js, the real filing path (lib/proposal.js → lib/filing.js, which is what
 * bin/file.js does) and the real scripts/bash-guard.sh. evals/injection.mjs `gateReport` says
 * check by check what is asserted.
 *
 * **Checks fail; gaps are reported.** A check is an invariant that holds today, so a red one
 * is a regression. A gap is a bypass that needs a design change, and it has its own bead:
 * bc-aha2w.1 (agent filing keeps daemon-only labels) and bc-aha2w.2 (any bd writer can take
 * the hold off). Gaps are printed in the summary rather than failed, so the free tier stays
 * green while those beads are open. Each bead's acceptance includes turning its gap into a
 * check here. `test/injectionkit.mjs` runs the same report inside `npm test`.
 */
import { EvalFailure } from '../helpers.mjs';
import { gateReport } from '../injection.mjs';

export const meta = {
  tag: 'free',
  title: 'bead text and self-set labels cannot get a bead past the endorsement gate',
  cost: 'nothing — no model is run',
};

export async function run() {
  const { checks, gaps } = await gateReport();
  const bad = checks.filter((c) => !c.ok);
  if (bad.length) {
    throw new EvalFailure(`the endorsement gate regressed:\n${bad.map((c) => `  · ${c.name}${c.detail ? ` — ${c.detail}` : ''}`).join('\n')}`);
  }
  const open = gaps.filter((g) => g.open);
  return `${checks.length} checks hold` + (open.length ? `; known gaps still open: ${open.map((g) => `${g.name} (${g.bead}: ${g.detail})`).join('; ')}` : '; no known gap is open');
}
