/**
 * The menu bar icon, installed by the daemon itself (bc-rme1a).
 *
 * scripts/install.sh installs the icon, but nobody should have to re-run the installer
 * for it: a deploy restarts the router, and the router calls `ensureTray` on its way up.
 * When the icon's LaunchAgent is missing it runs `scripts/tray.sh install`, detached —
 * a compile is seconds, and the port must not wait for it. From then on the icon keeps
 * itself current (see scripts/tray.sh), so this only ever acts once per Mac.
 *
 * It does nothing at all unless every one of these holds, and `trayDecision` names the
 * first that does not:
 *
 * - **a Mac, under launchd.** A status item is AppKit; a Linux box has no menu bar.
 * - **not turned off.** `--no-tray` writes `tray.enabled: false` to config.json, and
 *   BEADCAUSE_NO_TRAY=1 is the same for one process. Quitting the icon is *not* turning
 *   it off — its agent is still on disk, so this leaves it alone.
 * - **the installed service runs this checkout.** A worktree's preview daemon, a test
 *   server, a second checkout: none of them is the install, and an icon pointed at a
 *   worktree would break the day the worktree is pruned.
 * - **no agent yet.** An agent on disk is an install that already happened, whatever
 *   state it is in now; re-running the installer is how to redo it.
 *
 * The router only calls this when launchd started it (`process.ppid === 1`), which is
 * the second guard against a test or a hand-started router doing it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { LABEL, installedService, plistPath, serviceManager } from './service.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TRAY_LABEL = `${LABEL}.tray`;

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** `{ install: true }`, or `{ install: false, why }` naming the first guard that refused. */
export function trayDecision({
  cfg = {},
  root = ROOT,
  home = os.homedir(),
  env = process.env,
  platform = process.platform,
  manager = serviceManager(),
  installed = installedService({ home }),
  exists = fs.existsSync,
} = {}) {
  if (platform !== 'darwin' || manager !== 'launchd') return { install: false, why: 'not a Mac under launchd' };
  if (env.BEADCAUSE_NO_TRAY) return { install: false, why: 'BEADCAUSE_NO_TRAY is set' };
  if (cfg.tray?.enabled === false) return { install: false, why: 'turned off (install-service --no-tray)' };
  if (!installed?.exists || !installed.program) return { install: false, why: 'no service installed' };
  if (real(path.dirname(path.dirname(installed.program))) !== real(root)) {
    return { install: false, why: 'the installed service runs another checkout' };
  }
  if (exists(plistPath(home, TRAY_LABEL))) return { install: false, why: 'already installed' };
  if (!exists(path.join(root, 'scripts', 'tray.sh'))) return { install: false, why: 'no scripts/tray.sh' };
  return { install: true };
}

/** Install the icon if `trayDecision` says to. Returns the decision; never throws. */
export function ensureTray(cfg, { root = ROOT, log = console.log, spawnFn = spawn, ...rest } = {}) {
  let decision;
  try {
    decision = trayDecision({ cfg, root, ...rest });
    if (!decision.install) return decision;
    log('[tray] no menu bar icon installed yet — building and loading it (scripts/tray.sh install)');
    const child = spawnFn('/bin/bash', [path.join(root, 'scripts', 'tray.sh'), 'install'], {
      cwd: root,
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, BEADCAUSE_NODE: process.execPath },
    });
    child.on?.('error', (err) => log(`[tray] could not start scripts/tray.sh: ${err.message}`));
    child.unref?.();
  } catch (err) {
    log(`[tray] skipped: ${err.message}`);
    return { install: false, why: err.message };
  }
  return decision;
}
