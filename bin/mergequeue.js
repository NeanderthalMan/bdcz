#!/usr/bin/env node
/**
 * Pause, resume and reorder the merge queue — bc-7uw3j.
 *
 *   beadcause-mergequeue status
 *   beadcause-mergequeue pause [--for 2h] [--reason "main is being repaired"]
 *   beadcause-mergequeue resume
 *   beadcause-mergequeue front <merge-bead>     # merge next: bd priority 0
 *   beadcause-mergequeue back  <merge-bead>     # back in line: bd priority 1
 *
 * Pause and resume write the file lib/mergepause.js reads every tick, so they take effect
 * on the next tick with no restart and no daemon round-trip; a daemon that is down is
 * still paused when it comes back. A pause holds **everything**, P0 included.
 *
 * `front` and `back` are `bd update --priority`, run in this shell's workspace — run them
 * from the repo the merge-bead belongs to, or use the board's Merge next button, which
 * knows the workspace. The queue order is priority, then bead id (lib/mergeadvocate.js
 * `queueOrder`).
 *
 * Exit 2 is a bad invocation.
 */
import { spawnSync } from 'node:child_process';
import { describePause, pause, pauseState, resume } from '../lib/mergepause.js';
import { FRONT_PRIORITY } from '../lib/mergeadvocate.js';

const USAGE = `usage: beadcause-mergequeue status | pause [--for 30m|2h|1d] [--reason text] | resume | front <merge-bead> | back <merge-bead>`;

const args = process.argv.slice(2);
const cmd = args.shift();

function flag(name) {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) {
    console.error(`${name} needs a value`);
    process.exit(2);
  }
  args.splice(i, 2);
  return v;
}

function setPriority(id, priority) {
  if (!id) {
    console.error(USAGE);
    process.exit(2);
  }
  const r = spawnSync('bd', ['update', id, '--priority', String(priority)], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
  console.log(priority === FRONT_PRIORITY ? `${id} is at the front of the merge queue (P0)` : `${id} is back in line (P${priority})`);
}

try {
  switch (cmd) {
    case 'status':
    case undefined:
      console.log(`merge queue: ${describePause(pauseState())}`);
      break;
    case 'pause': {
      const dur = flag('--for');
      const reason = flag('--reason') || args.join(' ');
      const by = process.env.USER || null;
      console.log(`merge queue: ${describePause(pause({ reason, for: dur, by }))}`);
      break;
    }
    case 'resume':
      resume();
      console.log('merge queue: running');
      break;
    case 'front':
      setPriority(args[0], FRONT_PRIORITY);
      break;
    case 'back':
      setPriority(args[0], 1);
      break;
    case '-h':
    case '--help':
      console.log(USAGE);
      break;
    default:
      console.error(USAGE);
      process.exit(2);
  }
} catch (err) {
  console.error(String(err.message || err));
  process.exit(2);
}
