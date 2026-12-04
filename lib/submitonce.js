/**
 * An inbox write that arrives twice is written once — bc-ip8t0.11.
 *
 * public/submitqueue.js keeps every answer the page has accepted and the daemon has
 * not yet acknowledged in the phone's own storage, and replays what is left on the next
 * load. That is what makes a reaped tab survivable, and it is also what makes a double
 * post possible: the tab can die with the write *on the wire*, after the daemon has
 * started it and before the page heard back. The page cannot tell "never arrived" from
 * "arrived, answer lost", so it sends again — and this is where the second copy stops.
 *
 * Every queued write carries a nonce in `x-beadcause-once`, minted when the answer was
 * tapped and stored with it, so the replay carries the same one. The first request with
 * a nonce runs; any later one with the same nonce gets the first one's response back,
 * marked `replayed: true`, and writes nothing. A replay that lands while the first is
 * still running waits for it rather than racing it — that is the reload-mid-write case,
 * where `bd` is still holding the Dolt lock for the original.
 *
 * **Whatever the first response was is what the second gets**, refusals included. The
 * page never saw it; handing it the truth is better than running a write again that may
 * already have half-happened (a tracker stopped mid-write is exactly the `unsure` case).
 *
 * **Kept on disk, for a week** — as long as the page keeps a record to replay (MAX_AGE_MS
 * in public/submitqueue.js). Memory alone would not do: a replay comes from a phone
 * reopened seconds to days after the original, and this daemon restarts on every merge,
 * so "the daemon was restarted in between" is the ordinary case rather than the edge.
 * Only finished responses are written — one small file rewritten per queued answer, next
 * to a `bd` write that takes a second or more. A file that cannot be read starts the
 * memory empty rather than stopping the daemon.
 */

import fs from 'node:fs';

import { writeJsonAtomic } from './atomic.js';

export const ONCE_HEADER = 'x-beadcause-once';

/**
 * The routes the phone's queues write through. Nothing else sends the header: the inbox's
 * submit queue uses the first three, and the chat composer's send queue (bc-ip8t0.64)
 * the last.
 */
export const ONCE_ROUTES = new Set(['/api/respond', '/api/dismiss', '/api/comment', '/api/console/message']);

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX = 500;
/** A nonce is the page's own minting; anything longer or stranger is not one of ours. */
const SHAPE = /^[A-Za-z0-9_-]{8,80}$/;

/**
 * One memory per daemon, kept in `file` when one is given. `now` is for the tests.
 */
export function createOnce({ file = null, ttlMs = TTL_MS, max = MAX, now = () => Date.now() } = {}) {
  /** nonce → { at, done: Promise<{ status, headers, body }>, result? } */
  const seen = new Map();

  if (file) {
    try {
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [nonce, v] of Object.entries(stored || {})) {
        if (v && typeof v.at === 'number' && v.result && typeof v.result.status === 'number') {
          seen.set(nonce, { at: v.at, done: Promise.resolve(v.result), result: v.result });
        }
      }
    } catch {
      // Absent on a first run, and unreadable is no reason to refuse answers: the cost
      // is that a replay of something written before this boot runs again.
    }
  }

  const save = () => {
    if (!file) return;
    const out = {};
    for (const [nonce, v] of seen) if (v.result) out[nonce] = { at: v.at, result: v.result };
    try {
      writeJsonAtomic(file, out);
    } catch (err) {
      console.error(`[beadcause] could not keep the replay memory: ${err.message}`);
    }
  };

  const prune = () => {
    const cutoff = now() - ttlMs;
    for (const [k, v] of seen) {
      // Insertion order is age order, so the first one young enough ends the sweep.
      if (v.at >= cutoff && seen.size <= max) break;
      seen.delete(k);
    }
  };

  /**
   * Before the route runs. Returns true when this request has been answered from memory
   * and the route must not run; false when it is the first and the route should go on —
   * in which case its response is captured on the way out for whoever comes second.
   */
  async function guard(req, res) {
    const nonce = req.headers[ONCE_HEADER];
    if (!nonce || !SHAPE.test(String(nonce))) return false;
    prune();
    const prior = seen.get(nonce);
    if (prior) {
      const first = await prior.done;
      let body = first.body;
      try {
        const parsed = JSON.parse(first.body);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          body = JSON.stringify({ ...parsed, replayed: true });
        }
      } catch {
        // Not JSON: hand it back exactly as it was.
      }
      const buf = Buffer.from(body);
      res.writeHead(first.status, { ...first.headers, 'content-length': buf.length });
      res.end(buf);
      return true;
    }

    let resolve;
    const done = new Promise((r) => (resolve = r));
    const entry = { at: now(), done };
    seen.set(nonce, entry);
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      entry.result = result;
      resolve(result);
      save();
    };

    // Captured off the response itself rather than threaded through every route: the
    // three routes return through `json()` on a dozen paths between them, and an
    // exception that falls through to the catch-all is a response too.
    let headers = {};
    const writeHead = res.writeHead.bind(res);
    const end = res.end.bind(res);
    res.writeHead = (code, ...rest) => {
      const h = rest.find((x) => x && typeof x === 'object');
      if (h) headers = { ...h };
      return writeHead(code, ...rest);
    };
    res.end = (chunk, ...rest) => {
      const text = chunk == null || typeof chunk === 'function' ? '' : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      delete headers['content-length'];
      settle({ status: res.statusCode, headers, body: text });
      return end(chunk, ...rest);
    };
    // Nothing settles on the socket closing. A phone reaped mid-write drops its end of
    // the connection, but the route carries on and still reaches `res.end` — and that
    // outcome, not "cut off", is what the replay waiting here needs to be told.
    return false;
  }

  return { guard, size: () => seen.size };
}
