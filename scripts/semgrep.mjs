#!/usr/bin/env node
/**
 * beadcause's own Semgrep rules, over beadcause's own code — `npm run semgrep` (bc-8d44l).
 *
 *   npm run semgrep
 *   node scripts/semgrep.mjs [--root DIR]
 *
 * Not the generic rule pack. The rules in `semgrep/` are about this codebase's own risky
 * shapes, each one checked against the real code before it was kept:
 *
 *   semgrep/shell.yml   a command line a shell will parse, with a value spliced in
 *                       unquoted — the house quoting is `shq`
 *   semgrep/html.yml    marked / mermaid output reaching innerHTML without DOMPurify
 *   semgrep/routes.yml  an `/api/` route tested above the token gate in lib/server.js's
 *                       handler, and a WebSocket upgrade with no token check before it
 *
 * It is test/grepargs.mjs's idea with a parser instead of a regex: Semgrep knows that a
 * template literal three lines up is what reaches `spawn('/bin/zsh', ['-lc', command])`.
 *
 * Two passes, and either failing fails the run:
 *
 *  1. **The fixtures.** `semgrep --test semgrep/` — every rule has a `semgrep/<name>.js`
 *     beside it whose `// ruleid:` lines must be reported and whose `// ok:` lines must
 *     not. A rule that stopped matching what it was written for fails here, rather than
 *     quietly passing the tree.
 *  2. **The tree.** lib/, scripts/, public/ (not public/vendor/) and every node script in
 *     bin/, extension or not. A finding passes only if `semgrep/allowlist.json` names it —
 *     rule, file and the reported line's text, with a reason. An allowlist entry that no
 *     longer matches anything fails too, so the list cannot outlive the code it excused.
 *
 * A scan that went wrong is a failure, never a pass: a rule Semgrep could not load, or a
 * rule that timed out on a file, means that file was not checked. A file Semgrep could
 * only partly parse is reported and not failed — that is the parser's limit, not a
 * finding, and failing on it would make the gate hostage to Semgrep's grammar.
 *
 * Semgrep is pinned at SEMGREP_VERSION; how a machine gets it is in docs/install.md
 * ("Semgrep"). `BEADCAUSE_SEMGREP` names another binary (test/semgrep.mjs uses a fake).
 * Exit 0 clean, 1 findings or a broken scan, 2 no Semgrep to run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The Semgrep these rules were written against. A different one still runs, with a warning. */
export const SEMGREP_VERSION = '1.189.0';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const rootAt = args.indexOf('--root');
const ROOT = rootAt >= 0 ? path.resolve(args[rootAt + 1]) : HERE;
const semgrep = process.env.BEADCAUSE_SEMGREP || 'semgrep';
const RULES = 'semgrep';
const ALLOWLIST = path.join(RULES, 'allowlist.json');
const INSTALL = `Install Semgrep ${SEMGREP_VERSION} — see "Semgrep" in docs/install.md (python3 -m pip install semgrep==${SEMGREP_VERSION}).`;

// No telemetry and no update check: this runs on every CI job and every local gate, and
// neither should phone anywhere.
const ENV = { ...process.env, SEMGREP_SEND_METRICS: 'off', SEMGREP_ENABLE_VERSION_CHECK: '0' };
const BASE = ['--metrics=off', '--disable-version-check'];

const run = (argv) => spawnSync(semgrep, argv, { cwd: ROOT, env: ENV, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const red = (s) => `\x1b[31m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;

const version = run(['--version']);
if (version.error || version.status !== 0) {
  console.error(`Semgrep is not runnable as "${semgrep}" (${version.error?.code || `exit ${version.status}`}). ${INSTALL}`);
  process.exit(2);
}
const have = String(version.stdout).trim();
if (have !== SEMGREP_VERSION) console.warn(`note: Semgrep ${have || '(unknown version)'} here; the rules are pinned to ${SEMGREP_VERSION}.`);

// ── 1. the fixtures ────────────────────────────────────────────────────────────────────
const tested = run([...BASE, '--test', RULES]);
if (tested.error || tested.status !== 0) {
  process.stdout.write(tested.stdout || '');
  process.stderr.write(tested.stderr || '');
  console.error(red(`✗ the rule fixtures in ${RULES}/ failed — a rule no longer reports what its fixture says it must.`));
  process.exit(1);
}
console.log(green(`✓ every rule in ${RULES}/ reports its ruleid: fixtures and none of its ok: ones`));

// ── 2. the tree ────────────────────────────────────────────────────────────────────────
/** bin/ is mostly extensionless node scripts, which Semgrep only reads when named. */
const nodeScripts = (dir) =>
  fs.existsSync(path.join(ROOT, dir))
    ? fs
        .readdirSync(path.join(ROOT, dir))
        .map((f) => path.join(dir, f))
        .filter((f) => {
          const full = path.join(ROOT, f);
          if (!fs.statSync(full).isFile()) return false;
          if (/\.(m?js|cjs)$/.test(f)) return true;
          const head = fs.readFileSync(full, 'utf8').slice(0, 64);
          return /^#!.*\bnode\b/.test(head);
        })
    : [];
const targets = [...['lib', 'scripts', 'public'].filter((d) => fs.existsSync(path.join(ROOT, d))), ...nodeScripts('bin')];

const scan = run([
  ...BASE,
  '--config', RULES,
  '--json',
  '--scan-unknown-extensions',
  // Generous: the taint rules on lib/advocate.js and lib/server.js (14k lines) take a few
  // seconds each, and the default 5s per rule per file timed out on a loaded machine.
  '--timeout', '120',
  '--exclude', 'public/vendor',
  ...targets,
]);
let report;
try {
  report = JSON.parse(scan.stdout);
} catch {
  process.stderr.write(scan.stderr || '');
  console.error(red(`✗ Semgrep's scan did not produce a report (${scan.error?.code || `exit ${scan.status}`}).`));
  process.exit(1);
}

const partial = [];
const broken = [];
for (const e of report.errors || []) {
  const type = Array.isArray(e.type) ? e.type[0] : e.type;
  if (/^(Syntax error|PartialParsing|Lexical error)$/.test(type)) partial.push(e.path);
  else broken.push(`${type}${e.path ? ` in ${e.path}` : ''}${e.rule_id ? ` (${e.rule_id.split('.').pop()})` : ''}: ${String(e.message || '').split('\n')[0].slice(0, 200)}`);
}

const allow = JSON.parse(fs.readFileSync(path.join(ROOT, ALLOWLIST), 'utf8'));
const lineOf = (() => {
  const cache = new Map();
  return (file, n) => {
    if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n'));
    return (cache.get(file)[n - 1] || '').trim();
  };
})();

const used = new Set();
const findings = [];
for (const r of report.results || []) {
  const rule = r.check_id.split('.').pop();
  const text = lineOf(r.path, r.start.line);
  const i = allow.findIndex((a) => a.rule === rule && a.file === r.path && a.line === text);
  if (i >= 0) used.add(i);
  else findings.push({ rule, file: r.path, line: r.start.line, text, message: r.extra?.message });
}
const stale = allow.filter((_, i) => !used.has(i));

const scanned = report.paths?.scanned?.length ?? 0;
console.log(`  ${scanned} files scanned, ${(report.results || []).length - findings.length} allowlisted finding(s) in ${ALLOWLIST}`);
if (partial.length) console.log(`  note: Semgrep could only partly parse ${partial.length} file(s): ${[...new Set(partial)].join(', ')}`);

let bad = false;
for (const b of broken) {
  bad = true;
  console.error(red(`✗ scan error — ${b}`));
}
for (const f of findings) {
  bad = true;
  console.error(red(`✗ ${f.file}:${f.line} ${f.rule}`));
  console.error(`    ${f.text}`);
  if (f.message) console.error(`    ${f.message}`);
}
for (const s of stale) {
  bad = true;
  console.error(red(`✗ ${ALLOWLIST} excuses ${s.rule} at ${s.file} "${s.line}", which no longer fires — remove the entry`));
}
if (bad) process.exit(1);
console.log(green('✓ no finding outside the allowlist, and no allowlist entry outliving its finding'));
