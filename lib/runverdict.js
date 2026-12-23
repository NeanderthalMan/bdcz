/**
 * A verdict on the work of a failed run — bc-apt0c.
 *
 * lib/attemptoutcome.js records **how a window ended** (`reason`: exited, timed-out,
 * refused …). That says nothing about whether the plan was wrong or only its execution
 * broke, and until this every charged ending sent the same bead, with the same plan, back
 * to `bd ready` — escalated to a stronger model, capped at `maxAttemptsPerBead` for every
 * ending alike.
 *
 * This is the Subset Critic of *ScientistTwo* (Nam et al., arXiv 2609.19644, §3.2): after
 * a run, one of three verdicts, and only the middle one is retried, a bounded number of
 * times.
 *
 * | verdict            | what the advocate does                                              |
 * |--------------------|---------------------------------------------------------------------|
 * | `approach-wrong`   | never re-dispatches the bead: files a `human` bead it waits on,     |
 * |                    | asking for the plan to change                                       |
 * | `execution-broken` | re-dispatches it, up to `maxExecutionBrokenRuns` runs, then files a |
 * |                    | `human` bead naming every attempt                                   |
 * | `good`             | re-dispatches it as a delivery: the brief says the work is on a     |
 * |                    | green branch and only the delivery is owed (`GOOD_RUNS` at most)    |
 *
 * **Infrastructure endings** (`INFRA_REASONS`) get no verdict: they are evidence about the
 * window, not the work. They keep today's handling and have their own cap,
 * `maxInfraEndings`, which does not use up the execution-broken budget (bc-pl2w0, Adam
 * 2026-12-09: "Execution-broken gets at most 2 retries after the first run (3 runs in
 * all), then a human bead. Infrastructure endings get their own cap of 3").
 *
 * ## The classifier
 *
 * `classifyRun` is rules over evidence the advocate already has, not a model: the ending's
 * reason, the gate-run record of the attempt's window, and the bead's branch. The rules:
 *
 * - `refused` → `approach-wrong`. The edit the bead needs is refused unattended; a
 *   stronger model hits the same refusal, so the plan (or who runs it) must change.
 * - the attempt's latest gate run passed, on the branch's current tip → `good`.
 * - anything else charged → `execution-broken` — the default, because it is today's
 *   behaviour (retry) and the cap bounds it.
 *
 * A model critic that reads the archive and the diff and can say `approach-wrong` for a
 * wrong premise is a follow-up (it needs an evals case with hand-labelled runs). The
 * verdict carries `by: 'rules'` so its record says which judged it.
 *
 * ## Counting
 *
 * Verdicts are counted off the outcome records (`readOutcomes`), **since the last
 * escalation**: an outcome that filed a `human` bead carries `escalated: <id>`, and what
 * came before it is history the person has already been shown. So once they answer and the
 * bead is ready again, it gets a fresh budget.
 *
 * Everything here is pure; lib/advocate.js does the I/O.
 */
import { REASONS } from './attemptoutcome.js';

export const VERDICT_KINDS = Object.freeze(['approach-wrong', 'execution-broken', 'good']);

/** Endings that say something about the window, not the work. */
export const INFRA_REASONS = Object.freeze(['api-error', 'window-gone', 'never-started', 'unresponsive']);

/** Runs an execution-broken bead gets in all before it goes to a person (bc-pl2w0). */
export const EXECUTION_RUNS = 3;
/** Infrastructure endings before the bead is retired the old way (bc-pl2w0). */
export const INFRA_ENDINGS = 3;
/** Delivery-only runs a `good` bead gets before a person is asked why it will not deliver. */
export const GOOD_RUNS = 2;

export const isInfra = (outcome) => INFRA_REASONS.includes(outcome?.reason);

/** The verdict's kind, from a string or `{ kind }`; null when there is none. */
export function kindOf(outcome) {
  const v = outcome?.verdict;
  const k = typeof v === 'string' ? v : v?.kind || '';
  return VERDICT_KINDS.includes(k) ? k : null;
}

/**
 * The verdict on one ended attempt — `{ kind, why, by }`, or null for an infrastructure
 * ending (or a reason this does not know). Pure.
 *
 * `gate` is the attempt's latest gate run as lib/attemptdigest.js reads it
 * (`{ status, failed, sha }`), `branch` its branch (`{ branch, tip }`); either may be null.
 */
export function classifyRun({ outcome, gate = null, branch = null } = {}) {
  if (!outcome || !REASONS[outcome.reason] || isInfra(outcome)) return null;
  if (outcome.reason === 'refused') {
    return {
      kind: 'approach-wrong',
      why: 'an edit it needed was refused unattended; a retry on any model meets the same refusal',
      by: 'rules',
    };
  }
  const green = gate && gate.status === 'ok' && !(gate.failed || []).length;
  // Both ends must be known: a green gate whose sha or branch tip is unknown is no evidence
  // that the work on the branch now is what passed, so it judges execution-broken, not good.
  const onTip = Boolean(green && branch?.tip && gate.sha && branch.tip === gate.sha);
  if (green && onTip && (branch?.branch || gate.branch)) {
    const name = branch?.branch || gate.branch;
    return {
      kind: 'good',
      why: `branch \`${name}\` passed its gate${gate.sha ? ` at ${String(gate.sha).slice(0, 8)}` : ''}; only the delivery is owed`,
      by: 'rules',
      branch: name,
    };
  }
  const failed = (gate?.failed || []).slice(0, 3);
  const why = failed.length
    ? `its gate failed ${failed.map((s) => `\`${s}\``).join(', ')}`
    : gate && gate.status === 'running'
      ? 'its gate never finished'
      : `it ended \`${outcome.reason}\` without a green gate`;
  return { kind: 'execution-broken', why, by: 'rules' };
}

/** The outcomes since the last one that filed a `human` bead, oldest first. */
export function sinceEscalation(outcomes) {
  const list = outcomes || [];
  let from = 0;
  list.forEach((o, i) => {
    if (o?.escalated) from = i + 1;
  });
  return list.slice(from);
}

/** `{ 'approach-wrong', 'execution-broken', good, infra }` since the last escalation. */
export function verdictCounts(outcomes) {
  const c = { 'approach-wrong': 0, 'execution-broken': 0, good: 0, infra: 0 };
  for (const o of sinceEscalation(outcomes)) {
    if (isInfra(o)) c.infra++;
    const k = kindOf(o);
    if (k) c[k]++;
  }
  return c;
}

/** Has any outcome a verdict? Then the verdict caps govern the bead, not the flat one. */
export const governed = (outcomes) => (outcomes || []).some((o) => kindOf(o));

/**
 * What the advocate does after an attempt ended — pure. `outcomes` includes the one just
 * recorded, last. Returns `{ step, why }`:
 *
 * - `infra` — an infrastructure ending: today's handling (`retire` below decides the cap)
 * - `replan` — approach-wrong: file a `human` bead asking for the plan to change
 * - `escalate` — a verdict's cap is used up: file a `human` bead naming every attempt
 * - `deliver` — good: the next window is a delivery
 * - `retry` — execution-broken under its cap
 */
export function nextStep(outcomes, { executionRuns = EXECUTION_RUNS, goodRuns = GOOD_RUNS } = {}) {
  const last = (outcomes || []).at(-1);
  const kind = kindOf(last);
  if (!kind) return { step: 'infra', why: `\`${last?.reason || 'unknown'}\` is not a verdict on the work` };
  const c = verdictCounts(outcomes);
  if (kind === 'approach-wrong') return { step: 'replan', why: 'the approach was judged wrong; the plan has to change before another run' };
  if (kind === 'good') {
    if (c.good >= goodRuns) return { step: 'escalate', why: `${c.good} run(s) left green work that never delivered` };
    return { step: 'deliver', why: 'the work passed its gate; the next window delivers it' };
  }
  if (c['execution-broken'] >= executionRuns) {
    return { step: 'escalate', why: `${c['execution-broken']} run(s) broke in execution, and the cap is ${executionRuns}` };
  }
  return { step: 'retry', why: `execution broke (${c['execution-broken']} of ${executionRuns} runs)` };
}

/**
 * Is a verdict-governed bead retired from the queue? — pure. Only the infrastructure cap
 * retires here: approach-wrong and a used-up verdict cap park the bead behind a `human`
 * bead instead, which takes it out of `bd ready` on its own. `charges` is the advocate's
 * flat counter, kept as a backstop for charges no outcome records (a launch iTerm refused,
 * the nightly stand-down), at the two caps' sum.
 */
export function retiredByVerdict(outcomes, charges, { executionRuns = EXECUTION_RUNS, infraEndings = INFRA_ENDINGS } = {}) {
  const c = verdictCounts(outcomes);
  return c.infra >= infraEndings || (Number(charges) || 0) >= executionRuns + infraEndings;
}

/** The `human` bead an approach-wrong verdict or a used-up cap files. Pure. */
export function verdictIssue({ bead, title = '', step, why, outcomes = [], owner = 'the owner' }) {
  const replan = step === 'replan';
  const rows = sinceEscalation(outcomes).map((o, i) => {
    const k = kindOf(o);
    const vwhy = typeof o.verdict === 'object' && o.verdict?.why ? ` — ${o.verdict.why}` : '';
    const ran = [o.model, o.effort ? `effort ${o.effort}` : ''].filter(Boolean).join(', ');
    return `${i + 1}. ${o.at || '?'} · ended \`${o.reason}\`${k ? ` · verdict \`${k}\`${vwhy}` : ''}${ran ? ` · ${ran}` : ''}`;
  });
  const head = replan
    ? `The last run at **${bead}** was judged \`approach-wrong\`: ${why}. It will not be re-dispatched as it stands.`
    : `**${bead}** has used up its retries: ${why}. It will not be dispatched again until this is answered.`;
  const ask = replan
    ? `Change the plan on ${bead} (its description, or split it), or say how it should be run, then close this bead. Closing it puts ${bead} back in the queue with a fresh budget.`
    : `Say what should happen to ${bead} — re-scope it, take it yourself, or drop it — then close this bead. Closing it puts ${bead} back in the queue with a fresh budget.`;
  const t = String(title || '').slice(0, 60);
  return {
    title: replan ? `Re-plan ${bead}: its approach was judged wrong${t ? ` — ${t}` : ''}` : `${bead} used up its retries${t ? ` — ${t}` : ''}`,
    body: [head, '', '**Every attempt since the last time it was put to a person:**', '', ...rows, '', ask, '', `Filed by the advocate for ${owner} (bc-apt0c, lib/runverdict.js).`].join('\n'),
  };
}
