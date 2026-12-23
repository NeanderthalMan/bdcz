/**
 * One eval, two (or more) harness versions, N reps each — and what the edit changed in
 * behaviour. bc-lca3m.3.
 *
 *     npm run evals -- --only protocol/worktreefirst --arm base=origin/main --arm candidate=.
 *     npm run evals -- --only protocol/claimonfile --arm base=HEAD~1 --arm candidate=HEAD --reps 5 --model haiku
 *
 * ## What an arm is
 *
 * A whole beadcause tree. `name=<ref>` is a commit git can resolve here, unpacked with
 * `git archive` into a throwaway directory; `name=<path>` is a checkout on disk as it
 * stands, uncommitted edits and all — which is how an edit is tried before it is a commit.
 * Each rep runs in its own `node` process, importing the eval, `evals/helpers.mjs` and so
 * every `lib/` file *from that arm's tree* — and `runBriefed` gives the spawned `claude` a
 * config dir whose `skills/` is that arm's, so a skill edit is measured too (bc-ip8t0.30;
 * `evals/foundations/skillprobe` is the check): the worker foundation, the role, the memory
 * brief, the protocol kit's HOUSE_RULES. Whatever a harness edit touches, the arm that
 * carries it runs it and the other does not. A tree rather than a list of knobs because a
 * list of knobs is a guess about which files a harness is made of, and the edit worth
 * testing is always the one somebody did not think was part of it.
 *
 * ## What it reports, and what it does not claim
 *
 * Per arm: the eval's pass rate, and each named assertion's (`check` in helpers.mjs,
 * `expect` in protocol.mjs) — passes over the reps that *reached* it, since an eval stops
 * at its first failure. An eval, or a tree from before bc-lca3m.3, that names no
 * assertions still reports its first failure's message as the row. Then where the reps of
 * one arm disagreed, rep by rep, and which files differ between the arms — so the reader
 * can see what the contrast is a contrast *of*, and is told outright when the eval itself
 * is among them.
 *
 * It is evidence, not a gate. The exit code says whether every rep *ran*, never which arm
 * won: three reps a side cannot tell two-in-three from three-in-three, and both arms share
 * one model's blind spots (Harness² is explicit that its probes are noisy for exactly
 * that reason). Read the table, then the traces in `--out`, then decide.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

/** The line a child prints its result on, so an eval that logs cannot be mistaken for it. */
const MARK = '@@evals-arm-result@@ ';

/** The whole-eval row's name — first in every table. */
export const WHOLE = '(the eval as a whole)';

/* -------------------------------------------------------------------------- arms */

/** `base=origin/main` → `{ name: 'base', spec: 'origin/main' }`; a bare spec names itself. */
export function parseArm(text) {
  const s = String(text || '');
  const eq = s.indexOf('=');
  const arm = eq > 0 ? { name: s.slice(0, eq), spec: s.slice(eq + 1) } : { name: s, spec: s };
  if (!arm.name || !arm.spec) throw new Error(`--arm wants name=<ref|path>, got ${JSON.stringify(s)}`);
  return arm;
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
const tryGit = (cwd, ...args) => {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
};

/** Every file under `dir` but node_modules and .git — for a path arm that is not a git checkout. */
function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else if (e.isFile() || e.isSymbolicLink()) out.push(r);
  }
  return out;
}

/**
 * Turn an arm's spec into a tree on disk that an eval can be imported from.
 *
 * A directory wins over a ref of the same spelling, because `.` and `../beadcause-wt-x`
 * are the commonest candidates and neither should be read as a branch name. A ref is
 * unpacked rather than checked out as a worktree: nothing is registered with git, so a
 * run killed halfway leaves a temp directory and not a stale worktree entry. Its
 * `node_modules` is a link to this checkout's — the dependencies are not the harness.
 */
export function resolveArm(arm, { root = ROOT } = {}) {
  const asPath = path.resolve(root, arm.spec);
  if (fs.existsSync(asPath) && fs.statSync(asPath).isDirectory()) {
    if (!fs.existsSync(path.join(asPath, 'evals', 'helpers.mjs'))) {
      throw new Error(`arm ${arm.name}: ${asPath} is not a beadcause tree — it has no evals/helpers.mjs`);
    }
    if (!fs.existsSync(path.join(asPath, 'node_modules'))) {
      throw new Error(`arm ${arm.name}: ${asPath} has no node_modules — link the main checkout's in, or name a ref instead`);
    }
    const listed = tryGit(asPath, 'ls-files', '-co', '--exclude-standard');
    const head = tryGit(asPath, 'rev-parse', '--short', 'HEAD');
    const dirty = head && tryGit(asPath, 'status', '--porcelain', '--untracked-files=no');
    return {
      ...arm,
      kind: 'path',
      tree: asPath,
      label: `${asPath}${head ? ` (${head}${dirty ? ' + uncommitted edits' : ''})` : ''}`,
      files: listed !== null ? listed.split('\n').filter(Boolean) : walk(asPath),
      cleanup() {},
    };
  }
  const sha = tryGit(root, 'rev-parse', '--verify', '--quiet', `${arm.spec}^{commit}`);
  if (!sha) throw new Error(`arm ${arm.name}: ${arm.spec} is neither a directory nor a commit git can resolve here`);
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), `evals-arm-${arm.name.replace(/[^\w.-]/g, '_')}-`));
  try {
    const tar = execFileSync('git', ['archive', '--format=tar', sha], { cwd: root, maxBuffer: 1024 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', tree], { input: tar });
    fs.symlinkSync(fs.realpathSync(path.join(root, 'node_modules')), path.join(tree, 'node_modules'));
  } catch (err) {
    fs.rmSync(tree, { recursive: true, force: true });
    throw err;
  }
  return {
    ...arm,
    kind: 'ref',
    sha,
    tree,
    label: `${arm.spec} (${sha.slice(0, 8)})`,
    files: git(root, 'ls-tree', '-r', '--name-only', sha).split('\n').filter(Boolean),
    cleanup: () => fs.rmSync(tree, { recursive: true, force: true }),
  };
}

/** Files that differ between two resolved arms, by content: what the contrast is a contrast of. */
export function harnessDiff(a, b) {
  const inA = new Set(a.files);
  const inB = new Set(b.files);
  const out = [];
  for (const f of [...new Set([...a.files, ...b.files])].sort()) {
    if (!inB.has(f)) out.push({ file: f, how: 'only in ' + a.name });
    else if (!inA.has(f)) out.push({ file: f, how: 'only in ' + b.name });
    else {
      let same = false;
      try {
        same = fs.readFileSync(path.join(a.tree, f)).equals(fs.readFileSync(path.join(b.tree, f)));
      } catch {}
      if (!same) out.push({ file: f, how: 'changed' });
    }
  }
  return out;
}

/* ----------------------------------------------------------------------- one rep */

/**
 * Why a rep must not count, when its agent ran under a harness other than the one asked for
 * (bc-d5xio), or null. A tree older than `--harness` ignores BEADCAUSE_EVAL_HARNESS and runs
 * `claude`, and its runs carry no `harness` field. Without this check, `--harness freehand
 * --arm base=<old tree>` would compare two harnesses and report it as two trees.
 */
export function harnessMismatch(observed, env = process.env) {
  const wanted = String(env.BEADCAUSE_EVAL_HARNESS || 'claude').trim() || 'claude';
  const ran = [...new Set((observed || []).map((o) => o?.harness || 'claude'))];
  const wrong = ran.filter((h) => h !== wanted);
  if (!wrong.length) return null;
  return `asked for --harness ${wanted}, but this tree ran its agent under ${wrong.join(', ')}. ` +
    'A tree older than --harness always runs claude, so this arm would compare harnesses, not trees';
}

/**
 * The child side: import the eval from `tree`, run it once, print one result line.
 *
 * Everything is optional on the far side — `checks` and `resetChecks` only exist in trees
 * from bc-lca3m.3 on — because the commonest base is an older commit.
 */
export async function runChild(tree, id, model) {
  const helpers = await import(pathToFileURL(path.join(tree, 'evals', 'helpers.mjs')).href);
  const out = { outcome: 'pass', said: '', message: null, check: null, checks: null, scores: null, costUsd: 0, ms: 0, observed: null };
  const t0 = Date.now();
  try {
    const mod = await import(pathToFileURL(path.join(tree, 'evals', `${id}.mjs`)).href);
    helpers.resetSpend?.();
    helpers.resetChecks?.();
    helpers.resetScores?.();
    helpers.resetObserved?.();
    out.said = String((await mod.run({ model: model || null })) ?? '');
  } catch (err) {
    out.outcome = helpers.EvalFailure && err instanceof helpers.EvalFailure ? 'fail' : 'error';
    out.message = String(err?.message ?? err);
    if (out.outcome === 'error' && err?.stack) out.message = String(err.stack);
    out.check = err?.check ?? null;
  }
  out.checks = typeof helpers.checks === 'function' ? helpers.checks() : null;
  out.scores = typeof helpers.scores === 'function' ? helpers.scores() : null;
  out.observed = typeof helpers.observed === 'function' ? helpers.observed() : null;
  out.costUsd = helpers.spent?.() ?? 0;
  out.ms = Date.now() - t0;
  const mismatch = harnessMismatch(out.observed);
  if (mismatch) {
    out.outcome = 'error';
    out.message = mismatch;
    out.check = null;
  }
  process.stdout.write(`\n${MARK}${JSON.stringify(out)}\n`);
}

/** The parent side: one rep of one eval in one arm, in a process of its own. */
export function runRep(arm, id, { model = null, rep = 0, self = fileURLToPath(import.meta.url) } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [self, '--child', arm.tree, id, model || ''], { cwd: arm.tree, env: process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => {
      const line = stdout.split('\n').reverse().find((l) => l.startsWith(MARK));
      let r;
      try {
        r = JSON.parse(line.slice(MARK.length));
      } catch {
        r = { outcome: 'error', message: `the rep exited ${code} without a result: ${stderr.trim().split('\n').slice(-3).join(' | ') || 'no stderr'}`, checks: null, costUsd: 0 };
      }
      resolve({ arm: arm.name, rep, id, ms: Date.now() - t0, ...r });
    });
  });
}

/* ----------------------------------------------------------------- the reckoning */

/**
 * A failure with no assertion name, as a row name: its first line with the run-specific
 * parts — step numbers, hashes — taken out, so two reps that failed the same way share a row.
 */
export function failureKey(r) {
  if (r.check) return r.check;
  const first = String(r.message || '').split('\n')[0];
  const key = first
    .replace(/\b[0-9a-f]{7,40}\b/g, '<sha>')
    .replace(/\d+(\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  return `${r.outcome === 'error' ? 'error: ' : ''}${key || '(no message)'}`;
}

/**
 * Rows of `{ name, arms: { <arm>: { pass, fail, reps } } }`: the whole eval first, then each
 * assertion in the order the reps met it. `pass + fail` below `reps` means some reps never
 * got that far.
 */
export function tabulate(results, armNames, reps) {
  const rows = new Map();
  const row = (name) => {
    if (!rows.has(name)) rows.set(name, { name, arms: Object.fromEntries(armNames.map((a) => [a, { pass: 0, fail: 0, reps }])) });
    return rows.get(name);
  };
  row(WHOLE);
  for (const r of results) {
    const whole = row(WHOLE).arms[r.arm];
    if (r.outcome === 'pass') whole.pass++;
    else whole.fail++;
    if (Array.isArray(r.checks) && r.checks.length) {
      for (const c of r.checks) row(c.name).arms[r.arm][c.ok ? 'pass' : 'fail']++;
      // An eval that names some assertions and fails one it did not name: that one too.
      if (r.outcome !== 'pass' && !r.check) row(failureKey(r)).arms[r.arm].fail++;
    } else if (r.outcome !== 'pass') {
      row(failureKey(r)).arms[r.arm].fail++;
    }
  }
  return [...rows.values()];
}

/**
 * Rows of `{ name, arms: { <arm>: { n, mean } } }` for every graded score the reps
 * recorded (`score` in helpers.mjs, bc-ip8t0.19). `n` is the reps that reached it — a rep
 * that failed before it was graded has no score, which is not the same as scoring zero.
 */
export function scoreRows(results, armNames) {
  const rows = new Map();
  for (const r of results) {
    for (const s of Array.isArray(r.scores) ? r.scores : []) {
      if (!rows.has(s.name)) rows.set(s.name, { name: s.name, arms: Object.fromEntries(armNames.map((a) => [a, { n: 0, sum: 0 }])) });
      const c = rows.get(s.name).arms[r.arm];
      if (!c) continue;
      c.n++;
      c.sum += s.value;
    }
  }
  return [...rows.values()].map((row) => ({
    name: row.name,
    arms: Object.fromEntries(Object.entries(row.arms).map(([a, c]) => [a, { n: c.n, mean: c.n ? c.sum / c.n : null }])),
  }));
}

const rate = (c) => (c.pass + c.fail ? c.pass / (c.pass + c.fail) : null);

/** `2/3`, `1/1 (2 never got here)`, `—` — and `≠` where this arm's reps disagreed. */
export function cell(c) {
  const reached = c.pass + c.fail;
  if (!reached) return '—';
  const split = c.pass && c.fail ? ' ≠' : '';
  return `${c.pass}/${reached}${reached < c.reps ? ` (${c.reps - reached} never got here)` : ''}${split}`;
}

/** The change in pass rate from the first arm to `other`, in points, or '' when either never got there. */
export function contrast(row, base, other) {
  const a = rate(row.arms[base]);
  const b = rate(row.arms[other]);
  if (a === null || b === null) return '';
  const d = Math.round((b - a) * 100);
  return d === 0 ? 'same' : `${d > 0 ? '+' : ''}${d} pts`;
}

const pad = (s, n) => String(s).padEnd(n);

/** The report, as text. Pure, so the gate can test it on made-up results. */
export function render({ id, arms, results, reps, diff = [], out = null }) {
  const names = arms.map((a) => a.name);
  const rows = tabulate(results.filter((r) => r.id === id), names, reps);
  const lines = [];
  lines.push(`${id} — ${reps} rep${reps === 1 ? '' : 's'} per arm`);
  for (const a of arms) {
    const mine = results.filter((r) => r.id === id && r.arm === a.name);
    const usd = mine.reduce((s, r) => s + (r.costUsd || 0), 0);
    const secs = mine.length ? Math.round(mine.reduce((s, r) => s + (r.ms || 0), 0) / mine.length / 1000) : 0;
    lines.push(`  ${pad(a.name, 12)} ${a.label}   $${usd.toFixed(3)}, ~${secs}s a rep`);
  }
  lines.push('');

  const cols = [...names, ...names.slice(1).map((n) => `${n} vs ${names[0]}`)];
  const table = rows.map((r) => [r.name, ...names.map((n) => cell(r.arms[n])), ...names.slice(1).map((n) => contrast(r, names[0], n))]);
  const widths = [Math.max(9, ...table.map((t) => t[0].length)), ...cols.map((c, i) => Math.max(c.length, ...table.map((t) => t[i + 1].length)))];
  lines.push(`  ${pad('assertion', widths[0])}  ${cols.map((c, i) => pad(c, widths[i + 1])).join('  ')}`);
  for (const t of table) lines.push(`  ${t.map((v, i) => pad(v, widths[i])).join('  ')}`.trimEnd());
  lines.push('');

  const graded = scoreRows(results.filter((r) => r.id === id), names);
  if (graded.length) {
    lines.push('scores — the mean over the reps that were graded:');
    for (const g of graded) {
      const cells = names.map((n) => `${n} ${g.arms[n].mean === null ? '—' : `${g.arms[n].mean.toFixed(2)} (${g.arms[n].n})`}`);
      lines.push(`  ${g.name}: ${cells.join(', ')}`);
    }
    lines.push('');
  }

  const split = names.filter((n) => {
    const w = rows[0].arms[n];
    return w.pass && w.fail;
  });
  if (split.length) {
    lines.push('where the reps disagreed:');
    for (const n of split) {
      const mine = results.filter((r) => r.id === id && r.arm === n).sort((a, b) => a.rep - b.rep);
      lines.push(`  ${n}: ${mine.map((r) => `rep ${r.rep + 1} ${r.outcome === 'pass' ? 'pass' : `${r.outcome.toUpperCase()} (${failureKey(r)})`}`).join(', ')}`);
    }
  } else {
    lines.push('the reps of each arm agreed on the outcome — which at this many reps is weak evidence that they always would');
  }
  lines.push('');

  if (arms.length > 1) {
    const between = `${names[0]} and ${names.slice(1).join(', ')}`;
    if (!diff.length) lines.push(`no file differs between ${between}: any contrast above is noise`);
    else {
      lines.push(`${diff.length} file${diff.length === 1 ? '' : 's'} differ between ${between}:`);
      for (const d of diff.slice(0, 25)) lines.push(`  ${d.how === 'changed' ? '' : `(${d.how}) `}${d.file}`);
      if (diff.length > 25) lines.push(`  … ${diff.length - 25} more`);
      const measuring = diff.filter((d) => d.file === `evals/${id}.mjs` || /^evals\/[^/]+\.mjs$/.test(d.file));
      if (measuring.length) {
        lines.push(
          `the eval or its kit is itself among them (${measuring.map((d) => d.file).join(', ')}) — fine when the edit is to what the kit seeds (HOUSE_RULES), but where it changes what is asserted, that part of the contrast is a change of measurement, not of behaviour`,
        );
      }
    }
    lines.push('');
  }
  lines.push(`evidence, not a verdict: ${reps} rep${reps === 1 ? '' : 's'} a side, one model's biases on both — read the traces before adopting or rejecting the edit${out ? `\nevery rep, with its full failure trace, is in ${out}` : ''}`);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ the lesson */

/**
 * The comment `--lesson-for <bead>` leaves on the bead that made the edit: the situation
 * (which arms, which eval, how many reps, on what model), the per-assertion table exactly
 * as printed, and where the full traces are. Harness²'s EXPERIENCE.md step. It records
 * what was measured and says outright that it is not a verdict — the person who passed
 * the flag decided the contrast mattered, and what they concluded is theirs to add.
 */
export function lessonComment({ ids, arms, reps, model = null, reports, out = null }) {
  const lines = [`A/B evidence for the harness edit this bead made (npm run evals --arm, bc-lca3m.21).`, ''];
  lines.push(`situation: ${ids.join(', ')} — ${arms.map((a) => `${a.name}=${a.spec}`).join(' vs ')}, ${reps} rep${reps === 1 ? '' : 's'} per arm${model ? `, on ${model}` : ''}`);
  lines.push(`traces: ${out || '(not kept — pass --out <file> next time)'}`);
  lines.push('', ...reports.flatMap((r) => ['```', r, '```', '']));
  lines.push('This is evidence, not a verdict; the lesson drawn from it belongs in a reply below.');
  return lines.join('\n');
}

/** Post `text` as a comment on `bead` with `bd comment`; throws with bd's own words if it refuses. */
export function postComment(bead, text, { run = execFileSync } = {}) {
  try {
    run('bd', ['comment', bead, text], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    throw new Error(`could not comment on ${bead}: ${String(err.stderr || err.message).trim()}`);
  }
}

/* -------------------------------------------------------------------- the study */

/** Run `tasks` (thunks) `width` at a time, results in task order. */
export async function pool(tasks, width) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, worker));
  return results;
}

/**
 * The A/B: resolve every arm, run each eval `reps` times in each, print a report per eval.
 * Reps are interleaved across arms so a model having a bad ten minutes lands on both.
 * Returns `{ results, reports, errored }`; `errored` counts reps that did not run to a
 * verdict, which is the only thing the exit code reflects.
 */
export async function abRun({ ids, arms: specs, reps = 3, width = 2, model = null, out = null, lessonFor = null, post = postComment, log = console.log, root = ROOT, runRepImpl = runRep }) {
  if (specs.length < 2) throw new Error('an A/B needs at least two --arm');
  const dup = specs.map((a) => a.name).find((n, i, all) => all.indexOf(n) !== i);
  if (dup) throw new Error(`two arms are both called ${dup}`);
  const arms = [];
  try {
    for (const s of specs) arms.push(resolveArm(s, { root }));
    for (const id of ids) {
      for (const a of arms) {
        if (!fs.existsSync(path.join(a.tree, 'evals', `${id}.mjs`))) throw new Error(`arm ${a.name} has no evals/${id}.mjs`);
      }
    }
    const tasks = [];
    for (const id of ids) for (let rep = 0; rep < reps; rep++) for (const a of arms) tasks.push({ id, rep, a });
    log(`evals A/B — ${ids.join(', ')}: ${arms.length} arms x ${reps} reps = ${tasks.length} runs, ${width} at a time${model ? `, on ${model}` : ''}\n`);
    const results = await pool(
      tasks.map(({ id, rep, a }) => async () => {
        const r = await runRepImpl(a, id, { model, rep });
        if (out) fs.appendFileSync(out, `${JSON.stringify(r)}\n`);
        log(`  ${pad(r.outcome.toUpperCase(), 5)} ${pad(a.name, 12)} ${id} rep ${rep + 1}${r.outcome === 'pass' ? '' : ` — ${failureKey(r)}`}  $${(r.costUsd || 0).toFixed(3)}`);
        return r;
      }),
      width,
    );
    const reports = ids.map((id) => {
      const diff = arms.slice(1).flatMap((b) => harnessDiff(arms[0], b));
      const seen = new Set();
      return render({ id, arms, results, reps, diff: diff.filter((d) => !seen.has(d.file) && seen.add(d.file)), out });
    });
    for (const r of reports) log(`\n${r}`);
    if (lessonFor) {
      post(lessonFor, lessonComment({ ids, arms: specs, reps, model, reports, out }));
      log(`\nlesson left as a comment on ${lessonFor}`);
    }
    return { results, reports, errored: results.filter((r) => r.outcome === 'error').length };
  } finally {
    for (const a of arms) a.cleanup();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--child') {
  await runChild(process.argv[3], process.argv[4], process.argv[5]);
}
