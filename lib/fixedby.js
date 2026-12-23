/**
 * `lib/fixedby.js` — does `ref` already carry a passing check for a bead, and which merge
 * brought it. `bin/b7e-fixedby` is the argv and the printing; this is everything a test can
 * drive without a process.
 *
 * bc-xl7n.425. Four reviewer-finding beads (bc-xl7n.408.3, .408.4, .414.3, .414.4) were each
 * fixed by a *sibling's* merge, so `b7e-landed` (which matches commit subjects by the bead's
 * own id) found nothing, and `b7e-premise` (which reads code spans in the bead text) never
 * looks at tests tagged with the id. Each session proved it by hand — `grep` the id in test/,
 * `sed` the check, `git log -S`, run the suite — before calling `verified-done`. This is
 * that, once: every line in a test file at `ref` that quotes the id, the commit that
 * introduced it, the pull request it came in with, and that file's run at `ref`.
 *
 * The id match is `lib/mentions.js` (`mentionsIn`), so a quote of `bc-xl7n.408.30` is never
 * a quote of `bc-xl7n.408.3`. The run happens in a detached scratch worktree of `ref`
 * (`lib/checks.js`), always removed in a `finally`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { mentionsIn, prefixOf } from './mentions.js';
import { makeRefWorktree, removeRefWorktree } from './checks.js';
import { NO_LAUNCH, suiteEnv } from './launchguard.js';

export const EXIT_COVERED = 0;
export const EXIT_FAILING = 1;
export const EXIT_UNCOVERED = 3;

const git = (root, args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

/** True when `ref` names a commit in `root`. */
export function refResolves(root, ref) {
  try {
    git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * A suite is what scripts/test.mjs runs: a top-level `test/*.mjs`. A fixture or helper that
 * quotes the id is listed but never run as one — running `test/fixtures/x.json` is a false
 * FAILING, and an id quoted only in `test/helpers/` would be COVERED having run no check
 * (review c3).
 */
export const isSuite = (file) => /^test\/[^/]+\.mjs$/.test(file);

/**
 * Every line under test/ at `ref` that quotes exactly `id`: `{ file, line, name }`, where
 * `name` is the line's own text, trimmed — the check's label as written.
 */
export function taggedChecks(root, ref, id) {
  const prefix = prefixOf(id);
  if (!prefix) return [];
  const want = id.toLowerCase();
  let out = '';
  try {
    out = git(root, ['grep', '-n', '-I', '-F', '--no-color', id, ref, '--', 'test']);
  } catch (err) {
    if (err.status === 1) return []; // git grep: no match
    throw err;
  }
  const hits = [];
  const head = `${ref}:`;
  for (const raw of out.split('\n')) {
    if (!raw.startsWith(head)) continue;
    const m = /^(.+?):(\d+):(.*)$/.exec(raw.slice(head.length));
    if (!m) continue;
    const text = m[3].replace(/\r$/, '');
    if (!mentionsIn(text, prefix).includes(want)) continue;
    hits.push({ file: m[1], line: Number(m[2]), name: text.trim() });
  }
  return hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

const isAncestor = (root, a, b) => {
  try {
    git(root, ['merge-base', '--is-ancestor', a, b]);
    return true;
  } catch {
    return false;
  }
};

/** The commit that first put `needle` into `file` on `ref`'s history: sha, subject, PR number. */
export function introducedBy(root, ref, file, needle, prefix, { exact = false } = {}) {
  let log = '';
  // An id is matched as a whole id (`-G`, a regex over the diff's lines), so a commit that
  // added `.30` is never named as the one that introduced `.3` (review c4). Free text — the
  // fallback — keeps the substring pickaxe.
  const pick = exact ? ['-E', '-G', `${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^0-9A-Za-z_]|\\.($|[^0-9A-Za-z]))`] : ['-S', needle];
  try {
    log = git(root, ['log', ref, '--format=%H%x09%s', ...pick, '--', file]).trim();
  } catch {
    return null;
  }
  if (!log) return null;
  const last = log.split('\n').pop(); // newest first, so the last row is the oldest
  const [sha, ...rest] = last.split('\t');
  const subject = rest.join('\t');
  let pr = /\(#(\d+)\)\s*$/.exec(subject)?.[1] ?? null;
  let merge = null;
  try {
    // The earliest "Merge pull request #N" after the commit on the way to ref — the one that
    // brought it onto the base. Not --first-parent: the commit may sit on the branch side.
    // Not `-1`: with --reverse that would be the newest, not this. The merge that brought it
    // onto the base is the first one whose *first parent* does not already hold the commit —
    // a downmerge of main into the branch does (review c4). Its PR is read from
    // `Merge pull request #N …` or a squash-style `… (#N)`; any other subject names the
    // merge but no PR, rather than skipping on to an unrelated later one.
    const rows = git(root, ['log', ref, '--merges', '--ancestry-path', '--reverse', '--format=%H%x09%P%x09%s', `${sha}..${ref}`]).split('\n');
    for (const row of rows) {
      const [msha, parents = '', ...msub] = row.split('\t');
      if (!msha) continue;
      const first = parents.split(' ')[0];
      if (first && isAncestor(root, sha, first)) continue;
      const subj = msub.join('\t');
      const mpr = /^Merge pull request #(\d+)/.exec(subj)?.[1] ?? /\(#(\d+)\)\s*$/.exec(subj)?.[1];
      merge = msha.slice(0, 8);
      pr = pr ?? mpr ?? null;
      break;
    }
  } catch {
    /* no merge found — the commit may be on ref directly */
  }
  return { sha, short: sha.slice(0, 8), merge, subject, bead: mentionsIn(subject, prefix)[0] ?? null, pr: pr ? Number(pr) : null };
}

/** Pass/fail counts out of a suite's last summary line, when it prints one; exit is the verdict. */
export function parseCounts(output) {
  const m = [...String(output).matchAll(/(\d+)\s*\/\s*(\d+)\s+(?:checks\s+)?passed/g)].pop();
  if (m) return { passed: Number(m[1]), total: Number(m[2]) };
  const f = [...String(output).matchAll(/(\d+)\s*\/\s*(\d+)\s+failed/g)].pop();
  if (f) return { passed: Number(f[2]) - Number(f[1]), total: Number(f[2]) };
  return null;
}

/**
 * The environment a tagged suite runs under: the one scripts/test.mjs gives every suite it
 * runs, less `HELD_ENV` (this process holds no gate slot to pass down). `suiteEnv()` drops
 * the observing switches — inherited, they boot every daemon a suite starts read-only and
 * turned 67 suites red on 2026-11-05 (bc-uy247), which here would be a false FAILING.
 * `NO_LAUNCH` is layer 2 of the launch guard: a suite that starts a real daemon runs
 * `bin/router.js`, which the `argv[1]` layer cannot see, so without it that daemon may
 * open real session windows. `TMPDIR` is a fresh sandbox, so what a suite leaves behind is
 * removed with it rather than left in a `$TMPDIR` shared with every other session.
 */
export function suiteRunEnv(sandbox, env = process.env) {
  return { ...suiteEnv(env), [NO_LAUNCH]: '1', TMPDIR: sandbox };
}

/** Runs one test file in `dir`, under `suiteRunEnv` with a sandbox removed afterwards. */
function runFile(dir, file) {
  const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `beadcause-fixedby-${path.basename(file).replace(/\W+/g, '-')}-`));
  try {
    const r = spawnSync(process.execPath, [file], {
      cwd: dir,
      env: suiteRunEnv(sandbox),
      encoding: 'utf8',
      timeout: 10 * 60 * 1000,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024 * 1024,
    });
    const exit = r.status ?? (r.signal ? 128 : 1);
    return { exit, counts: parseCounts(`${r.stdout}\n${r.stderr}`) };
  } finally {
    try {
      fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* left for the stray sweep */
    }
  }
}

/**
 * `{ verdict, code, id, ref, files: [{ file, checks, run }] }`.
 * COVERED (0): every file quoting the id exits 0 at `ref`. FAILING (1): one does not.
 * UNCOVERED (3): no test at `ref` quotes the id; nothing is run and no worktree made.
 */
export function fixedBy(root, id, { ref = 'origin/main', run = runFile } = {}) {
  const prefix = prefixOf(id);
  const checks = taggedChecks(root, ref, id);
  if (!checks.length) return { verdict: 'UNCOVERED', code: EXIT_UNCOVERED, id, ref, files: [] };
  const byFile = new Map();
  for (const c of checks) {
    if (!byFile.has(c.file)) byFile.set(c.file, []);
    byFile.get(c.file).push(c);
  }
  const files = [...byFile].map(([file, cs]) => ({
    file,
    checks: cs.map((c) => ({
      ...c,
      // The id first: a check reworded later still came in under the commit that first
      // quoted the id in this file. The line's own text is the fallback.
      introduced: introducedBy(root, ref, file, id, prefix, { exact: true }) ?? introducedBy(root, ref, file, c.name, prefix),
    })),
    suite: isSuite(file),
    run: null,
  }));
  // Only quotes in suites count toward a verdict; quotes elsewhere are listed, not run.
  if (!files.some((f) => f.suite)) return { verdict: 'UNCOVERED', code: EXIT_UNCOVERED, id, ref, files };
  let wt = null;
  try {
    wt = makeRefWorktree(root, ref);
    const nm = path.join(root, 'node_modules');
    const link = path.join(wt.dir, 'node_modules');
    if (fs.existsSync(nm) && !fs.existsSync(link)) fs.symlinkSync(nm, link);
    for (const f of files) if (f.suite) f.run = run(wt.dir, f.file);
  } finally {
    if (wt) removeRefWorktree(root, wt.dir, wt.scratchRoot);
  }
  const failing = files.some((f) => f.suite && f.run.exit !== 0);
  return { verdict: failing ? 'FAILING' : 'COVERED', code: failing ? EXIT_FAILING : EXIT_COVERED, id, ref, files };
}

/** The printed report. */
export function render(r) {
  const out = [];
  for (const f of r.files) {
    for (const c of f.checks) {
      const i = c.introduced;
      const by = i ? `${i.short}${i.merge ? ` via ${i.merge}` : ''}${i.pr ? ` / #${i.pr}` : ''}${i.bead ? ` / ${i.bead}` : ''} — ${i.subject}` : 'introducing commit not found';
      out.push(`${f.file}:${c.line}  ${c.name}`, `    introduced by ${by}`);
    }
    if (!f.run) {
      out.push(`    ${f.file} is not a suite (scripts/test.mjs runs top-level test/*.mjs) — not run`);
      continue;
    }
    const n = f.run.counts ? `${f.run.counts.passed}/${f.run.counts.total} passed, ` : '';
    out.push(`    ${f.file} at ${r.ref}: ${n}exit ${f.run.exit}`);
  }
  const why = r.verdict === 'COVERED' ? 'every tagged check passes' : r.verdict === 'FAILING' ? 'a tagged check fails' : r.files.length ? 'no suite quotes the id' : 'no test quotes the id';
  out.push(`${r.verdict} — ${r.id} at ${r.ref}: ${why}`);
  return out.join('\n');
}
