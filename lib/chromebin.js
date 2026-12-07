/**
 * Which Chrome a headless check launches, and whether it has to give up its sandbox —
 * bc-p4xiy.
 *
 * Three places used to answer the first question for themselves: lib/browse.js and
 * scripts/shot.mjs each kept a candidate list, and scripts/helpers/chrome.mjs (behind
 * b7e-eyeball and every scripts/*-check.mjs) knew only `CHROME_PATH` or the macOS app.
 * On studio, which is Linux with no system Chrome, that last one is the one that
 * mattered: every `public/` change was parked `host:mac` because deliver.js wants
 * phone-width screenshots and nothing here could take one. Studio does have a Chromium —
 * Playwright's, under ~/.cache/ms-playwright — so it is on the list now, after every
 * system install, newest revision first.
 *
 * **The sandbox.** Ubuntu (23.10 on) sets `kernel.apparmor_restrict_unprivileged_userns`
 * to 1, and an unprivileged Chrome then cannot build its sandbox: it aborts at launch
 * with SIGABRT before it publishes a port. `--no-sandbox` is the fix, and it is safe for
 * what runs through here — our own pages from a local fixture server, in a throwaway
 * profile — but it is not a flag to hand out everywhere, so it is added only on Linux and
 * only when that sysctl reads 1. `BEADCAUSE_CHROME_NO_SANDBOX=1` forces it (a container,
 * a kernel that restricts namespaces some other way); `=0` refuses it.
 *
 * Everything that touches the machine is injectable, so the tests never look at the real
 * filesystem or platform.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Installs worth trying, in order, after `CHROME_PATH`. */
export const SYSTEM_CHROMES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/opt/homebrew/bin/chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

/** Where the restriction lives on a kernel that has it. Absent everywhere else. */
export const USERNS_SYSCTL = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';

/**
 * Playwright's Chromium builds, newest revision first. `chromium-<rev>/chrome-linux64/chrome`
 * (older builds: `chrome-linux/chrome`). The headless-shell builds are skipped: they are
 * a different binary that ignores `--headless=new`.
 */
export function playwrightChromes({ home = os.homedir(), readdir = fs.readdirSync } = {}) {
  const root = path.join(home, '.cache', 'ms-playwright');
  let names;
  try {
    names = readdir(root);
  } catch {
    return [];
  }
  return names
    .map((n) => /^chromium-(\d+)$/.exec(n))
    .filter(Boolean)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .flatMap((m) => ['chrome-linux64', 'chrome-linux'].map((d) => path.join(root, m[0], d, 'chrome')));
}

/** Every place to look, in order: `CHROME_PATH`, the system installs, Playwright's. */
export function chromeCandidates({ env = process.env, home, readdir } = {}) {
  return [env.CHROME_PATH, ...SYSTEM_CHROMES, ...playwrightChromes({ home, readdir })].filter(Boolean);
}

/** The first candidate that exists, or null. */
export function findChrome({ env, home, readdir, exists = fs.existsSync } = {}) {
  return chromeCandidates({ env, home, readdir }).find((c) => exists(c)) || null;
}

/**
 * Characters Linux Chrome adds to `$TMPDIR` for its singleton socket:
 * `/.org.chromium.Chromium.XXXXXX/SingletonSocket`.
 */
const SOCKET_SUFFIX = '/.org.chromium.Chromium.XXXXXX/SingletonSocket'.length;
/** `sun_path` is 108 bytes on Linux, one of them the terminating NUL. */
const SOCKET_MAX = 107;

/**
 * The environment to start Chrome with. On Linux, Chrome binds its singleton socket under
 * `$TMPDIR`, and a socket path longer than 107 bytes cannot be bound: Chrome comes up and
 * never publishes a debugging port. The gate gives each suite a nested `$TMPDIR`
 * (scripts/test.mjs), and a suite that sandboxes its own inside that one (test/browse.mjs)
 * goes over — so there, and only there, Chrome is started with `TMPDIR=/tmp`. The profile
 * is a flag, not `$TMPDIR`, so it stays exactly where the caller put it. macOS keeps its
 * socket elsewhere and is never touched.
 */
export function chromeEnv({ env = process.env, platform = process.platform } = {}) {
  if (platform !== 'linux') return env;
  const tmp = env.TMPDIR || '/tmp';
  return tmp.length + SOCKET_SUFFIX > SOCKET_MAX ? { ...env, TMPDIR: '/tmp' } : env;
}

/**
 * `['--no-sandbox']` where Chrome's sandbox cannot be built, else `[]`. See the top of
 * this file for why it is this narrow.
 */
export function sandboxFlags({ env = process.env, platform = process.platform, readFile = fs.readFileSync } = {}) {
  const forced = env.BEADCAUSE_CHROME_NO_SANDBOX;
  if (forced === '1') return ['--no-sandbox'];
  if (forced === '0' || platform !== 'linux') return [];
  try {
    return String(readFile(USERNS_SYSCTL, 'utf8')).trim() === '1' ? ['--no-sandbox'] : [];
  } catch {
    return [];
  }
}
