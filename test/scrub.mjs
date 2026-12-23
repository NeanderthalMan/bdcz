#!/usr/bin/env node
//
// Scrubbing a tree for publication — `lib/scrub.js` and `scripts/scrub-snapshot.mjs`.
//
//   node test/scrub.mjs
//
// bc-n2n0t. The claims, each of which a hand-made snapshot got wrong once:
//
//  1. **A literal follows the case of what it replaces**, so `ACME_DIR`, `Acme` and
//     `acme` stay in step with each other and a suite comparing them still passes.
//  2. **The longest literal wins**, so an address rule is not pre-empted by the rule for
//     its domain.
//  3. **`keep` protects a string from the rules and from the gate** — a timezone that
//     happens to contain a denied city.
//  4. **The gate reads paths, lines, binary bytes and the commit's author**, and a name
//     taken from a directory fails it even though no rule was ever written for it.
//  5. **The script never commits as the git identity here**, and refuses to build into a
//     directory that already has something in it.
//  6. **TruffleHog is part of the gate** (bc-3q2rp): a secret it reports fails the gate
//     without the secret being printed, a scan that breaks fails it too, and with no
//     TruffleHog at all the script stops at exit 2 before building anything. A fake
//     binary stands in for it here, so this suite needs no network and no install.
//  7. **A repository is scanned through its history** (bc-xl7n.373): a secret in a commit is
//     reported as `file @ commit`, a repository with no commit is not history-scanned
//     (the real TruffleHog fails on one), a tree that is exactly HEAD is scanned once, and
//     `--commit` runs TruffleHog once, on what it committed.
//  8. **Claude Code's memories never reach a snapshot**: `.gitattributes` keeps
//     `.claude/memories` out of the `git archive` every snapshot starts from.
//
// Every name below is invented. The real rules live outside this repo on purpose.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';
import { collisions, compile, gateTree, isBinary, residue, scrubText, scrubTree } from '../lib/scrub.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-scrub-'));

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
};

const workDir = path.join(tmp, 'work');
fs.mkdirSync(path.join(workDir, 'zephyr-service'), { recursive: true });
fs.mkdirSync(path.join(workDir, 'tools'), { recursive: true });
fs.writeFileSync(path.join(workDir, 'loose-file.json'), '{}');

const rules = compile({
  replace: [
    { from: 'acme', to: 'northwind' },
    { from: 'jo@acme.com', to: 'dev@northwind.example' },
    { from: 'OPS-(\\d+)', to: 'JIRA-$1', regex: true },
    { from: 'Gotham', to: 'Metro' },
  ],
  keep: ['America/Gotham'],
  deny: ['/srv/(?!you\\b)[a-z]+'],
  denyNamesFrom: [{ dir: workDir, match: '-' }],
  exclude: ['SECRET.md', 'private/**'],
});

test('a literal follows the case of what it matched', () => {
  assert.equal(scrubText('acme Acme ACME ACME_DIR', rules), 'northwind Northwind NORTHWIND NORTHWIND_DIR');
});

test('the longest literal runs first, so an address is not split by its domain', () => {
  assert.equal(scrubText('mail jo@acme.com', rules), 'mail dev@northwind.example');
});

test('a dotted literal is also rewritten where it appears regex-escaped', () => {
  assert.equal(scrubText('/jo@acme\\.com/.test(body)', rules), '/dev@northwind\\.example/.test(body)');
});

test('a regex rule rewrites with its captures', () => {
  assert.equal(scrubText('see OPS-12 and OPS-7', rules), 'see JIRA-12 and JIRA-7');
});

test('a kept string survives both the rules and the gate', () => {
  const out = scrubText('tz America/Gotham, city Gotham', rules);
  assert.equal(out, 'tz America/Gotham, city Metro');
  assert.deepEqual(residue(out, rules), []);
  assert.equal(residue('city Gotham', rules).length, 1, 'outside the kept string it is still denied');
});

test('counts are tallied per rule', () => {
  const counts = new Map();
  scrubText('acme acme OPS-1', rules, counts);
  assert.equal(counts.get('acme'), 2);
  assert.equal(counts.get('OPS-(\\d+)'), 1);
});

test('a name from a directory is denied without a rule, and files there are not names', () => {
  assert.equal(residue('calls zephyr-service', rules)[0]?.match, 'zephyr-service');
  assert.deepEqual(residue('the tools dir', rules), [], 'no "-" in it, so the match filter leaves it out');
  assert.deepEqual(residue('reads loose-file.json', rules), [], 'a file is not a checkout');
  assert.deepEqual(residue('xzephyr-services', rules), [], 'a name only counts on a boundary');
});

test('a deny pattern catches what no rule rewrites', () => {
  assert.equal(residue('at /srv/jo/x', rules).length, 1);
  assert.deepEqual(residue('at /srv/you/x', rules), []);
});

test('a string deny entry is case-insensitive; an object entry takes its flags as given', () => {
  const pat = 'ZZ\\.[A-Z][A-Za-z]+\\.[A-Z]';
  const loose = compile({ deny: [pat] });
  assert.equal(residue('buzz.chips.map(x)', loose).length, 1, 'a string entry still ignores case');
  const strict = compile({ deny: [{ from: pat, flags: '' }] });
  assert.deepEqual(residue('buzz.chips.map(x)', strict), [], 'with no i flag, ordinary code is not a finding');
  assert.equal(residue('see ZZ.Widget.X', strict)[0]?.match, 'ZZ.Widget.X');
  assert.equal(compile({ deny: [{ from: pat, flags: 'gm' }] }).denied[0].re.flags, 'm', 'a g flag is dropped');
  assert.match(strict.denied[0].why, /ZZ/, 'the why still names the pattern');
});

test('scrubTree drops, renames, rewrites and leaves binaries alone', () => {
  const tree = path.join(tmp, 'tree');
  fs.mkdirSync(path.join(tree, 'private'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'SECRET.md'), 'x');
  fs.writeFileSync(path.join(tree, 'private', 'a.txt'), 'x');
  fs.writeFileSync(path.join(tree, 'docs', 'acme-notes.md'), 'Acme ships OPS-3\n');
  fs.writeFileSync(path.join(tree, 'logo.png'), Buffer.from([0x89, 0x50, 0, 0, 0x61, 0x63, 0x6d, 0x65]));
  const report = scrubTree(tree, rules);
  assert.deepEqual(report.dropped.sort(), ['SECRET.md', 'private/a.txt']);
  assert.ok(!fs.existsSync(path.join(tree, 'private')), 'an emptied directory goes too');
  assert.deepEqual(report.renamed, [['docs/acme-notes.md', 'docs/northwind-notes.md']]);
  assert.equal(fs.readFileSync(path.join(tree, 'docs', 'northwind-notes.md'), 'utf8'), 'Northwind ships JIRA-3\n');
  assert.deepEqual(report.binary, ['logo.png']);
  assert.ok(isBinary(fs.readFileSync(path.join(tree, 'logo.png'))));
  const findings = gateTree(tree, rules);
  assert.deepEqual(
    findings.map((f) => [f.file, f.match]),
    [['logo.png', 'acme']],
    'a binary cannot be rewritten, so the gate reads its bytes'
  );
});

test('a replacement that already exists in the source is reported', () => {
  const tree = path.join(tmp, 'collide');
  fs.mkdirSync(tree);
  fs.writeFileSync(path.join(tree, 'a.md'), 'Northwind was here first\n');
  assert.deepEqual(collisions(tree, rules), [{ to: 'northwind', file: 'a.md' }]);
});

// --- the script, end to end, against this repo's HEAD --------------------------------

// The fake TruffleHog: reports every line holding FAKE-SECRET-<n> as the real one's --json
// lines do (a secret ending in 1 as verified), exits 183 — its --fail code — when it
// reported any, and appends its argv to a log. A `git` scan reads every commit, oldest
// first, and reports each secret once, at the commit that brought it in, in the real one's
// SourceMetadata.Data.Git shape; on a repository with no commit it fails as the real one
// does. FAKE_TH_CRASH=1 breaks every scan, FAKE_TH_CRASH=git only the history one, and
// FAKE_TH_SILENT=1 exits 183 without printing what it found.
const fakeTh = path.join(tmp, 'fake-trufflehog');
const thLog = path.join(tmp, 'fake-trufflehog.log');
const fakeSource = () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const { fileURLToPath } = require('node:url');
  const argv = process.argv.slice(2);
  fs.appendFileSync(process.env.FAKE_TH_LOG, JSON.stringify(argv) + '\n');
  if (argv[0] === '--version') {
    console.log('trufflehog 3.100.1');
    process.exit(0);
  }
  if (process.env.FAKE_TH_CRASH === '1' || process.env.FAKE_TH_CRASH === argv[0]) {
    console.error('fatal: it broke');
    process.exit(3);
  }
  let found = 0;
  const report = (hit) => {
    found++;
    if (!process.env.FAKE_TH_SILENT) console.log(JSON.stringify(hit));
  };
  if (argv[0] === 'git') {
    const repo = fileURLToPath(argv[1]);
    const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    let commits;
    try {
      commits = git('rev-list', '--reverse', 'HEAD').trim().split('\n');
    } catch {
      console.error('error: failed to read index file');
      process.exit(1);
    }
    const seen = new Set();
    for (const commit of commits)
      for (const file of git('ls-tree', '-r', '--name-only', commit).trim().split('\n').filter(Boolean))
        git('show', `${commit}:${file}`).split('\n').forEach((text, i) => {
          const m = text.match(/FAKE-SECRET-\d+/);
          if (!m || seen.has(`${file}|${m[0]}`)) return;
          seen.add(`${file}|${m[0]}`);
          report({ DetectorName: 'AWS', Verified: m[0].endsWith('1'), Raw: m[0], SourceMetadata: { Data: { Git: { commit, file, line: i + 1 } } } });
        });
    process.exit(found ? 183 : 0);
  }
  if (argv[0] !== 'filesystem') process.exit(0);
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.name === '.git') continue;
      if (e.isDirectory()) walk(p);
      else
        fs.readFileSync(p, 'utf8').split('\n').forEach((text, i) => {
          const m = text.match(/FAKE-SECRET-\d+/);
          if (!m) return;
          report({ DetectorName: 'AWS', Verified: m[0].endsWith('1'), Raw: m[0], SourceMetadata: { Data: { Filesystem: { file: p, line: i + 1 } } } });
        });
    }
  };
  walk(argv[1]);
  process.exit(found ? 183 : 0);
};
fs.writeFileSync(fakeTh, `#!${process.execPath}\n(${fakeSource})();\n`, { mode: 0o755 });

const config = path.join(tmp, 'config');
fs.mkdirSync(config);
const env = { ...process.env, BEADCAUSE_CONFIG_DIR: config, BEADCAUSE_TRUFFLEHOG: fakeTh, FAKE_TH_LOG: thLog };
const thCalls = () => fs.readFileSync(thLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'scrub-snapshot.mjs'), ...args], { env, encoding: 'utf8' });

test('with no rules file it stops and says where it looked', () => {
  const r = run('--out', path.join(tmp, 'none'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /scrub\.json/);
});

const rulesFile = path.join(config, 'scrub.json');
fs.writeFileSync(rulesFile, JSON.stringify({ replace: [], deny: ['secret-scan\\.mjs'] }));

test('a denied string left in the snapshot fails the gate with its file and line', () => {
  const r = run('--out', path.join(tmp, 'snap-deny'));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /package\.json:\d+ {2}secret-scan\.mjs/);
});

test('--commit without an author refuses before building anything', () => {
  const r = run('--out', path.join(tmp, 'snap-noauthor'), '--commit');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /author/);
  assert.ok(!fs.existsSync(path.join(tmp, 'snap-noauthor')));
});

test('a non-empty --out is refused', () => {
  const r = run('--out', path.join(tmp, 'snap-deny'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not empty/);
});

fs.writeFileSync(rulesFile, JSON.stringify({ replace: [], author: 'Snap Shot <snap@example.com>', deny: ['someone@private\\.example'] }));

test('--commit makes one commit as the rules author, and --check reads that author', () => {
  const out = path.join(tmp, 'snap-ok');
  fs.rmSync(thLog, { force: true });
  const r = run('--out', out, '--commit');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(thCalls().map((a) => a[0]), ['--version', 'git'], 'TruffleHog runs once, on the commit — not on the tree and again on its history');
  const log = spawnSync('git', ['-C', out, 'log', '--format=%an <%ae>|%cn <%ce>'], { encoding: 'utf8' }).stdout.trim();
  assert.equal(log, 'Snap Shot <snap@example.com>|Snap Shot <snap@example.com>');
  assert.equal(run('--check', out).status, 0);
  fs.writeFileSync(rulesFile, JSON.stringify({ replace: [], deny: ['snap@example\\.com'] }));
  const again = run('--check', out);
  assert.equal(again.status, 1);
  assert.match(again.stdout, /\(git history\)/);
});

// --- the TruffleHog half of the gate ---------------------------------------------------

fs.writeFileSync(rulesFile, JSON.stringify({ replace: [] }));
const leaky = path.join(tmp, 'leaky');
fs.mkdirSync(path.join(leaky, 'lib'), { recursive: true });
// Joined at run time: a literal here would be in HEAD, and the --commit test above
// snapshots HEAD through the same fake.
const fakeSecret = (n) => ['FAKE', 'SECRET', n].join('-');
fs.writeFileSync(path.join(leaky, 'lib', 'keys.js'), `ok\nconst k = "${fakeSecret(1)}";\nconst j = "${fakeSecret(2)}";\n`);

test('a secret TruffleHog reports fails --check with file, line and detector, never the secret', () => {
  fs.rmSync(thLog, { force: true });
  const r = run('--check', leaky);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /lib\/keys\.js:2 {2}AWS {2}\(trufflehog: verified live — rotate it\)/);
  assert.match(r.stdout, /lib\/keys\.js:3 {2}AWS {2}\(trufflehog: could not be verified\)/);
  assert.doesNotMatch(r.stdout + r.stderr, /FAKE-SECRET/, 'the secret itself is never printed');
  const scan = thCalls().find((a) => a[0] === 'filesystem');
  assert.ok(scan.includes('--results=verified,unknown'), `asks for verified and unknown results: ${scan}`);
  assert.ok(scan.includes('--fail'), 'and for its --fail exit status');
});

const gitIn = (repo, ...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
const scansOf = () => thCalls().map((a) => a[0]).filter((a) => a !== '--version');

test('a repository with no commit is not history-scanned — the real TruffleHog fails on one', () => {
  const repo = path.join(tmp, 'repo-empty');
  fs.mkdirSync(repo);
  gitIn(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, 'a.md'), 'nothing here\n');
  fs.rmSync(thLog, { force: true });
  const r = run('--check', repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(scansOf(), ['filesystem']);
});

const history = path.join(tmp, 'repo-history');
fs.mkdirSync(history);
gitIn(history, 'init', '-q');
fs.writeFileSync(path.join(history, 'keys.js'), `const k = "${fakeSecret(1)}";\n`);
gitIn(history, 'add', '-A');
gitIn(history, 'commit', '-q', '-m', 'add a key');
const leakCommit = gitIn(history, 'rev-parse', 'HEAD').stdout.trim();
fs.writeFileSync(path.join(history, 'keys.js'), 'const k = process.env.K;\n');
gitIn(history, 'commit', '-q', '-am', 'take it out again');

test('a secret removed from the tree is still found in history, as file @ commit', () => {
  fs.rmSync(thLog, { force: true });
  const r = run('--check', history);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`keys.js @ ${leakCommit.slice(0, 8)}:1  AWS  (trufflehog: verified live — rotate it)`), r.stdout);
  assert.doesNotMatch(r.stdout + r.stderr, /FAKE-SECRET/, 'the secret itself is never printed');
  assert.deepEqual(scansOf(), ['git'], 'a tree that is exactly HEAD is read once, through history');
  const scan = thCalls().find((a) => a[0] === 'git');
  assert.equal(scan[1], `file://${history}`, 'the source is a file: URL');
});

test('a tree with changes not in HEAD is scanned as well as the history', () => {
  fs.writeFileSync(path.join(history, 'new.md'), 'untracked\n');
  fs.rmSync(thLog, { force: true });
  run('--check', history);
  fs.rmSync(path.join(history, 'new.md'));
  assert.deepEqual(scansOf(), ['filesystem', 'git']);
});

test('exit 183 with nothing printed is a finding of its own scan, even after another scan found some', () => {
  const both = path.join(tmp, 'repo-both');
  fs.mkdirSync(both);
  gitIn(both, 'init', '-q');
  fs.writeFileSync(path.join(both, 'keys.js'), `const k = "${fakeSecret(2)}";\n`);
  gitIn(both, 'add', '-A');
  gitIn(both, 'commit', '-q', '-m', 'a key');
  fs.writeFileSync(path.join(both, 'more.js'), `const j = "${fakeSecret(3)}";\n`);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'scrub-snapshot.mjs'), '--check', both], {
    env: { ...env, FAKE_TH_SILENT: '1' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /\(trufflehog filesystem\) {2}results {2}\(trufflehog reported results it did not print\)/);
  assert.match(r.stdout, /\(trufflehog git\) {2}results {2}\(trufflehog reported results it did not print\)/);
});

test('a history scan that breaks fails the gate even when the tree scan was clean', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'scrub-snapshot.mjs'), '--check', history], {
    env: { ...env, FAKE_TH_CRASH: 'git' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /\(trufflehog git\) {2}scan failed {2}\(fatal: it broke\)/);
});

test('a TruffleHog scan that breaks fails the gate — an unfinished scan is not a clean one', () => {
  const clean = path.join(tmp, 'clean');
  fs.mkdirSync(clean);
  fs.writeFileSync(path.join(clean, 'a.md'), 'nothing here\n');
  assert.equal(run('--check', clean).status, 0);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'scrub-snapshot.mjs'), '--check', clean], {
    env: { ...env, FAKE_TH_CRASH: '1' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /\(trufflehog filesystem\) {2}scan failed {2}\(fatal: it broke\)/);
});

test('with no TruffleHog the script stops at exit 2 and builds nothing', () => {
  const none = { ...env, BEADCAUSE_TRUFFLEHOG: path.join(tmp, 'no-such-trufflehog') };
  const go = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'scrub-snapshot.mjs'), ...a], { env: none, encoding: 'utf8' });
  const c = go('--check', leaky);
  assert.equal(c.status, 2);
  assert.match(c.stderr, /docs\/install\.md/);
  const out = path.join(tmp, 'snap-noth');
  assert.equal(go('--out', out).status, 2);
  assert.ok(!fs.existsSync(out), 'no snapshot was started');
});

test('a TruffleHog finding in a built snapshot fails the run', () => {
  fs.writeFileSync(rulesFile, JSON.stringify({ replace: [{ from: 'secret-scan.mjs', to: fakeSecret(9) }] }));
  const r = run('--out', path.join(tmp, 'snap-th'));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /package\.json:\d+ {2}AWS/);
});

test("Claude Code's memories never reach a snapshot", () => {
  // Against a scratch repository carrying this repo's real .gitattributes, so it says the
  // same thing in the published tree, where the folder does not exist.
  const repo = path.join(tmp, 'memories');
  const git = (...a) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  fs.mkdirSync(path.join(repo, '.claude', 'memories', 'host'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.gitattributes'), path.join(repo, '.gitattributes'));
  fs.writeFileSync(path.join(repo, '.claude', 'memories', 'README.md'), 'private\n');
  fs.writeFileSync(path.join(repo, '.claude', 'memories', 'host', 'a.md'), 'private\n');
  fs.writeFileSync(path.join(repo, '.claude', 'kept.sh'), 'kept\n');
  git('init', '-q');
  git('add', '-A', '-f');
  git('-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'x');
  const tar = path.join(tmp, 'memories.tar');
  git('archive', '-o', tar, 'HEAD');
  const names = spawnSync('tar', ['-tf', tar], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.ok(names.includes('.claude/kept.sh'), names.join(' '));
  assert.deepEqual(names.filter((n) => n.includes('memories')), []);
});

await cleanupTmp(tmp);
console.log(`\n${passed}/${passed} ok`);
