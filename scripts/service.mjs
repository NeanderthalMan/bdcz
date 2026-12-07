#!/usr/bin/env node
/**
 * `npm start | stop | restart | run status` — drive the installed service, so nobody has
 * to remember a launchctl incantation (bc-e7bst).
 *
 *   node scripts/service.mjs start     load and start the service; already up is fine
 *   node scripts/service.mjs stop      stop it and keep it stopped (launchd: bootout)
 *   node scripts/service.mjs restart   kickstart -k / systemctl restart; starts it if stopped
 *   node scripts/service.mjs status    is it loaded, then `router.js --status`
 *
 * The service is only managed from the checkout it runs. Anywhere else — a worktree, or
 * a machine with no service installed — `start` runs the router in the foreground, as
 * `npm start` always did, and `stop`/`restart` say there is nothing here to manage.
 * Without that, `npm start` in a worktree would quietly (re)start the main checkout.
 *
 * Which manager, which label, which argv: all lib/service.js. This file names neither.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  activeArgv,
  installedService,
  restartArgv,
  routerHealth,
  serviceManager,
  startArgv,
  stopArgv,
} from '../lib/service.js';
import { loadConfig } from '../lib/config.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUTER = path.join(ROOT, 'bin', 'router.js');

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** Does the installed service run *this* checkout's router? */
export function servesThisCheckout(installed, root = ROOT) {
  if (!installed?.exists || !installed.program) return false;
  return real(path.dirname(path.dirname(installed.program))) === real(root);
}

function run(argv, { quiet = false } = {}) {
  if (!quiet) console.log(`$ ${argv.join(' ')}`);
  const r = spawnSync(argv[0], argv.slice(1), { stdio: quiet ? 'ignore' : 'inherit' });
  return r.status === 0;
}

const isActive = () => run(activeArgv(), { quiet: true });

async function waitForRouter(ms = 30_000) {
  const cfg = loadConfig();
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await routerHealth(cfg)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function waitForQuiet(ms = 10_000) {
  const cfg = loadConfig();
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!(await routerHealth(cfg, { timeout: 500 }))) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function printStatus() {
  spawnSync(process.execPath, [ROUTER, '--status'], { stdio: 'inherit', cwd: ROOT });
}

async function settle(verb) {
  if (await waitForRouter()) {
    printStatus();
    return 0;
  }
  console.error(`[service] ${verb}, but the router did not answer within 30s — see the log.`);
  return 1;
}

function notHere(installed) {
  const where = installed?.exists
    ? `the installed service runs ${installed.program ?? '(unreadable)'}, not this checkout (${ROOT})`
    : `no ${serviceManager()} service is installed (npm run install-service)`;
  console.error(`[service] nothing to manage here: ${where}.`);
  return 1;
}

export async function main(cmd) {
  const installed = installedService();
  const ours = servesThisCheckout(installed);

  switch (cmd) {
    case 'start': {
      if (!ours) {
        // The pre-bc-e7bst behaviour: a foreground router, for a worktree or a dev box.
        const child = spawn(process.execPath, [ROUTER, ...process.argv.slice(3)], { stdio: 'inherit', cwd: ROOT });
        for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
        return await new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 1)));
      }
      if (isActive()) {
        console.log('[service] already running — `npm restart` to restart it.');
        printStatus();
        return 0;
      }
      if (!run(startArgv())) return 1;
      return settle('started');
    }
    case 'stop': {
      if (!ours) return notHere(installed);
      if (!isActive()) {
        console.log('[service] already stopped.');
        return 0;
      }
      if (!run(stopArgv())) return 1;
      await waitForQuiet();
      console.log('[service] stopped — `npm start` to bring it back.');
      return 0;
    }
    case 'restart': {
      if (!ours) return notHere(installed);
      if (!run(isActive() ? restartArgv() : startArgv())) return 1;
      return settle('restarted');
    }
    case 'status': {
      if (ours) console.log(`[service] ${serviceManager()} job ${isActive() ? 'loaded' : 'NOT loaded'}`);
      else notHere(installed);
      printStatus();
      return 0;
    }
    default:
      console.error('usage: node scripts/service.mjs start|stop|restart|status');
      return 2;
  }
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv[2]);
}
