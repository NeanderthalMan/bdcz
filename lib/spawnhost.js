/**
 * `execFile`, with the fork done by a small helper process instead of the daemon. bc-mqf3b.
 *
 * **The failure.** Starting a child process from Node is a `fork()`, and while the kernel
 * copies the parent's page tables for it, the calling thread (the daemon's one event loop)
 * waits. How long it waits grows with the size of the parent. Measured on the Linux studio on
 * 2026-12-22, under a load average of 33 on 20 cores: about 6ms for each spawn from a
 * 100MB process, 9ms from 700MB and 15ms from 1.2GB. The daemon sat at 718MB and growing,
 * and spawns around ten children a second (`bd`, `git`, `gh`, `tmux`, `ps`). A 75-second CPU
 * profile of it found 33 of those seconds inside async `execFile` and `spawn` calls: the
 * loop was blocked for nearly half the time. That is where the 5–12s "event loop stalled"
 * lines in the log came from, and why one trivial request in twelve took over a second.
 *
 * **The fix.** The daemon forks one small Node process (`spawnhost-child.js`, ~40MB) once,
 * and asks it over IPC to run each command. The helper's fork is cheap because the helper
 * is small, and when it is slow it is the helper's loop that waits, not the one the phone
 * is talking to. What the daemon pays per command is one IPC message out and one back.
 *
 * **Off unless `enable()` is called.** Only `bin/beadcause.js` turns it on. Every other
 * importer (the CLI tools, the test suites and the scripts) gets `node:child_process`
 * `execFile` untouched, so a test that points `bdBin` at a fake binary sees exactly what it
 * always saw, and no script ever gets a helper process it did not ask for.
 *
 * **The shape is `execFile`'s, as far as the callers use it.** `(file, args, opts, cb)`; the
 * callback gets `(err, stdout, stderr)`, and the error carries `message`, `code`, `killed`,
 * `signal` and `cmd`, the fields lib/ reads. `util.promisify` works through the same
 * `promisify.custom` hook Node's own `execFile` has, so `promisify(execFile)` still resolves
 * `{ stdout, stderr }` and rejects with `stdout`/`stderr` on the error. The returned object
 * stands in for the child: `stdin.write`/`stdin.end`/`stdin.on('error')` (what
 * termbackend-tmux's `feed` and pr.js's `gh` use) and `kill()`. The request leaves on a
 * microtask, so a `stdin.end(input)` made right after the call travels with it.
 *
 * **When the helper is gone.** Commands it had in flight fail with code `ESPAWNHOST`. They
 * are not run again here, because a `bd` write the helper had already started would then
 * happen twice. A new helper is forked for the next call. If the helper cannot be forked
 * at all, calls fall back to running in-process, which is slower but correct.
 */
import * as cp from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'spawnhost-child.js');

let enabled = false;
let helper = null;
let nextId = 1;
const pending = new Map();

/** Turn the helper on for this process. Called once, by the daemon. */
export function enable() {
  enabled = true;
}

/** Is it on? For the daemon's own startup line and for tests. */
export function isEnabled() {
  return enabled;
}

/** Stop the helper and go back to in-process spawns. For tests and shutdown. */
export function disable() {
  enabled = false;
  if (helper) {
    try {
      helper.disconnect();
    } catch {}
    helper = null;
  }
}

/**
 * The IPC channel holds the process open only while a command is in flight, so a script
 * that enabled the helper can still exit when its work is done.
 */
function holdOpen() {
  try {
    if (pending.size) helper?.channel?.ref();
    else helper?.channel?.unref();
  } catch {}
}

/** Fail what `owner` had in flight. Only its own: a new helper may already have work. */
function failAll(owner, why) {
  for (const [id, call] of pending) {
    if (call.owner !== owner) continue;
    pending.delete(id);
    const err = new Error(`${call.cmd}: ${why}`);
    err.code = 'ESPAWNHOST';
    err.cmd = call.cmd;
    call.cb(err, '', '');
  }
}

function startHelper() {
  let child;
  try {
    // `execPath` and no flags of the parent's: the helper needs none of the daemon's
    // options, and inheriting `--max-old-space-size` or an inspector flag would be wrong.
    child = cp.fork(HELPER, [], {
      execArgv: [],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      serialization: 'advanced',
    });
  } catch {
    return null;
  }
  child.on('message', (m) => {
    const call = pending.get(m?.id);
    if (!call) return;
    pending.delete(m.id);
    holdOpen();
    let err = null;
    if (m.err) {
      err = new Error(m.err.message);
      for (const k of ['code', 'killed', 'signal', 'cmd']) if (m.err[k] !== undefined) err[k] = m.err[k];
    }
    call.cb(err, m.stdout, m.stderr);
  });
  const gone = (why) => {
    if (helper === child) helper = null;
    failAll(child, why);
    holdOpen();
  };
  // `disconnect` as well as `exit`: the channel closing is what a killed helper reliably
  // reports first, and with the child unref'd its `exit` may never be waited for.
  child.on('disconnect', () => gone('the spawn helper went away'));
  child.on('exit', (code, signal) => gone(`the spawn helper exited (${signal || code})`));
  child.on('error', (e) => gone(`the spawn helper failed: ${e.message}`));
  child.unref();
  return child;
}

function send(msg) {
  if (!helper || !helper.connected) helper = startHelper();
  if (!helper) return null;
  try {
    helper.send(msg);
    return helper;
  } catch {
    return null;
  }
}

/** Only the options that mean something to `execFile` and can cross IPC. */
function wireOpts(opts) {
  const out = {
    cwd: opts.cwd || process.cwd(),
    // The daemon's environment as it is now, not as it was when the helper forked: lib/
    // sets PATH and tokens on `process.env` after startup.
    env: opts.env || process.env,
  };
  for (const k of ['timeout', 'maxBuffer', 'encoding', 'killSignal', 'windowsHide', 'uid', 'gid']) {
    if (opts[k] !== undefined) out[k] = opts[k];
  }
  return out;
}

/**
 * `child_process.execFile`, through the helper when it is enabled. See the head of the
 * file for what is and is not carried across.
 */
export function execFile(file, args, opts, cb) {
  if (typeof args === 'function') [args, opts, cb] = [[], {}, args];
  else if (typeof opts === 'function') [opts, cb] = [{}, opts];
  args = args || [];
  opts = opts || {};
  cb = cb || (() => {});
  // A function-valued option (a custom `signal` and the like) cannot cross IPC. None of
  // lib/'s callers pass one; if a new one does, it runs here as it always did.
  if (!enabled || opts.signal || opts.shell) return cp.execFile(file, args, opts, cb);

  const id = nextId++;
  const cmd = [file, ...args].join(' ');
  let owner = null; // the helper this command went to; later stdin and kill follow it
  let local = null;
  const early = [];
  const stdin = {
    on() {
      return stdin;
    },
    once() {
      return stdin;
    },
    write(data) {
      if (local) local.stdin?.write(data);
      else if (owner) owner.connected && owner.send({ id, stdin: { data: String(data) } });
      else early.push({ data: String(data) });
      return true;
    },
    end(data) {
      if (local) return local.stdin?.end(data);
      const piece = { data: data == null ? null : String(data), end: true };
      if (owner) owner.connected && owner.send({ id, stdin: piece });
      else early.push(piece);
    },
  };
  const proxy = {
    stdin,
    kill(signal = 'SIGTERM') {
      if (local) return local.kill(signal);
      if (owner) owner.connected && owner.send({ id, kill: signal });
      return true;
    },
  };
  queueMicrotask(() => {
    const to = send({ id, file, args, opts: wireOpts(opts), early });
    if (to) {
      owner = to;
      pending.set(id, { cb, cmd, owner: to });
      holdOpen();
      return;
    }
    // No helper to be had: run it here, and replay what was written to stdin.
    local = cp.execFile(file, args, opts, cb);
    for (const piece of early) {
      if (piece.data != null) local.stdin?.write(piece.data);
      if (piece.end) local.stdin?.end();
    }
  });
  return proxy;
}

// What makes `promisify(execFile)` resolve `{ stdout, stderr }` the way Node's does.
Object.defineProperty(execFile, promisify.custom, {
  value: (file, args, opts) =>
    new Promise((resolve, reject) => {
      execFile(file, args, opts, (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
        } else resolve({ stdout, stderr });
      });
    }),
});
