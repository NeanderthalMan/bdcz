/**
 * Stop a Claude Code background session that has sat waiting on input for a day.
 *
 * A background session (`claude --bg`, one directory per job under `~/.claude/jobs`)
 * never ends on its own. After its last reply it waits for a prompt indefinitely, and
 * `/exit` from an attached viewer only detaches the viewer. Every other close in this
 * daemon starts from a window beadcause opened or a bead it can look up (lib/reap.js,
 * `parkIdle` in lib/advocate.js); a background session somebody started by hand has
 * neither, so nothing ever closed one. Job 75b3434e on studio sat idle from 2026-12-05 to
 * 2026-12-11, through five `/exit`s (bc-4ictp).
 *
 * So once one has been quiet for `advocates.stopIdleBackgroundHours` (default 24), the
 * daemon runs `claude stop <id>`. That is Claude Code's own verb, not a signal, and it
 * keeps the conversation: `claude attach <id>` resumes it, which is why this needs none
 * of lib/reap.js's guards about not losing what was on screen.
 *
 * What it will not touch:
 *
 * - **Anything `claude agents --json` does not list as a live background session with a
 *   pid.** A stopped or finished job is still in `~/.claude/jobs` and is already where
 *   this would put it.
 * - **Anything `busy`, or with tasks in flight.** A session watching a long simulation
 *   through a background shell is working, however quiet its transcript.
 * - **Anything that has moved inside the threshold** — the newest of the job's
 *   `updatedAt`, `lastTerminalAt` and its transcript's mtime. A day of none of those is
 *   a session nobody is reading.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STOP_IDLE_HOURS_DEFAULT = 24;
const SWEEP_EVERY_MS = 30 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** The threshold in hours; 0 (or anything not a positive number) switches the sweep off. */
export function stopIdleHours(cfg) {
  const v = cfg?.advocates?.stopIdleBackgroundHours;
  if (v === undefined || v === null) return STOP_IDLE_HOURS_DEFAULT;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

const jobsDir = (home = os.homedir()) => path.join(home, '.claude', 'jobs');

/** `~/.local/bin/claude` when the daemon's PATH leaves it out, else plain `claude`. */
function claudeBin(home = os.homedir()) {
  const local = path.join(home, '.local', 'bin', 'claude');
  return fs.existsSync(local) ? local : 'claude';
}

function run(bin, args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().split('\n')[0]));
      else resolve(stdout);
    });
  });
}

const ms = (v) => {
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
};

/**
 * When this job last showed any sign of life, in epoch ms. `state` is its state.json;
 * `transcriptMtime` the transcript's mtime in ms, or 0 when it could not be read.
 */
export function lastActivity(state, transcriptMtime = 0) {
  return Math.max(ms(state?.updatedAt), ms(state?.lastTerminalAt), ms(state?.createdAt), Number(transcriptMtime) || 0);
}

/**
 * Should this background session be stopped? Pure. `agent` is its row from
 * `claude agents --json`, `state` its state.json (or null), `lastAt` from `lastActivity`.
 * Returns the reason it is spared, or null when it should be stopped.
 */
export function spareReason(agent, state, lastAt, { now = Date.now(), hours = STOP_IDLE_HOURS_DEFAULT } = {}) {
  if (!hours) return 'off';
  if (agent?.kind !== 'background') return 'not a background session';
  if (!agent.id) return 'no job id';
  if (!(Number(agent.pid) > 0)) return 'not running';
  if (agent.status === 'busy') return 'busy';
  if (!state) return 'no state.json';
  const f = state.inFlight || {};
  if (Number(f.tasks) > 0 || Number(f.queued) > 0) return 'tasks in flight';
  if (state.tempo === 'working') return 'working';
  if (!lastAt) return 'no activity time';
  if (now - lastAt < hours * HOUR_MS) return 'recent';
  return null;
}

function readState(dir, id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, id, 'state.json'), 'utf8'));
  } catch {
    return null;
  }
}

function transcriptMtime(state, home) {
  const candidates = [];
  if (state?.linkScanPath) candidates.push(state.linkScanPath);
  if (state?.sessionId && state?.cwd) {
    const slug = String(state.cwd).replace(/[^A-Za-z0-9]/g, '-');
    candidates.push(path.join(home, '.claude', 'projects', slug, `${state.sessionId}.jsonl`));
  }
  let best = 0;
  for (const p of candidates) {
    try {
      best = Math.max(best, fs.statSync(p).mtimeMs);
    } catch {
      /* not there */
    }
  }
  return best;
}

/**
 * One pass: list, decide, stop. Returns `{ stopped: [{id, name, idleHours}], failed: [{id, error}] }`.
 * `exec(bin, args)` and `home` are injectable for tests.
 */
export async function stopIdleBackground({ cfg, now = Date.now(), home = os.homedir(), exec = run } = {}) {
  const hours = stopIdleHours(cfg);
  const out = { stopped: [], failed: [] };
  if (!hours) return out;
  const bin = claudeBin(home);
  const agents = JSON.parse(await exec(bin, ['agents', '--json']));
  const dir = jobsDir(home);
  for (const agent of Array.isArray(agents) ? agents : []) {
    if (agent?.kind !== 'background' || !agent.id || !/^[A-Za-z0-9_-]+$/.test(String(agent.id))) continue;
    const state = readState(dir, agent.id);
    const lastAt = lastActivity(state, transcriptMtime(state, home));
    if (spareReason(agent, state, lastAt, { now, hours })) continue;
    try {
      await exec(bin, ['stop', String(agent.id)]);
      out.stopped.push({ id: agent.id, name: agent.name || state?.name || '', idleHours: Math.round((now - lastAt) / HOUR_MS) });
    } catch (err) {
      out.failed.push({ id: agent.id, error: String(err?.message || err) });
    }
  }
  return out;
}

/** The self-clocked sweep lib/detachedsweeps.js builds: one pass every half hour. */
export function createBgStop({ cfg, observing = false, log = console, pass = stopIdleBackground } = {}) {
  let running = null;
  let lastAt = 0;
  return {
    sweep(now = Date.now()) {
      if (observing || running || !stopIdleHours(cfg)) return running;
      if (now - lastAt < SWEEP_EVERY_MS) return null;
      lastAt = now;
      running = pass({ cfg, now })
        .then((r) => {
          for (const s of r.stopped) log.log?.(`[bg-stop] stopped background session ${s.id} (${s.name}), idle ${s.idleHours}h — claude attach ${s.id} resumes it`);
          for (const f of r.failed) log.error(`[bg-stop] claude stop ${f.id}: ${f.error}`);
          return r;
        })
        .catch((err) => log.error(`[bg-stop] sweep failed: ${String(err?.message || err).split('\n')[0]}`))
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}
