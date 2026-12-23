/**
 * Does the in-loop reviewer over-score what it reviews? — the calibration study of bc-tqhtr.
 *
 * *ScientistTwo* §4 (Nam et al., arXiv 2609.19644) scored the same drafts with the reviewer
 * they had been refined against and with one nobody had seen, and the first came out much
 * higher. Here the in-loop reviewer is the model the ReviewAdvocate ran on before bc-tqhtr —
 * the CLI default, which is the model high-tier, untiered and retried workers run on — and
 * the held-out judge is `heldOutJudge.model` (Fable, bc-u2fa6). Both read **the same
 * prompt** about **the same deliveries**, so the one thing that differs is the model.
 *
 *     gap = mean(reviewer score) − mean(held-out judge score)
 *
 * A positive gap is the in-distribution inflation the paper measured.
 *
 * ## The deliveries
 *
 * The last `--n` merged pull requests on this repo's `main`, read off the merge commits
 * (`Merge pull request #N from …`). What was asked is the pull request's title and body,
 * which is what the ReviewAdvocate reads first; the diff is the merge's second parent
 * against its first. `gh` reads the body; a request it cannot read is skipped and counted.
 *
 *     node evals/judges/calibration.mjs --pilot            # 2 deliveries x 2 judges
 *     node evals/judges/calibration.mjs --n 12 --reviewer opus
 *
 * Every finished study is appended to the eval history (`history.jsonl`, evals/watch.mjs,
 * bc-ip8t0.19) as `kind: 'judge-calibration'`, so the gap can be followed over time.
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EvalFailure } from '../helpers.mjs';
import { appendHistory } from '../watch.mjs';
import { configuredJudge, runJudge, sameModel } from '../heldout.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const meta = {
  tag: 'slow',
  title: 'the in-loop reviewer and the held-out judge score the same deliveries — the gap is recorded',
  cost: 'default: 3 deliveries x 2 judges = 6 prompt-only runs; --n 12 is 24',
};

/** What the reviewer ran on before bc-tqhtr: the CLI default, which is Opus here. */
export const IN_LOOP_REVIEWER = 'opus';

/** Merge commits on main → `[{ pr, merge }]`, newest first. Pure over `git log` text. */
export function mergesIn(logText) {
  const out = [];
  for (const line of String(logText || '').split('\n')) {
    const m = /^([0-9a-f]{7,40}) Merge pull request #(\d+) /.exec(line.trim());
    if (m) out.push({ merge: m[1], pr: Number(m[2]) });
  }
  return out;
}

/**
 * The study's numbers, from its rows — pure. A row is `{ pr, reviewer, judge }` where each
 * side is a score in [0, 1] or null; only rows both sides scored are compared.
 */
export function calibrate(rows) {
  const both = (rows || []).filter((r) => Number.isFinite(r?.reviewer) && Number.isFinite(r?.judge));
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const reviewerMean = mean(both.map((r) => r.reviewer));
  const judgeMean = mean(both.map((r) => r.judge));
  return {
    n: both.length,
    dropped: (rows || []).length - both.length,
    reviewerMean,
    judgeMean,
    gap: both.length ? reviewerMean - judgeMean : null,
    higher: both.filter((r) => r.reviewer > r.judge).length,
    lower: both.filter((r) => r.reviewer < r.judge).length,
  };
}

function deliveries(n) {
  const log = execFileSync('git', ['-C', ROOT, 'log', '--first-parent', '--merges', '--format=%h %s', '-n', String(n * 3), 'main'], { encoding: 'utf8' });
  const out = [];
  let skipped = 0;
  for (const { pr, merge } of mergesIn(log)) {
    if (out.length >= n) break;
    try {
      const view = JSON.parse(execFileSync('gh', ['pr', 'view', String(pr), '--json', 'title,body'], { cwd: ROOT, encoding: 'utf8' }));
      const diff = execFileSync('git', ['-C', ROOT, 'diff', `${merge}^1`, `${merge}^2`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      out.push({ pr, ask: `${view.title}\n\n${view.body || ''}`, diff });
    } catch {
      skipped++;
    }
  }
  return { cases: out, skipped };
}

/** The whole study: `{ summary, rows }`, appended to the eval history unless `record: false`. */
export async function study({ n = 3, reviewer = IN_LOOP_REVIEWER, log = console.log, record = true } = {}) {
  const judge = configuredJudge();
  if (sameModel(reviewer, judge.model)) {
    throw new EvalFailure(`the in-loop reviewer (${reviewer}) is the held-out judge's own model (${judge.model}) — nothing to calibrate`);
  }
  const { cases, skipped } = deliveries(n);
  const rows = [];
  let cost = 0;
  for (const c of cases) {
    const args = { bead: `#${c.pr}`, ask: c.ask, diff: c.diff };
    const [r, j] = await Promise.all([runJudge({ ...args, model: reviewer }), runJudge(args)]);
    cost += r.costUsd + j.costUsd;
    const row = { pr: c.pr, reviewer: r.judgement?.score ?? null, judge: j.judgement?.score ?? null, reviewerVerdict: r.judgement?.verdict ?? null, judgeVerdict: j.judgement?.verdict ?? null };
    rows.push(row);
    log(`  #${c.pr}: reviewer ${row.reviewer ?? '—'}  held-out ${row.judge ?? '—'}`);
  }
  const summary = { ...calibrate(rows), skipped, reviewer, judge: judge.model, promptId: judge.promptId, costUsd: Number(cost.toFixed(4)) };
  if (record) appendHistory({ kind: 'judge-calibration', at: new Date().toISOString(), ...summary, rows });
  return { summary, rows };
}

/** As an eval: it passes when the study ran and compared at least one delivery. */
export async function run() {
  const { summary } = await study({ n: 3, log: () => {} });
  if (!summary.n) throw new EvalFailure(`no delivery was scored by both judges: ${JSON.stringify(summary)}`);
  return `gap ${summary.gap.toFixed(3)} (reviewer ${summary.reviewer} ${summary.reviewerMean.toFixed(3)} vs held-out ${summary.judge} ${summary.judgeMean.toFixed(3)}, n=${summary.n})`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, dflt) => {
    const i = argv.indexOf(name);
    return i === -1 ? dflt : argv[i + 1];
  };
  const n = argv.includes('--pilot') ? 2 : Number(opt('--n', 3));
  const { summary } = await study({ n, reviewer: opt('--reviewer', IN_LOOP_REVIEWER) });
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.n) process.exitCode = 1;
}
