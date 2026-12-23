/**
 * The spawn helper: runs the commands the daemon hands it, so the `fork()` behind each one
 * costs this small process's loop and not the daemon's. bc-mqf3b; lib/spawnhost.js is the
 * other half and says why.
 *
 * Imports `node:child_process` and nothing from lib/, so it stays small (the whole
 * point) and a broken module elsewhere cannot stop it starting.
 *
 * One message in: `{ id, file, args, opts, early: [{ data, end }] }`, then optionally
 * `{ id, stdin }` or `{ id, kill }`. One message out per command:
 * `{ id, err, stdout, stderr }`. It exits when the daemon goes, because the IPC channel
 * closing is the only reason it has to run.
 */
import { execFile } from 'node:child_process';

const children = new Map();

function feed(child, piece) {
  if (!child?.stdin) return;
  if (piece.data != null) child.stdin.write(piece.data);
  if (piece.end) child.stdin.end();
}

process.on('message', (m) => {
  if (!m || typeof m.id !== 'number') return;
  if (m.kill) return void children.get(m.id)?.kill(m.kill);
  if (m.stdin) return void feed(children.get(m.id), m.stdin);
  let child;
  try {
    child = execFile(m.file, m.args, m.opts, (err, stdout, stderr) => {
      children.delete(m.id);
      const wire = err
        ? { message: err.message, code: err.code, killed: err.killed, signal: err.signal, cmd: err.cmd }
        : null;
      process.send?.({ id: m.id, err: wire, stdout, stderr });
    });
  } catch (err) {
    process.send?.({ id: m.id, err: { message: err.message, code: err.code }, stdout: '', stderr: '' });
    return;
  }
  children.set(m.id, child);
  child.stdin?.on('error', () => {});
  for (const piece of m.early || []) feed(child, piece);
});

process.on('disconnect', () => process.exit(0));
