/**
 * A scratch tmux server for a suite — named, stopped, and its socket file removed (bc-m6srf).
 *
 * Three suites drive real tmux: tiermodel (`bctier<pid>`), termbackendtmux (`bct<pid>`) and
 * trustprompt (`bctp<pid>`). Each runs on a server of its own so it never touches the user's
 * (bc-5bgmn, and lib/launchguard.js refuses a test that has not named one). `kill-server`
 * stops that server but tmux leaves its socket file behind, so every run added one dead
 * file to `/tmp/tmux-<uid>/` — about thirty on studio by 2026-11-22. A run killed before its
 * exit hook (SIGKILL, a timed-out gate) leaves a dead one too, which is why `scratchTmux`
 * also sweeps the dead sockets earlier runs left before it starts.
 *
 * A socket **name** (`tmux -L`), never a path under the suite's tmp: deleting that directory
 * would orphan a live server instead of stopping it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** The names only these suites use — the sweep never touches anything else in the dir. */
export const SCRATCH_SOCKET = /^bct(?:ier|p|x)?\d+$/;

/** Where tmux puts the socket for `-L name`: `$TMUX_TMPDIR` (default /tmp), `tmux-<uid>`. */
export function socketDir(env = process.env) {
  return path.join(env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`);
}

/** tmux's own words for "a socket file with nobody listening on it". */
const DEAD = /no server running|error connecting to|connection refused|no such file/i;

/**
 * Remove scratch sockets whose server is gone. A live one — another suite running right now
 * — answers `list-sessions` and is left alone; so is anything tmux could not be asked about.
 * Returns the names removed.
 */
export function sweepDeadSockets({ dir = socketDir(), except = null } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return []; // no tmux socket dir at all: nothing ever ran here
  }
  const removed = [];
  for (const name of names) {
    if (name === except || !SCRATCH_SOCKET.test(name)) continue;
    const file = path.join(dir, name);
    try {
      execFileSync('tmux', ['-S', file, 'list-sessions'], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 5000 });
      continue; // a live server
    } catch (err) {
      if (err.code === 'ENOENT') return removed; // no tmux on this host
      if (!DEAD.test(String(err.stderr || ''))) continue; // could not tell: leave it
    }
    try {
      fs.rmSync(file, { force: true });
      removed.push(name);
    } catch {}
  }
  return removed;
}

/**
 * Name a scratch server for this process, sweep what earlier runs left, and stop it — server
 * and socket file — when the process exits, pass or fail. `stop` is also handed back for a
 * suite that wants to end it sooner.
 */
export function scratchTmux(prefix) {
  const name = `${prefix}${process.pid}`;
  if (!SCRATCH_SOCKET.test(name)) throw new Error(`scratch tmux prefix ${prefix} is not one the sweep knows`);
  sweepDeadSockets({ except: name });
  const stop = () => {
    try {
      execFileSync('tmux', ['-L', name, 'kill-server'], { stdio: 'ignore' });
    } catch {} // no tmux on this host, or no server was ever started
    try {
      fs.rmSync(path.join(socketDir(), name), { force: true });
    } catch {}
  };
  process.on('exit', stop);
  return { name, stop };
}
