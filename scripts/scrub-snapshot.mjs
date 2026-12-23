#!/usr/bin/env node
/**
 * Make a publishable snapshot of this repo — `npm run scrub`.
 *
 *   npm run scrub -- --out ~/snapshots/bdcz                        # HEAD, scrubbed, gated
 *   npm run scrub -- --out <dir> --ref main --commit               # ...and one commit in it
 *   npm run scrub -- --check <dir>                                 # gate a tree as it is
 *   npm run scrub -- --out <dir> --rules <file>                    # other rules
 *
 * `git archive <ref>` into a fresh directory — tracked files only, so nothing ignored,
 * nothing untracked and no history comes along — then the rules in `scrub.json` are applied
 * (see lib/scrub.js for their shape) and the gate runs. Exit 0 means the gate found nothing;
 * exit 1 prints every file and line it did find. `--check` runs only the gate, which is how
 * to ask the question of a snapshot that has already been published.
 *
 * `--commit` makes a new repository in `--out` with a single commit, authored as the
 * rules' `author` — never as whoever is configured in git here, which is the one identity
 * a scrub is most likely to exist to keep out. The gate reads that commit's author too.
 *
 * It never pushes. Putting a snapshot on the internet stays a step a person takes:
 *
 *   git -C <out> remote add origin <url> && git -C <out> push --force origin main
 *
 * The published snapshot is github.com/NeanderthalMan/bdcz (public since 2026-10-16; it
 * was named beadcause-public until 2026-10-15).
 *
 * **The gate is two scans, and both must pass.** The first is ours: the rules' deny list,
 * which knows the names that must not leave. The second is TruffleHog, which knows what a
 * credential looks like — an API key, a token, a private key — whatever name it hides
 * under (bc-3q2rp). It reads the tree and, when there is one, the repository's whole
 * history — the history alone when the tree is exactly its last commit, so nothing is
 * scanned (and verified against a live service) twice, and the tree alone when there is
 * no commit yet. It keeps what it verified live or could not check
 * (`--results=verified,unknown`), and any such result fails the gate. Findings are printed as file, line and detector,
 * never the secret itself, because this output gets pasted into places. A TruffleHog that
 * is missing is exit 2 before anything is built, and one that crashes fails the gate: a
 * scan that did not finish is not a clean scan. With `--commit`, the gate before the commit
 * is the deny list alone and TruffleHog runs once, on what was committed.
 *
 * TruffleHog is pinned at TRUFFLEHOG_VERSION below; how a fresh machine gets it is in
 * docs/install.md. `BEADCAUSE_TRUFFLEHOG` names another binary (the test uses a fake).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONFIG_DIR } from '../lib/config.js';
import { collisions, gateTree, loadRules, residue, scrubTree } from '../lib/scrub.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const flag = (name) => args.includes(name);

const rulesFile = opt('--rules') || path.join(CONFIG_DIR, 'scrub.json');
if (!fs.existsSync(rulesFile)) {
  console.error(`No rules at ${rulesFile}. Write one (the shape is at the top of lib/scrub.js), or pass --rules.`);
  process.exit(2);
}
const rules = loadRules(rulesFile);

/** The TruffleHog this gate was written against. A different one still runs, with a warning. */
const TRUFFLEHOG_VERSION = '3.100.1';
const trufflehog = process.env.BEADCAUSE_TRUFFLEHOG || 'trufflehog';
const INSTALL = `Install TruffleHog ${TRUFFLEHOG_VERSION} — see "TruffleHog" in docs/install.md (macOS: brew install trufflehog).`;

/** Is the scanner here at all? Exit 2 now, before a snapshot is built that could never pass. */
function requireTrufflehog() {
  const r = spawnSync(trufflehog, ['--version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    console.error(`TruffleHog is not runnable as "${trufflehog}" (${r.error?.code || `exit ${r.status}`}), so the secret scan cannot run. ${INSTALL}`);
    process.exit(2);
  }
  const version = `${r.stdout}${r.stderr}`.match(/\d+\.\d+\.\d+/)?.[0];
  if (version !== TRUFFLEHOG_VERSION) console.warn(`note: TruffleHog ${version || '(unknown version)'} here; the gate is pinned to ${TRUFFLEHOG_VERSION}.`);
}

/** Is `dir` a repository with at least one commit? One with none has no history to read. */
function hasCommits(dir) {
  if (!fs.existsSync(path.join(dir, '.git'))) return false;
  return spawnSync('git', ['-C', dir, 'rev-parse', '--verify', '-q', 'HEAD'], { stdio: 'ignore' }).status === 0;
}

/** Is everything in the working tree — untracked and ignored files included — already in HEAD? */
function treeIsHead(dir) {
  const r = spawnSync('git', ['-C', dir, 'status', '--porcelain', '--ignored', '--untracked-files=all'], { encoding: 'utf8' });
  return r.status === 0 && !r.stdout.trim();
}

/**
 * TruffleHog over the tree and, if it is a repository with commits, its history. When the
 * tree is exactly HEAD the history scan already reads it, so the tree scan is skipped; a
 * repository with no commit is not history-scanned, since TruffleHog fails on one ("failed
 * to read index file"). Returns findings in the gate's shape, with one finding for each scan
 * that itself failed.
 */
function secretScan(dir) {
  const common = ['--results=verified,unknown', '--json', '--no-update', '--fail'];
  const scans = [];
  const exclude = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-th-')), 'exclude');
  fs.writeFileSync(exclude, '(^|/)\\.git(/|$)\n');
  const history = hasCommits(dir);
  if (!history || !treeIsHead(dir)) scans.push(['filesystem', dir, `--exclude-paths=${exclude}`, ...common]);
  if (history) scans.push(['git', pathToFileURL(dir).href, ...common]);
  const findings = [];
  try {
    for (const argv of scans) {
      const before = findings.length;
      const r = spawnSync(trufflehog, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      // --fail: 183 means results were found; anything else non-zero is a scan that broke.
      if (r.error || (r.status !== 0 && r.status !== 183)) {
        const why = r.error?.message || (r.stderr || '').trim().split('\n').pop() || `exit ${r.status}`;
        findings.push({ file: `(trufflehog ${argv[0]})`, match: 'scan failed', why: why.slice(0, 300) });
        continue;
      }
      for (const line of r.stdout.split('\n')) {
        let hit;
        try {
          hit = JSON.parse(line);
        } catch {
          continue;
        }
        if (!hit?.DetectorName) continue;
        const meta = hit.SourceMetadata?.Data || {};
        const where = meta.Filesystem || meta.Git || {};
        let file = where.file || '(unknown file)';
        if (path.isAbsolute(file)) file = path.relative(dir, file);
        if (meta.Git) file = `${file} @ ${String(where.commit || '').slice(0, 8)}`;
        findings.push({
          file,
          line: where.line,
          match: hit.DetectorName,
          why: hit.Verified ? 'trufflehog: verified live — rotate it' : 'trufflehog: could not be verified',
        });
      }
      if (r.status === 183 && findings.length === before) findings.push({ file: `(trufflehog ${argv[0]})`, match: 'results', why: 'trufflehog reported results it did not print' });
    }
  } finally {
    fs.rmSync(path.dirname(exclude), { recursive: true, force: true });
  }
  return findings;
}

const red = (s) => `\x1b[31m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;

/** The deny list over the tree and commit authors, then (unless `secrets` is false) TruffleHog. */
function gate(dir, { secrets = true } = {}) {
  const findings = gateTree(dir, rules);
  if (fs.existsSync(path.join(dir, '.git'))) {
    let author = '';
    try {
      author = execFileSync('git', ['-C', dir, 'log', '--format=%an <%ae>%n%cn <%ce>%n%B'], { encoding: 'utf8' });
    } catch {
      // a repository with no commit yet has no history to leak
    }
    for (const h of residue(author, rules)) findings.push({ file: '(git history)', ...h });
  }
  if (secrets) findings.push(...secretScan(dir));
  if (!findings.length) {
    console.log(`${green('✓')} gate: nothing denied in ${dir}${secrets ? '' : ' (the secret scan runs on the commit)'}`);
    return true;
  }
  const shown = findings.slice(0, 200);
  for (const f of shown) console.log(`  ${red('✗')} ${f.file}${f.line ? `:${f.line}` : ''}  ${f.match}  (${f.why})`);
  if (findings.length > shown.length) console.log(`  … and ${findings.length - shown.length} more`);
  const files = new Set(findings.map((f) => f.file)).size;
  console.log(`\n${red('✗')} gate: ${findings.length} finding${findings.length === 1 ? '' : 's'} in ${files} file${files === 1 ? '' : 's'}`);
  return false;
}

const check = opt('--check');
requireTrufflehog();
if (check) process.exit(gate(path.resolve(check)) ? 0 : 1);

const out = opt('--out');
if (!out) {
  console.error('Pass --out <dir> (a new or empty directory), or --check <dir>.');
  process.exit(2);
}
const dir = path.resolve(out);
if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
  console.error(`${dir} is not empty. The snapshot is always built from nothing — pick a new directory.`);
  process.exit(2);
}
if (flag('--commit') && !rules.author) {
  console.error(`--commit needs "author" in ${rulesFile} — the snapshot is never committed as the git identity here.`);
  process.exit(2);
}

const ref = opt('--ref') || 'HEAD';
const sha = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', ref], { encoding: 'utf8' }).trim();
fs.mkdirSync(dir, { recursive: true });
const tar = path.join(dir, '.snapshot.tar');
execFileSync('git', ['-C', ROOT, 'archive', '-o', tar, ref]);
execFileSync('tar', ['-xf', tar, '-C', dir]);
fs.rmSync(tar);

const before = collisions(dir, rules);
const report = scrubTree(dir, rules);

console.log(`\n${ref} (${sha}) → ${dir}\n`);
console.log(`  ${report.rewritten.length} files rewritten, ${report.renamed.length} renamed, ${report.dropped.length} dropped, ${report.added.length} added`);
const byRule = [...report.counts].sort((a, b) => b[1] - a[1]);
for (const [from, n] of byRule) console.log(`    ${String(n).padStart(5)}  ${from}`);
for (const c of before) console.log(`  note: "${c.to}" was already in the source (${c.file}) — the rule merges into it`);
console.log('');

// With --commit, TruffleHog waits for the commit: scanning the tree now and its one-commit
// history after would verify every candidate twice and report it twice (bc-xl7n.373.5).
let ok = gate(dir, { secrets: !flag('--commit') });

if (ok && flag('--commit')) {
  const [, name, email] = rules.author.match(/^(.*?)\s*<(.*)>$/) || [];
  const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', `beadcause: scrubbed snapshot of ${sha}`);
  ok = gate(dir);
  if (ok) console.log(`\nCommitted. Publishing is yours to do:\n  git -C ${dir} remote add origin <url> && git -C ${dir} push --force origin main\n`);
}
process.exit(ok ? 0 : 1);
