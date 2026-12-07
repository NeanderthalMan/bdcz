#!/usr/bin/env node
/**
 * Which Chrome a check launches, and when it gives up its sandbox — lib/chromebin.js,
 * bc-p4xiy.
 *
 *     node test/chromebin.mjs
 *
 * Pure: the filesystem, the platform and the environment are all injected, so nothing
 * here depends on what this machine has installed.
 */
import path from 'node:path';
import { chromeCandidates, chromeEnv, findChrome, playwrightChromes, sandboxFlags, SYSTEM_CHROMES, USERNS_SYSCTL } from '../lib/chromebin.js';
import { chromeArgs } from '../scripts/helpers/chrome.mjs';

let failures = 0;
let ran = 0;
const check = (name, cond, detail = '') => {
  ran += 1;
  if (cond) console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  else {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n      ${detail}` : ''}`);
  }
};

const home = '/home/u';
const pw = path.join(home, '.cache', 'ms-playwright');
const readdir = (dir) => {
  if (dir !== pw) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  return ['ffmpeg-1013', 'chromium-1200', 'chromium_headless_shell-1255', 'chromium-1255'];
};
const noPw = () => {
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
};

// --- playwright
const builds = playwrightChromes({ home, readdir });
check('Playwright: newest revision first', builds[0] === path.join(pw, 'chromium-1255', 'chrome-linux64', 'chrome'), JSON.stringify(builds));
check('Playwright: the older chrome-linux layout is tried too', builds.includes(path.join(pw, 'chromium-1255', 'chrome-linux', 'chrome')));
check('Playwright: headless-shell builds and other tools are skipped', !builds.some((b) => /headless_shell|ffmpeg/.test(b)), JSON.stringify(builds));
check('Playwright: no cache directory is no candidates, not a throw', playwrightChromes({ home, readdir: noPw }).length === 0);

// --- order
const all = chromeCandidates({ env: { CHROME_PATH: '/x/chrome' }, home, readdir });
check('CHROME_PATH is tried first', all[0] === '/x/chrome');
check('system installs before Playwright', all.indexOf(SYSTEM_CHROMES[0]) < all.indexOf(builds[0]) && all.indexOf('/usr/bin/chromium') < all.indexOf(builds[0]));
check('no CHROME_PATH: nothing empty in the list', chromeCandidates({ env: {}, home, readdir }).every(Boolean));

// --- find
const has = (set) => (p) => set.includes(p);
check('finds a system Chrome over Playwright', findChrome({ env: {}, home, readdir, exists: has(['/usr/bin/chromium', builds[0]]) }) === '/usr/bin/chromium');
check('finds Playwright when nothing else is installed (studio)', findChrome({ env: {}, home, readdir, exists: has([builds[0]]) }) === builds[0]);
check('CHROME_PATH wins when it exists', findChrome({ env: { CHROME_PATH: '/x/chrome' }, home, readdir, exists: has(['/x/chrome', '/usr/bin/chromium']) }) === '/x/chrome');
check('nothing anywhere: null', findChrome({ env: {}, home, readdir: noPw, exists: () => false }) === null);

// --- sandbox
const sysctl = (value) => (p) => {
  if (p !== USERNS_SYSCTL) throw new Error(`read ${p}`);
  if (value == null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  return `${value}\n`;
};
const NS = ['--no-sandbox'];
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check('Linux with userns restricted: --no-sandbox', eq(sandboxFlags({ env: {}, platform: 'linux', readFile: sysctl(1) }), NS));
check('Linux with userns allowed: sandbox kept', eq(sandboxFlags({ env: {}, platform: 'linux', readFile: sysctl(0) }), []));
check('Linux kernel without the sysctl: sandbox kept', eq(sandboxFlags({ env: {}, platform: 'linux', readFile: sysctl(null) }), []));
check('macOS: sandbox kept, sysctl never read', eq(sandboxFlags({ env: {}, platform: 'darwin', readFile: () => { throw new Error('read'); } }), []));
check('BEADCAUSE_CHROME_NO_SANDBOX=1 forces it anywhere', eq(sandboxFlags({ env: { BEADCAUSE_CHROME_NO_SANDBOX: '1' }, platform: 'darwin' }), NS));
check('BEADCAUSE_CHROME_NO_SANDBOX=0 refuses it even when restricted', eq(sandboxFlags({ env: { BEADCAUSE_CHROME_NO_SANDBOX: '0' }, platform: 'linux', readFile: sysctl(1) }), []));

// --- the singleton socket: a TMPDIR too long for a Linux socket path is swapped for /tmp
const deep = `/tmp/${'d'.repeat(60)}`;
check('Linux, deep TMPDIR: Chrome gets TMPDIR=/tmp, everything else kept', chromeEnv({ env: { TMPDIR: deep, KEEP: '1' }, platform: 'linux' }).TMPDIR === '/tmp' && chromeEnv({ env: { TMPDIR: deep, KEEP: '1' }, platform: 'linux' }).KEEP === '1');
check('Linux, ordinary TMPDIR: left alone', chromeEnv({ env: { TMPDIR: '/tmp/beadcause-gate-run-AAAAAA' }, platform: 'linux' }).TMPDIR === '/tmp/beadcause-gate-run-AAAAAA');
check('Linux, no TMPDIR: left alone', chromeEnv({ env: {}, platform: 'linux' }).TMPDIR === undefined);
check('macOS, deep TMPDIR: never touched', chromeEnv({ env: { TMPDIR: deep }, platform: 'darwin' }).TMPDIR === deep);

// --- wiring: the launcher's argv carries the flag exactly when this machine needs it
const args = chromeArgs('/tmp/p');
check('scripts/helpers/chrome.mjs: chromeArgs carries this machine\'s sandbox flags', eq(args.filter((a) => a === '--no-sandbox'), sandboxFlags()) && args[args.length - 1] === 'about:blank', JSON.stringify(args));

console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m` : `\n\x1b[32mall ${ran} checks passed\x1b[0m`);
process.exit(failures ? 1 : 0);
