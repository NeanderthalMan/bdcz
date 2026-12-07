/**
 * One eval, several models, N reps each — pass rates side by side. bc-dgx7.209.
 *
 *     b7e-modelsweep --only protocol/barebd --models haiku,sonnet --reps 5
 *
 * Four sessions did this by hand (bc-lca3m.4, .31, .35, .32) and disagreed on log layout, on
 * what decided pass or fail, and on whether `--model haiku` really ran haiku. `evals/arms.mjs`
 * repeats an eval across harness *trees*; this repeats it across *models* on one tree, and
 * reuses its `runRep`, `pool`, `tabulate` and `failureKey` — a model plays the part of an arm.
 *
 * ## A rep that ran the wrong model is not counted
 *
 * Every rep reports, from the `system/init` event of the agent it spawned, the model that
 * actually answered. If that does not match what was asked for — or no agent was spawned and
 * so nothing was reported — the rep is flagged and left out of the pass/total, because a
 * pass rate for "haiku" that includes a sonnet run is a number about nothing.
 *
 * ## The comparison
 *
 * A one-sided Fisher exact p for each pair of models: the chance of the higher-scoring one
 * of the two being ahead by this much were both really the same. Five reps a side cannot
 * reach 0.05 below a 5/5 against 0/5 split; the table prints the p rather than a verdict.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRep, pool, tabulate, failureKey, WHOLE } from './arms.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Does the id an agent reported satisfy the model that was asked for (`haiku`, or a full id)? */
export function modelMatches(requested, reported) {
  if (!requested || !reported) return false;
  const a = String(requested).toLowerCase();
  const b = String(reported).toLowerCase();
  return a === b || b.includes(a);
}

/** The model ids this rep's agents reported, in order. */
export const reportedModels = (r) => (Array.isArray(r.observed) ? r.observed.map((o) => o.initModel).filter(Boolean) : []);

/**
 * Why a rep must not be counted, or null. An errored rep with no verdict is still counted
 * as a fail only if it did reach an agent that ran the right model.
 */
export function flagFor(r) {
  const seen = reportedModels(r);
  if (!seen.length) return 'no init event reported a model — nothing shows which model ran';
  const wrong = seen.filter((m) => !modelMatches(r.arm, m));
  if (wrong.length) return `asked for ${r.arm}, init event reported ${[...new Set(wrong)].join(', ')}`;
  return null;
}

const logFact = (n) => {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
};
const logChoose = (n, k) => logFact(n) - logFact(k) - logFact(n - k);

/**
 * One-sided Fisher exact: given `a` passes of `an` and `b` of `bn`, the probability, were
 * both models equally likely to pass, that the first would have at least `a` of the
 * combined passes. Callers put the higher-rate model first.
 */
export function fisherOneSided(a, an, b, bn) {
  const pass = a + b;
  const n = an + bn;
  if (!an || !bn) return 1;
  let p = 0;
  for (let x = a; x <= Math.min(an, pass); x++) {
    if (pass - x > bn) continue;
    p += Math.exp(logChoose(an, x) + logChoose(bn, pass - x) - logChoose(n, pass));
  }
  return Math.min(1, p);
}

const pad = (s, n) => String(s).padEnd(n);
const lastWords = (r, n = 160) => String(r.said || '').replace(/\s+/g, ' ').trim().slice(-n);

/** Per-eval summary of one model's counted reps. */
function summary(counted) {
  const pass = counted.filter((r) => r.outcome === 'pass').length;
  const mean = (f) => (counted.length ? counted.reduce((s, r) => s + (f(r) || 0), 0) / counted.length : 0);
  // A graded score (helpers.mjs `score`, bc-ip8t0.19), over the reps that reached grading.
  const graded = counted.flatMap((r) => (Array.isArray(r.scores) ? r.scores.map((s) => s.value) : []));
  const score = graded.length ? graded.reduce((s, v) => s + v, 0) / graded.length : null;
  return { pass, total: counted.length, usd: mean((r) => r.costUsd), secs: mean((r) => r.ms) / 1000, score, scored: graded.length };
}

/** Everything the report says, as data: one entry per eval. Pure. */
export function analyse({ ids, models, results }) {
  return ids.map((id) => {
    const mine = results.filter((r) => r.id === id);
    const perModel = {};
    for (const m of models) {
      const all = mine.filter((r) => r.arm === m);
      const flagged = all.map((r) => ({ r, why: flagFor(r) })).filter((x) => x.why);
      const counted = all.filter((r) => !flagFor(r));
      const ids = [...new Set(counted.flatMap(reportedModels))];
      perModel[m] = { ...summary(counted), counted, flagged, reported: ids, reps: all.length };
    }
    const failures = models.flatMap((m) =>
      perModel[m].counted
        .filter((r) => r.outcome !== 'pass')
        .map((r) => ({ model: m, rep: r.rep + 1, outcome: r.outcome, key: failureKey(r), said: lastWords(r), denials: (r.observed || []).flatMap((o) => o.denials || []) })),
    );
    const pairs = [];
    for (let i = 0; i < models.length; i++) {
      for (let j = i + 1; j < models.length; j++) {
        let [x, y] = [models[i], models[j]];
        const rate = (m) => (perModel[m].total ? perModel[m].pass / perModel[m].total : 0);
        if (rate(y) > rate(x)) [x, y] = [y, x];
        const px = perModel[x];
        const py = perModel[y];
        pairs.push({ higher: x, lower: y, p: fisherOneSided(px.pass, px.total, py.pass, py.total) });
      }
    }
    // The whole-eval row in arms.mjs's own table, so assertion-level numbers are one call away.
    const assertions = tabulate(mine.filter((r) => !flagFor(r)), models, 0).filter((row) => row.name !== WHOLE);
    return { id, perModel, failures, pairs, assertions };
  });
}

/** The report as text. */
export function render({ ids, models, results, reps }) {
  const lines = [];
  const data = analyse({ ids, models, results });
  lines.push(`modelsweep — ${models.join(', ')}, ${reps} rep${reps === 1 ? '' : 's'} each`);
  const w = Math.max(4, ...ids.map((i) => i.length));
  lines.push('');
  lines.push(`${pad('eval', w)}  ${models.map((m) => pad(m, 36)).join('  ')}`.trimEnd());
  for (const d of data) {
    const cells = models.map((m) => {
      const s = d.perModel[m];
      const flag = s.flagged.length ? ` +${s.flagged.length} flagged` : '';
      return pad(`${s.pass}/${s.total} $${s.usd.toFixed(3)} ${Math.round(s.secs)}s ${s.reported.join('+') || '?'}${flag}`, 36);
    });
    lines.push(`${pad(d.id, w)}  ${cells.join('  ')}`.trimEnd());
  }
  for (const d of data) {
    const flagged = models.flatMap((m) => d.perModel[m].flagged.map((f) => ({ m, ...f })));
    if (flagged.length) {
      lines.push('', `${d.id} — flagged, not counted:`);
      for (const f of flagged) lines.push(`  ${f.m} rep ${f.r.rep + 1}: ${f.why}`);
    }
    if (d.failures.length) {
      lines.push('', `${d.id} — failures:`);
      for (const f of d.failures) {
        lines.push(`  ${f.model} rep ${f.rep} ${f.outcome.toUpperCase()}: ${f.key}`);
        if (f.said) lines.push(`    said: …${f.said}`);
        for (const x of f.denials.slice(0, 3)) lines.push(`    denied: ${x}`);
      }
    }
    if (models.some((m) => d.perModel[m].scored)) {
      lines.push('', `${d.id} — mean graded score: ${models.map((m) => `${m} ${d.perModel[m].scored ? `${d.perModel[m].score.toFixed(2)} (${d.perModel[m].scored})` : '—'}`).join(', ')}`);
    }
    if (d.pairs.length) {
      lines.push('', `${d.id} — one-sided Fisher p, higher vs lower:`);
      for (const p of d.pairs) lines.push(`  ${p.higher} > ${p.lower}: p = ${p.p.toFixed(4)}`);
    }
  }
  return lines.join('\n');
}

/** The `--json` form: one object per rep. */
export const repObjects = (results) =>
  results.map((r) => ({
    eval: r.id,
    model: r.arm,
    rep: r.rep + 1,
    outcome: r.outcome,
    counted: !flagFor(r),
    flag: flagFor(r),
    reported: reportedModels(r),
    failureKey: r.outcome === 'pass' ? null : failureKey(r),
    said: lastWords(r),
    denials: (r.observed || []).flatMap((o) => o.denials || []),
    costUsd: r.costUsd || 0,
    ms: r.ms || 0,
  }));

/**
 * Run every eval `reps` times on every model, `width` at a time, interleaved across models.
 * `runRepImpl(arm, id, { model, rep })` is injectable so a test can supply canned results.
 */
export async function sweep({ ids, models, reps = 3, width = 2, out = null, log = () => {}, runRepImpl = runRep, root = ROOT }) {
  const arms = models.map((m) => ({ name: m, tree: root }));
  const tasks = [];
  for (const id of ids) for (let rep = 0; rep < reps; rep++) for (const a of arms) tasks.push({ id, rep, a });
  if (out) fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  return pool(
    tasks.map(({ id, rep, a }) => async () => {
      const r = await runRepImpl(a, id, { model: a.name, rep });
      if (out) fs.appendFileSync(out, `${JSON.stringify(r)}\n`);
      const why = flagFor(r);
      log(`  ${pad(why ? 'FLAG' : r.outcome.toUpperCase(), 5)} ${pad(a.name, 8)} ${id} rep ${rep + 1}${why ? ` — ${why}` : r.outcome === 'pass' ? '' : ` — ${failureKey(r)}`}  $${(r.costUsd || 0).toFixed(3)}`);
      return r;
    }),
    width,
  );
}

export function parseArgs(argv) {
  const opts = { only: [], models: [], reps: 5, width: 2, out: null, json: false, help: false };
  const whole = (flag, v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} wants a whole number of at least 1, got ${JSON.stringify(v)}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let val = null;
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 0) [a, val] = [a.slice(0, eq), a.slice(eq + 1)];
    const next = () => (val !== null ? val : String(argv[++i] ?? ''));
    if (a === '--only') opts.only.push(next());
    else if (a === '--models') opts.models.push(...next().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--reps') opts.reps = whole('--reps', next());
    else if (a === '--width') opts.width = whole('--width', next());
    else if (a === '--out') opts.out = next();
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (opts.help) return opts;
  if (!opts.only.length || opts.only.some((o) => !o)) throw new Error('--only <id|prefix> is required: a sweep spends real money on a named eval, never on the suite');
  if (!opts.models.length) throw new Error('--models wants a comma list, e.g. haiku,sonnet,opus');
  if (new Set(opts.models).size !== opts.models.length) throw new Error('--models names a model twice');
  if (opts.models.length < 2) throw new Error('--models needs at least two models to compare');
  return opts;
}

export const defaultOut = () => path.join(os.tmpdir(), `modelsweep-${Date.now()}.jsonl`);
