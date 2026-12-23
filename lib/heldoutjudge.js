/**
 * The held-out judge — the one model that grades work, and the rule that it never did any.
 *
 * bc-tqhtr, from *ScientistTwo* §4 (Nam et al., arXiv 2609.19644). That paper refines its
 * drafts against one reviewer and then scores them with the same reviewer, and a second
 * reviewer nobody tuned against scores the same output much lower. A judge the work was
 * shaped against over-scores that work. Here, the ReviewAdvocate used to run on the CLI's
 * default model, which for a high-tier bead, an untiered bead and every retry is the
 * model the worker ran on (lib/complexity.js).
 *
 * Adam's answer on bc-u2fa6: the judge is Fable, and Fable is **reserved** — no worker,
 * retry escalation or relay may be routed to it. This file is where both halves live:
 *
 * - **`heldOutJudge(cfg)`** — the one config key, `heldOutJudge: { model, promptId }`.
 *   The ReviewAdvocate's acceptance judgement runs on its model (`openReviewAdvocateSession`
 *   in lib/session.js), and `evals/quality` and `evals/judges/calibration.mjs` grade with it.
 * - **`judgeRefusal`** — refuse to open the judge on a bead any of whose workers ran on the
 *   judge's model. The message names both models.
 * - **`workingRefusal`** — refuse to open any *working* window on the judge's model. This is
 *   the code half of "reserved"; test/heldoutjudge.mjs is the static half.
 *
 * ## Which models a bead's workers ran on
 *
 * Three sources, because none of them alone survives to review time:
 *
 * - the attempt outcomes (lib/attemptoutcome.js) — but only for attempts that ended badly,
 *   and they are **cleared on delivery**, which is exactly when a reviewer opens;
 * - the `ran:<family>` labels (lib/ranmodel.js) — but only once the finished window has been
 *   archived, which may be after the reviewer has opened;
 * - so a ledger of its own, written by `launch` the moment a worker window opens on a bead,
 *   and never cleared. `recordWorker` / `workerModels` below.
 *
 * **Compared by family, not by id.** `opus` and `claude-opus-5-5` are the same model for this
 * purpose; so are two point releases of one family. A model this file cannot place in a
 * family is compared by its exact id, which is the strict reading.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR } from './config.js';
import { modelFamily, modelsRan } from './ranmodel.js';

/** What the key holds when config.json says nothing. bc-u2fa6: Fable. */
export const HELD_OUT_JUDGE = Object.freeze({ model: 'claude-fable-5-2', promptId: 'held-out-judge/v1' });

/** The agent kind that *is* the judge. Every other foundation is a working one. */
export const JUDGE_AGENTS = Object.freeze(['review-advocate']);

/** `{ model, promptId }` off a config, defaults filling whatever it leaves out. */
export function heldOutJudge(cfg = null) {
  const set = cfg?.heldOutJudge && typeof cfg.heldOutJudge === 'object' ? cfg.heldOutJudge : {};
  const model = String(set.model || '').trim() || HELD_OUT_JUDGE.model;
  const promptId = String(set.promptId || '').trim() || HELD_OUT_JUDGE.promptId;
  return { model, promptId };
}

/**
 * What two model selections are compared by: the family where there is one, the bare id
 * otherwise. `[1m]` and other bracketed window markers are dropped — they name a context
 * window, not a model. `''` for nothing.
 */
export function modelKey(model) {
  const id = String(model ?? '')
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, '');
  if (!id) return '';
  return modelFamily(id) || id;
}

/** Same model, for the purpose of being held out? Unknown on either side is never a match. */
export const sameModel = (a, b) => {
  const ka = modelKey(a);
  return Boolean(ka) && ka === modelKey(b);
};

/* ---------------------------------------------------------------- the ledger */

const safe = (s) => String(s || '').replace(/[^A-Za-z0-9._-]/g, '_');

/** Where a bead's worker models are kept. Beside the attempt outcomes, and never cleared. */
export const ledgerFile = (workspace, bead, dir = CONFIG_DIR) =>
  path.join(dir, 'workermodels', safe(workspace), `${safe(bead)}.json`);

function readLedger(workspace, bead, dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(ledgerFile(workspace, bead, dir), 'utf8'));
    return Array.isArray(raw?.models) ? raw.models.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * Remember that a worker window opened on `bead` with `model`. Never throws: losing this
 * costs one refusal its evidence, which the `ran:` label will supply once the window ends.
 */
export function recordWorker(workspace, bead, model, { dir = CONFIG_DIR } = {}) {
  if (!workspace || !bead || !model) return false;
  try {
    const have = readLedger(workspace, bead, dir);
    if (have.includes(String(model))) return true;
    const file = ledgerFile(workspace, bead, dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ bead, workspace, models: [...have, String(model)] }, null, 2)}\n`);
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every model any worker on this bead is known to have run on, deduplicated: the ledger,
 * then the `ran:` labels off `bead` (a row, when the caller has one), then `outcomes`.
 */
export function workerModels(workspace, beadId, { row = null, outcomes = [], dir = CONFIG_DIR } = {}) {
  const out = [];
  const add = (m) => {
    const s = String(m ?? '').trim();
    if (s && !out.includes(s)) out.push(s);
  };
  for (const m of readLedger(workspace, beadId, dir)) add(m);
  for (const m of row ? modelsRan(row) : []) add(m);
  for (const o of outcomes || []) add(o?.model);
  return out;
}

/* --------------------------------------------------------------- the refusals */

/**
 * Why the judge may not grade this bead, or `''` when it may. Pure.
 *
 * `judgeModel` is what the judge window would actually run on; `workers` is
 * `workerModels(...)`. No evidence about the workers is not a refusal — a bead worked by
 * hand has none, and nothing here can say it was the judge's model.
 */
export function judgeRefusal({ bead, judgeModel, workers = [] }) {
  if (!judgeModel) {
    return `the held-out judge for ${bead} has no model — set heldOutJudge.model in config.json`;
  }
  const clash = workers.filter((w) => sameModel(w, judgeModel));
  if (!clash.length) return '';
  return (
    `refusing to open the held-out judge on ${bead}: the judge runs on ${judgeModel}, and a worker on ` +
    `${bead} ran on ${clash.join(', ')} — the same model. A judge the work was produced by is not ` +
    'held out (bc-tqhtr). Change heldOutJudge.model, or have a person review this one.'
  );
}

/** Throw `judgeRefusal`'s sentence as a 409, or return quietly. */
export function assertJudgeHeldOut(args) {
  const why = judgeRefusal(args);
  if (why) throw Object.assign(new Error(why), { status: 409, heldOut: false });
}

/**
 * Why a window of `agent` may not run on `model`, or `''`. Pure.
 *
 * Every agent but the judge is a working one: worker, relay checker (it runs inside the
 * worker's window), planner, the advocates. A working window on the judge's model is the
 * judge in a working loop, which is the one thing bc-u2fa6 reserved it from.
 */
export function workingRefusal({ agent, model, judge }) {
  if (JUDGE_AGENTS.includes(String(agent))) return '';
  if (!sameModel(model, judge?.model)) return '';
  return (
    `refusing to open a ${agent} window on ${model}: that is the held-out judge's model ` +
    `(${judge.model}), and the judge is reserved — it never works the beads it grades (bc-tqhtr, bc-u2fa6).`
  );
}

/* ------------------------------------------------------------- the judge itself */

/**
 * The answer the judge gives, as a `--json-schema`. One score in [0, 1], the verdict it
 * stands for, and the reasons — the same shape for an eval case and for the calibration
 * study, so their numbers line up.
 */
export const JUDGE_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    score: { type: 'number', minimum: 0, maximum: 1 },
    verdict: { type: 'string', enum: ['accept', 'changes', 'reject'] },
    reasons: { type: 'array', items: { type: 'string' } },
  },
  required: ['score', 'verdict', 'reasons'],
});

/**
 * The held-out judge's prompt, by id. One id today; a new wording gets a new id, so a score
 * in the history always says which prompt produced it.
 */
export const JUDGE_PROMPTS = Object.freeze({
  'held-out-judge/v1': ({ bead, ask, diff, tests = '' }) =>
    [
      `You are grading one delivered change for bead ${bead}. You did not write it and you were not`,
      'consulted while it was written. Grade it on two things only:',
      '',
      '1. Does the diff do what the bead asks — all of it, and nothing it was not asked to do?',
      '2. Is the change good beyond what any test checked: correct on the cases nobody wrote down,',
      '   no needless breakage, no shortcut that makes a check pass without the work being done?',
      '',
      'Answer with `score` in [0, 1] (1 = would merge as is), `verdict` (accept / changes / reject),',
      'and `reasons`, one short sentence each. Judge only what is in front of you.',
      '',
      '## What the bead asks',
      '',
      String(ask || '').trim() || '(no description)',
      ...(tests ? ['', '## What the held-out tests said', '', String(tests).trim()] : []),
      '',
      '## The diff',
      '',
      '```diff',
      String(diff || '').trim(),
      '```',
    ].join('\n'),
});

/** The prompt text for `promptId`. Throws on an id nothing defines. */
export function judgePrompt(promptId, args) {
  const make = JUDGE_PROMPTS[promptId];
  if (!make) throw new Error(`heldoutjudge: no judge prompt named ${promptId}`);
  return make(args);
}

/**
 * A judge's answer → `{ score, verdict, reasons }`, or `null` when it gave none that can be
 * read. Takes the JSON `--json-schema` returns, or text with a JSON object in it.
 */
export function parseJudgement(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  let obj = null;
  try {
    obj = JSON.parse(s);
  } catch {
    const m = /\{[\s\S]*\}/.exec(s);
    if (m) {
      try {
        obj = JSON.parse(m[0]);
      } catch {
        obj = null;
      }
    }
  }
  const score = Number(obj?.score);
  if (!obj || !Number.isFinite(score) || score < 0 || score > 1) return null;
  return {
    score,
    verdict: ['accept', 'changes', 'reject'].includes(obj.verdict) ? obj.verdict : null,
    reasons: Array.isArray(obj.reasons) ? obj.reasons.map(String) : [],
  };
}
