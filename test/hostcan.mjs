#!/usr/bin/env node
/**
 * bin/b7e-hostcan — the host's missing Chrome is said before the gate, not after it.
 *
 *     node test/hostcan.mjs
 *
 * Three sessions found out at the end that the box had no Chrome, then met deliver.js's
 * exit-8 screenshot refusal. If hostNeeds disagreed with chromebin's rule it would send
 * sessions to the Mac needlessly (or not at all), and if deliverplan did not call
 * pictureEvidence the refusal would stay a surprise. So: the verdict is driven through an
 * injected env/home/exists (a Mac and a bare Linux box, neither of which this is), the
 * command is run as a subprocess against a real throwaway repo for its exit code and
 * for "no browser is started" (it only reads), and buildPlan is shown to carry exit 8.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'b7e-hostcan');
const { hostNeeds, renderLines, isBrowserCheck } = await import(path.join(ROOT, 'lib', 'hostcan.js'));
const { buildPlan } = await import(path.join(ROOT, 'lib', 'deliverplan.js'));

let failures = 0;
let ran = 0;
const check = (name, fn) => {
  ran += 1;
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message}`);
  }
};

const none = { env: {}, home: '/nonexistent', readdir: () => { throw new Error('no'); }, exists: () => false };
const mac = { ...none, exists: (p) => p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' };

check('a bare Linux host: public/ -> Chrome missing, host:mac named', () => {
  const [l] = hostNeeds(['public/app.js', 'lib/x.js'], none);
  assert.equal(l.verdict, 'missing');
  assert.equal(l.label, 'host:mac');
  assert.match(renderLines([l]), /public\/ changed -> b7e-eyeball shots required -> Chrome: missing \(CHROME_PATH unset/);
});
check('a Mac: the same diff is ok, no label', () => {
  const [l] = hostNeeds(['public/app.js'], mac);
  assert.equal(l.verdict, 'ok');
  assert.equal(l.label, undefined);
});
check('CHROME_PATH set to an absent file is said, and a present one wins', () => {
  assert.match(hostNeeds(['public/a.css'], { ...none, env: { CHROME_PATH: '/x/chrome' } })[0].detail, /set to \/x\/chrome, absent/);
  assert.equal(hostNeeds(['public/a.css'], { ...none, env: { CHROME_PATH: '/x/chrome' }, exists: (p) => p === '/x/chrome' })[0].verdict, 'ok');
});
check('vendor bundles are not visual; scripts/*-check.mjs is a browser need', () => {
  assert.deepEqual(hostNeeds(['public/vendor/d3.js'], none), []);
  assert.equal(isBrowserCheck('scripts/reopen-check.mjs'), true);
  assert.equal(isBrowserCheck('scripts/helpers/chrome.mjs'), false);
  const [l] = hostNeeds(['scripts/copyid-check.mjs'], none);
  assert.equal(l.trigger, 'scripts/*-check.mjs touched');
  assert.equal(l.verdict, 'missing');
});
check('a diff with no host need prints that and needs nothing', () => {
  assert.deepEqual(hostNeeds(['lib/a.js'], none), []);
  assert.match(renderLines([]), /nothing in this diff/);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-hostcan-'));
const g = (...a) => execFileSync('git', a, { cwd: tmp, stdio: 'ignore' });
g('init', '-q', '-b', 'main');
g('config', 'user.email', 't@t');
g('config', 'user.name', 't');
fs.writeFileSync(path.join(tmp, 'a.txt'), 'a');
g('add', '.');
g('commit', '-qm', 'base');
g('checkout', '-qb', 'work');
fs.mkdirSync(path.join(tmp, 'public'));
fs.writeFileSync(path.join(tmp, 'public', 'x.js'), 'x');
g('add', '.');
g('commit', '-qm', 'pub');

const run = (env, ...a) => spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8', env: { ...process.env, ...env } });
// A Chrome that is "found" must exist: a stub file stands in, nothing is ever executed.
const stub = path.join(tmp, 'chrome-stub');
fs.writeFileSync(stub, '');

check('exits 0 with a Chrome that exists (the Mac half; the missing half is pinned on hostNeeds above)', () => {
  const okRun = run({ CHROME_PATH: stub }, '--dir', tmp, '--base', 'main');
  assert.equal(okRun.status, 0, okRun.stdout + okRun.stderr);
  assert.match(okRun.stdout, /Chrome: ok/);
});
check('--json carries the lines and ok', () => {
  const r = run({ CHROME_PATH: stub }, '--dir', tmp, '--base', 'main', '--json');
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.lines[0].picture, 'shots absent');
});
check('bad usage exits 2', () => {
  assert.equal(run({}, '--bogus').status, 2);
  assert.equal(run({}, '--help').status, 0);
});

check('deliverplan refuses with exit 8 for public/ without shots, and not without public/', () => {
  const f = { dir: tmp, slug: 'o/r', branch: 'work', base: 'main', upstream: 'main', ahead: 1, dirty: [], beadId: 'bc-t', cfg: null };
  const p = buildPlan({ ...f, files: ['public/x.js'] });
  assert.ok(p.refusals.some((r) => r.exit === 8), JSON.stringify(p.refusals));
  assert.equal(buildPlan({ ...f, files: ['lib/x.js'] }).refusals.some((r) => r.exit === 8), false);
  assert.equal(buildPlan({ ...f, files: ['public/x.js'], noPicture: 'pure logic' }).refusals.some((r) => r.exit === 8), false);
});

await cleanupTmp(tmp);
console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
