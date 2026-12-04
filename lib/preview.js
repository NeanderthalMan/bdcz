/**
 * `lib/preview.js` — the pieces of `b7e-preview` a test can drive without a daemon:
 * reading its argv, finding the checkout to serve, and the keeper loop that holds a
 * standby backend up and then puts it down.
 *
 * Split out because `bin/b7e-preview` is the argv handling, the detaching and the
 * printing; this is everything underneath it.
 *
 * **Why a keeper at all.** `bin/beadcause.js --port N --standby` is exactly the process
 * the router runs behind itself, and it carries the router's orphan guard: a backend that
 * hears no authenticated `/internal/*` call for sixty seconds exits, on purpose (see the
 * orphan guard in bin/beadcause.js). Started by hand to look at a worktree's UI, nothing
 * is calling it, so it is gone a minute later. The keeper is the router's one duty that a
 * preview needs — touch `/internal/state` with the token every few seconds — plus the one
 * the router never has: stop after a set time, so a forgotten preview does not run all
 * week. If the keeper itself is killed outright, the orphan guard is the backstop: the
 * backend notices the silence and exits within a minute.
 *
 * This module reads the token through the caller (`loadConfig().token`) and writes nothing
 * under `CONFIG_DIR`, so it owes no entry in lib/evidence.js's register.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** How long a preview lives when no number is given. */
export const DEFAULT_MINUTES = 30;
/** And the most it may be asked for — a preview is a look, not a second daemon. */
export const MAX_MINUTES = 8 * 60;
/** The router's own cadence, comfortably inside the backend's 60s orphan window. */
export const KEEPALIVE_MS = 5000;

/**
 * argv → what to do. Throws an Error whose message is the usage problem; the bin turns
 * that into exit 2. `--supervise` is internal: it is how the bin re-runs itself as the
 * detached keeper, with the port it already chose.
 */
export function parsePreviewArgs(argv) {
  const out = { minutes: DEFAULT_MINUTES, root: null, foreground: false, supervise: false, port: null, help: false };
  let sawMinutes = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '--foreground') out.foreground = true;
    else if (a === '--supervise') out.supervise = true;
    else if (a === '--root') out.root = value();
    else if (a === '--port') {
      const p = Number(value());
      if (!Number.isInteger(p) || p <= 0 || p > 65535) throw new Error(`--port must be a port number`);
      out.port = p;
    } else if (a === '--minutes' || !a.startsWith('-')) {
      const raw = a === '--minutes' ? value() : a;
      if (sawMinutes) throw new Error(`one duration only — got a second: ${raw}`);
      const m = Number(raw);
      if (!Number.isFinite(m) || m <= 0) throw new Error(`minutes must be a positive number, not ${JSON.stringify(raw)}`);
      if (m > MAX_MINUTES) throw new Error(`at most ${MAX_MINUTES} minutes — a preview is a look, not a second daemon`);
      out.minutes = m;
      sawMinutes = true;
    } else throw new Error(`unknown flag ${a}`);
  }
  return out;
}

/**
 * The checkout to serve: `--root` if given, else the git top level of `cwd`. Never this
 * file's own checkout — a `b7e-*` typed by name runs the main checkout's bin/, and a
 * preview of the main checkout when you are standing in a worktree is the one wrong
 * answer this tool could give. Throws when there is no `bin/beadcause.js` to start.
 */
export function previewRoot(cwd, explicit) {
  let root = explicit ? path.resolve(cwd, explicit) : null;
  if (!root) {
    try {
      root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
    } catch {
      throw new Error(`${cwd} is not inside a git checkout — run it from the worktree, or pass --root`);
    }
  }
  const entry = path.join(root, 'bin', 'beadcause.js');
  if (!fs.existsSync(entry)) throw new Error(`${root} has no bin/beadcause.js — not a beadcause checkout`);
  return { root, entry };
}

export const pageUrl = (port, token) => `http://127.0.0.1:${port}/?t=${encodeURIComponent(token)}`;
export const stateUrl = (port) => `http://127.0.0.1:${port}/internal/state`;

/**
 * One authenticated `/internal/state` — the call that both proves the backend is up and
 * resets its orphan clock. Resolves the parsed body, or null on any failure.
 */
export async function touchState(port, token, { timeoutMs = 3000, fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(stateUrl(port), {
      headers: { 'x-beadcause-token': token },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Poll until the backend answers, the deadline passes, or `gone()` says the process that
 * would have answered is already dead. Resolves the state body or null.
 */
export async function waitForState(port, token, { deadlineMs = 60000, everyMs = 250, gone = () => false } = {}) {
  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    if (gone()) return null;
    const s = await touchState(port, token, { timeoutMs: 1500 });
    if (s) return s;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return null;
}

/**
 * The keeper: start the backend, touch it every `keepaliveMs`, stop it after `minutes`.
 *
 * Resolves `{ reason, code }` once the backend is gone — `'expired'` when the time ran
 * out, `'signal'` when this process was told to stop, `'exited'` when the backend went on
 * its own. `spawnBackend` is injected so a test can hand in anything that behaves like a
 * child process.
 */
export function keep({ spawnBackend, port, token, minutes, keepaliveMs = KEEPALIVE_MS, log = () => {}, signals = process }) {
  return new Promise((resolve) => {
    const child = spawnBackend();
    let reason = 'exited'; // stays 'exited' unless this keeper is the one that stops it
    let stopping = false;
    let killTimer = null;

    const stop = (why) => {
      if (stopping) return;
      stopping = true;
      reason = why;
      log(`stopping the preview on :${port} (${why})`);
      child.kill('SIGTERM');
      // bin/beadcause.js shuts down on SIGTERM; one that does not within 10s is put down.
      killTimer = setTimeout(() => child.kill('SIGKILL'), 10000);
      killTimer.unref?.();
    };

    const tick = setInterval(() => {
      touchState(port, token).then((s) => {
        if (!s) log(`no answer from :${port}/internal/state this tick`);
      });
    }, keepaliveMs);
    const expiry = setTimeout(() => stop('expired'), minutes * 60000);

    const onSignal = () => stop('signal');
    signals.on('SIGTERM', onSignal);
    signals.on('SIGINT', onSignal);
    signals.on('SIGHUP', onSignal);

    child.on('exit', (code, signal) => {
      clearInterval(tick);
      clearTimeout(expiry);
      if (killTimer) clearTimeout(killTimer);
      signals.off('SIGTERM', onSignal);
      signals.off('SIGINT', onSignal);
      signals.off('SIGHUP', onSignal);
      log(`backend on :${port} exited (${signal || `code ${code}`}) — ${reason}`);
      resolve({ reason, code });
    });
  });
}
