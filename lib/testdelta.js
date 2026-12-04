/**
 * `lib/testdelta.js` — which vitest failures are the change's own, which were already
 * red at the base, and which are the environment (bc-dgx7.213).
 *
 * Seven worker sessions in another workspace ran vitest in a worktree with borrowed or symlinked
 * node_modules, got a red exit and classified the red by hand — four different ways.
 * This is the classification: pure functions over vitest's `--reporter=json` document,
 * so test/testdelta.mjs can feed them fixtures without a vitest installed. The process
 * running (vitest here, vitest at a detached base worktree) is bin/b7e-testdelta.
 *
 * Labels, per failing test:
 *   LOAD-ERROR   the file could not be imported (a missing package, named) — the borrowed
 *                node_modules case. Environmental whatever the base says.
 *   NEW          passes at the base (or does not exist there), fails here.
 *   ALREADY-RED  fails at the base too.
 */

const MISSING_PATTERNS = [
  /Failed to (?:load|resolve) (?:url|import) ['"]?([^\s'"(]+)['"]?/i,
  /Cannot find (?:module|package) ['"]([^'"]+)['"]/i,
  /Error: Failed to resolve entry for package ['"]([^'"]+)['"]/i,
];

/** The bare package name from an import specifier ('@a/b/c' -> '@a/b', 'x/y' -> 'x'). */
export function packageOf(spec) {
  if (spec.startsWith('.') || spec.startsWith('/')) return spec;
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** The missing module a load failure names, or null if the message is not one. */
export function missingModule(message) {
  if (!message) return null;
  for (const re of MISSING_PATTERNS) {
    const m = re.exec(message);
    if (m) return packageOf(m[1]);
  }
  return null;
}

/** Why vitest's own exit code is not about tests: a recognised environmental cause, or null. */
export function environmentCause(output) {
  const text = output || '';
  const m = /(ENOTDIR|ENOENT|EACCES|EROFS)[^\n]*(?:mkdir|open|scandir|stat)[^\n]*/i.exec(text)
    || /(?:mkdir|open|scandir|stat)[^\n]*(ENOTDIR|ENOENT|EACCES|EROFS)[^\n]*/i.exec(text);
  if (!m) return null;
  const line = m[0].trim().slice(0, 240);
  const cache = /\.vite|vitest|node_modules/.test(line);
  return { code: m[1] || m[2], line, cache };
}

/** Normalises a vitest JSON report into { files, tests, failed:[...] }. */
export function summarise(report, root = '') {
  const rel = (f) => (root && f.startsWith(root) ? f.slice(root.length).replace(/^\/+/, '') : f);
  const files = report?.testResults || [];
  const failed = [];
  let passedTests = 0;
  let failedTests = 0;
  let passedFiles = 0;
  let failedFiles = 0;
  for (const f of files) {
    const file = rel(f.name);
    const asserts = f.assertionResults || [];
    const bad = asserts.filter((a) => a.status === 'failed');
    passedTests += asserts.filter((a) => a.status === 'passed').length;
    failedTests += bad.length;
    if (f.status === 'failed') {
      failedFiles += 1;
      if (!bad.length) {
        // no test ran: the file itself failed to load / collect
        failed.push({ file, test: null, message: String(f.message || '').split('\n').slice(0, 3).join(' ').trim() });
      }
      for (const a of bad) {
        failed.push({
          file,
          test: a.fullName || [...(a.ancestorTitles || []), a.title].join(' '),
          message: String((a.failureMessages || [])[0] || '').split('\n')[0],
        });
      }
    } else passedFiles += 1;
  }
  return { files: files.length, passedFiles, failedFiles, passedTests, failedTests, failed };
}

const keyOf = (f) => `${f.file}\u0000${f.test ?? ''}`;

/**
 * Labels the failures of `here` against `base` (a summarise() of the base run restricted
 * to the failing files, or null when no base could be run).
 */
export function classify(here, base) {
  const baseFailed = new Set((base?.failed || []).map(keyOf));
  const baseFailedFiles = new Set((base?.failed || []).filter((f) => f.test === null).map((f) => f.file));
  return here.failed.map((f) => {
    const missing = f.test === null ? missingModule(f.message) : null;
    if (missing) return { ...f, label: 'LOAD-ERROR', missing };
    let label;
    if (!base) label = 'NEW';
    else if (baseFailed.has(keyOf(f)) || (f.test === null && baseFailedFiles.has(f.file))) label = 'ALREADY-RED';
    else label = 'NEW';
    return { ...f, label, ...(base ? {} : { note: 'base could not be run; treated as new' }) };
  });
}

/** Counts per label. */
export function tally(labelled) {
  const t = { NEW: 0, 'ALREADY-RED': 0, 'LOAD-ERROR': 0 };
  for (const f of labelled) t[f.label] += 1;
  return t;
}

/**
 * The verdict: what the exit code is about.
 *   exit 0  no NEW failures (load errors / already-red are reported, not blocking)
 *   exit 1  at least one NEW failure
 *   exit 3  vitest produced no report, or exited non-zero for a reason that is neither a
 *           failing test nor a recognised environmental cause
 */
export function verdict({ vitestExit, summary, labelled, env }) {
  const t = tally(labelled);
  const exitFromTests = summary && summary.failedTests + summary.failedFiles > 0;
  let cause = 'clean';
  if (!summary) cause = 'no-report';
  else if (vitestExit !== 0 && !exitFromTests) cause = env ? 'environment' : 'unexplained';
  else if (vitestExit !== 0) cause = 'tests';
  let code = 0;
  if (cause === 'no-report' || cause === 'unexplained') code = 3;
  else if (t.NEW > 0) code = 1;
  return { code, cause, tally: t };
}

/** The printed report. */
export function render({ dir, base, summary, labelled, v, env, vitestExit, baseNote }) {
  const out = [];
  if (summary) {
    out.push(`${summary.passedTests + summary.failedTests} tests, ${summary.passedTests} passed, ${summary.failedTests} failed; ` +
      `${summary.files} files, ${summary.failedFiles} failed  (${dir}, base ${base})`);
  } else out.push(`no vitest report was produced (${dir})`);
  const t = v.tally;
  out.push(`${t.NEW} NEW, ${t['ALREADY-RED']} ALREADY-RED, ${t['LOAD-ERROR']} LOAD-ERROR`);
  for (const f of labelled) {
    const what = f.test === null ? f.file : `${f.file} > ${f.test}`;
    const extra = f.label === 'LOAD-ERROR' ? ` — cannot import ${f.missing}` : f.note ? ` — ${f.note}` : '';
    out.push(`  ${f.label.padEnd(11)} ${what}${extra}`);
  }
  if (baseNote) out.push(baseNote);
  if (v.cause === 'environment') {
    out.push(`vitest exited ${vitestExit} with no failing test: the cause is the environment — ${env.line}`);
    if (env.cache) out.push('  (vitest could not create its cache, usually a dangling node_modules symlink; the tests themselves are green)');
  } else if (v.cause === 'unexplained') {
    out.push(`vitest exited ${vitestExit} with no failing test and no recognised environmental cause — look at its output`);
  } else if (v.cause === 'no-report') {
    out.push(`vitest exited ${vitestExit} without a report${env ? ` — ${env.line}` : ''}`);
  }
  return out.join('\n');
}
