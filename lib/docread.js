/**
 * Read marks — which document was read, at which version (bc-j5mub).
 *
 * A reader's "I have read this" used to be a tick in one phone's localStorage, keyed by
 * path. Two things were wrong with that: the laptop and the phone disagreed, and the tick
 * outlived the text — a chapter rewritten after it was proofread still showed as read.
 *
 * A mark here is `{ blob, ref, at }` per file per workspace: the git blob that was on the
 * page (`X-Blob-Sha` from `/api/asset`), the ref it was read at, and when. Whoever lists
 * documents compares the blob with the file's current one, so a mark on text that has
 * since moved reads as "changed since you read it" and nobody has to remember to untick.
 *
 * The marks live in `docread.json` beside the daemon's other state, not on a bead:
 * `/api/comment` flags the bead and sends an agent to answer, which a tick must never do.
 *
 * The file is `{ [workspace]: { [file]: { blob, ref, at } } }`, rewritten whole.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './atomic.js';
import { CONFIG_DIR } from './config.js';

const FILE = path.join(CONFIG_DIR, 'docread.json');

/**
 * The whole store. A missing file is an empty store; anything else that goes wrong
 * (EACCES, EMFILE, a hand edit that broke the JSON, JSON that is not an object) throws.
 * setMark rewrites the file whole, so answering `{}` here would turn one bad read into
 * every workspace's marks lost, and marks keep no history to recover them from.
 */
function readAll() {
  let text;
  try {
    text = fs.readFileSync(FILE, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return {};
    throw err;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${FILE} is not valid JSON, so no mark was written: ${err.message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${FILE} does not hold an object, so no mark was written`);
  }
  return raw;
}

/**
 * Every mark in one workspace, `{ [file]: { blob, ref, at } }`. Reading only, so a store
 * that cannot be read answers nothing marked rather than failing the list; the next
 * setMark is what refuses, before it can overwrite the file.
 */
export function marksFor(workspace) {
  let all;
  try {
    all = readAll();
  } catch {
    return {};
  }
  const ws = all[String(workspace)];
  return ws && typeof ws === 'object' ? ws : {};
}

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

/**
 * Set or clear one mark, and answer the workspace's marks as they now stand.
 *
 * `read: false` clears it. A blob, when given, must be a git object name; an empty one is
 * allowed, because a mark carried over from the old per-phone ticks has no version.
 */
export function setMark(workspace, { file, blob = '', ref = '', read = true } = {}, now = new Date()) {
  const f = String(file || '');
  if (!f || f.length > 2048 || !path.isAbsolute(f)) throw bad('file must be an absolute path');
  const b = String(blob || '').toLowerCase();
  if (b && !/^[0-9a-f]{40,64}$/.test(b)) throw bad('blob must be a git object name');
  const r = String(ref || '');
  if (r.length > 200) throw bad('ref is too long');

  const all = readAll();
  const ws = { ...(all[String(workspace)] || {}) };
  if (read === false) delete ws[f];
  else ws[f] = { blob: b, ref: r, at: now.toISOString() };
  all[String(workspace)] = ws;
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  writeJsonAtomic(FILE, all);
  return ws;
}
