#!/usr/bin/env node
//
// b7e-testdelta — which vitest failures are the change's own (bc-dgx7.213).
//
//   npm test
//   node test/testdelta.mjs
//
// A real git repo with a base branch and a working tree, and a FAKE vitest (a node script
// that answers the `run --reporter=json --outputFile=` contract from a results.json in its
// cwd) — vitest is not a dependency of this repo, and what is under test is the
// classification and the process plumbing, not vitest. results.json is committed at the
// base and rewritten in the working tree, so the base worktree really answers differently.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-testdelta');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-testdelta-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const lib = await import(path.join(ROOT, 'lib', 'testdelta.js'));

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran += 1;
  try { await fn(); console.log(`  ok   ${name}`); } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${String(err && err.message || err).split('\n').join('\n       ')}`);
  }
}

const FAKE = path.join(tmp, 'fake-vitest.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const out = args.find((a) => a.startsWith('--outputFile=')).slice(13);
const files = args.filter((a) => !a.startsWith('-') && a !== 'run');
const spec = JSON.parse(fs.readFileSync('results.json', 'utf8'));
const testResults = spec.files.filter((f) => !files.length || files.includes(f.name)).map((f) => ({
  name: path.resolve(f.name), status: f.tests.some((t) => t.status === 'failed') || f.message ? 'failed' : 'passed',
  message: f.message || '',
  assertionResults: f.tests.map((t) => ({ title: t.title, fullName: t.title, ancestorTitles: [], status: t.status, failureMessages: t.status === 'failed' ? ['AssertionError: nope\\n at x'] : [] })),
}));
if (!spec.noReport) fs.writeFileSync(out, JSON.stringify({ testResults }));
if (spec.stderr) process.stderr.write(spec.stderr + '\\n');
process.exit(spec.exit ?? (testResults.some((f) => f.status === 'failed') ? 1 : 0));
`);

fs.chmodSync(FAKE, 0o755);
const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const pass = (title) => ({ title, status: 'passed' });
const red = (title) => ({ title, status: 'failed' });

function repo(name, baseSpec) {
  const d = path.join(tmp, name);
  fs.mkdirSync(d);
  git(d, 'init', '-q', '-b', 'main');
  git(d, 'config', 'user.email', 't@t'); git(d, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(d, 'results.json'), JSON.stringify(baseSpec));
  git(d, 'add', '.'); git(d, 'commit', '-qm', 'base');
  return d;
}
const setHere = (d, spec) => fs.writeFileSync(path.join(d, 'results.json'), JSON.stringify(spec));
const run = (d, ...args) => spawnSync(process.execPath, [BIN, '--dir', d, '--base', 'main', '--vitest', FAKE, ...args], { encoding: 'utf8' });

const LOAD = "Failed to load url fast-json-stable-stringify (resolved id: fast-json-stable-stringify) in /x/versioned-entity-service.test.ts. Does the file exist?";
const baseSpec = { files: [
  { name: 'pbac.test.ts', tests: [pass('allows owner'), pass('denies stranger')] },
  { name: 'flaky.test.ts', tests: [red('already broken'), pass('fine')] },
  { name: 'versioned-entity-service.test.ts', tests: [], message: LOAD },
] };

await check('pure: missingModule names the package, scoped and deep', () => {
  assert.equal(lib.missingModule(LOAD), 'fast-json-stable-stringify');
  assert.equal(lib.missingModule("Failed to load url @northwind/location-service/dist/x (resolved id: ...)"), '@northwind/location-service');
  assert.equal(lib.missingModule("Error: Cannot find module 'foo/bar'"), 'foo');
  assert.equal(lib.missingModule('AssertionError'), null);
});

await check('pure: environmentCause finds the cache ENOTDIR', () => {
  const e = lib.environmentCause("Error: ENOTDIR: not a directory, mkdir '/wt/node_modules/.vite/vitest'");
  assert.equal(e.code, 'ENOTDIR'); assert.ok(e.cache);
  assert.equal(lib.environmentCause('all good'), null);
});

await check('no NEW: load error + already-red are labelled, exit 0, tree untouched', () => {
  const d = repo('a', baseSpec);
  const r = run(d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /0 NEW, 1 ALREADY-RED, 1 LOAD-ERROR/);
  assert.match(r.stdout, /LOAD-ERROR\s+versioned-entity-service\.test\.ts — cannot import fast-json-stable-stringify/);
  assert.match(r.stdout, /ALREADY-RED\s+flaky\.test\.ts > already broken/);
  assert.match(r.stdout, /git status unchanged/);
  assert.equal(git(d, 'worktree', 'list').trim().split('\n').length, 1, 'base worktree removed');
});

await check('a newly broken test is the only NEW, exit 1', () => {
  const d = repo('b', baseSpec);
  setHere(d, { files: [
    { name: 'pbac.test.ts', tests: [pass('allows owner'), red('denies stranger')] },
    baseSpec.files[1], baseSpec.files[2],
  ] });
  const before = git(d, 'status', '--porcelain');
  const r = run(d);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /1 NEW, 1 ALREADY-RED, 1 LOAD-ERROR/);
  const news = r.stdout.split('\n').filter((l) => /^\s+NEW /.test(l));
  assert.equal(news.length, 1);
  assert.match(news[0], /pbac\.test\.ts > denies stranger/);
  assert.equal(git(d, 'status', '--porcelain'), before);
});

await check('--json carries the same labels', () => {
  const d = repo('c', baseSpec);
  setHere(d, { files: [{ name: 'pbac.test.ts', tests: [red('denies stranger'), pass('allows owner')] }] });
  const j = JSON.parse(run(d, '--json').stdout);
  assert.equal(j.tally.NEW, 1);
  assert.equal(j.failures[0].label, 'NEW');
  assert.equal(j.workingTree, 'unchanged');
});

await check('green tests but vitest exit 1 from cache ENOTDIR: the environment is named, exit 0', () => {
  const d = repo('d', baseSpec);
  setHere(d, { exit: 1, stderr: "Error: ENOTDIR: not a directory, mkdir '/wt/node_modules/.vite/vitest'",
    files: [{ name: 'pbac.test.ts', tests: [pass('allows owner')] }] });
  const r = run(d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /exited 1 with no failing test: the cause is the environment — .*ENOTDIR/);
  assert.match(r.stdout, /0 NEW/);
});

await check('non-zero exit, no failing test, no known cause: exit 3, not a pass', () => {
  const d = repo('e', baseSpec);
  setHere(d, { exit: 1, files: [{ name: 'pbac.test.ts', tests: [pass('allows owner')] }] });
  const r = run(d);
  assert.equal(r.status, 3);
  assert.match(r.stdout, /no recognised environmental cause/);
});

await check('no report at all: exit 3', () => {
  const d = repo('f', baseSpec);
  setHere(d, { noReport: true, exit: 1, stderr: 'boom', files: [] });
  assert.equal(run(d).status, 3);
});

await check('a dangling node_modules symlink with no vitest is named, exit 2', () => {
  const d = repo('g', baseSpec);
  fs.symlinkSync(path.join(tmp, 'retired-worktree', 'node_modules'), path.join(d, 'node_modules'));
  const r = spawnSync(process.execPath, [BIN, '--dir', d], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /symlink to .*retired-worktree.*does not exist/);
});

await check('an unknown base is NEW, with the reason, not a crash', () => {
  const d = repo('h', baseSpec);
  setHere(d, { files: [{ name: 'pbac.test.ts', tests: [red('x')] }] });
  const r = spawnSync(process.execPath, [BIN, '--dir', d, '--base', 'nope/nowhere', '--vitest', FAKE], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /could not be checked out/);
});

cleanupTmp(tmp);
console.log(`\n${ran - failures}/${ran} ok`);
process.exit(failures ? 1 : 0);
