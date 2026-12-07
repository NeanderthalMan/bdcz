/* Answer the next card without waiting for the last one to be written.
 *
 * submit() in app.js has been optimistic since the flight landed: it takes the card
 * out of the list and repaints *before* the write goes out, so the list is already
 * one card shorter by the time `bd` hears about it. What still blocked the thumb was
 * everything downstream — every caller awaited submit(), and submit() awaited the
 * write and then the flight's absorb. Answer four cards in a row and that is four
 * sequential round trips against a tracker that can spend seconds retrying the Dolt
 * lock, with the second tap unable to start until the first one is on the record.
 *
 * So the write moves off the tap and onto here. The tap enqueues and returns; this
 * drains one job at a time in the order they were tapped; the list, the composer and
 * the next card stay live throughout.
 *
 * **Why this is not public/sendqueue.js**, which is the same shape one screen over:
 * that queue exists to *join*. Two things said to an agent mid-turn are concatenated
 * and delivered as one turn, because two `claude -p` runs back to back would answer
 * the first without knowing the second exists. Submits are the opposite — each entry
 * is its own write against its own bead, and joining two of them would be answering
 * one question with another question's words. The failure modes differ the same way:
 * a refused message goes back into a composer, a refused submit hands a whole card
 * back to the list. One file each rather than a mode flag, because almost nothing but
 * "run them in order" is actually shared.
 *
 * Three rules it holds:
 *
 *   - **Serial, on the wire.** `bd` is a single Dolt writer; two writes in the air at
 *     once buy nothing and cost lock contention. What is parallel is the *thumb* and
 *     the writes, not the writes and each other.
 *   - **Order is tap order.** A queue that reordered would file the answers in a
 *     sequence you never chose, and the beads created by one answer can be what the
 *     next one is about.
 *   - **A job owns its own outcome.** `run()` is expected to handle its own failure —
 *     in app.js that means flying the beads home and giving the card back — so a
 *     throw here is caught and the queue simply moves on. It must never stop the
 *     drain, or one refused write would strand every answer tapped behind it.
 *
 * What is deliberately *not* here is a retry. sendqueue retries because a 409 from a
 * mid-turn console is a blip that clears on its own; a refused submit is usually the
 * tracker saying no on purpose (a close gate, a bead that moved), and re-sending it
 * would be re-asking a question already answered. Nothing is lost by not retrying:
 * the card comes back with the draft in it, marked, and the retry is your tap.
 *
 * **What it does keep is the write itself, on the phone, until the daemon answers**
 * (bc-ip8t0.11). The queue used to live in this page and nowhere else, and the only
 * guard was `beforeunload` — which a mobile browser reaping a backgrounded tab does not
 * fire. So a job added with a *record* (the route and the body it will POST) has that
 * record written to localStorage the moment it is tapped and removed the moment its
 * write settles, either way. Whatever is still there on the next load was accepted and
 * never acknowledged, and `restore()` puts it back on the queue to be sent again.
 *
 * A replay cannot double-post, because the page cannot tell a write that never left
 * from one that landed while the tab was dying. Every record carries a nonce minted on
 * the tap; the job sends it as `x-beadcause-once`, the replay sends the same one, and
 * the daemon answers a nonce it has already seen from its first copy without writing
 * anything (lib/submitonce.js). The same nonce makes two tabs replaying the same record
 * harmless.
 *
 * Storage is a convenience here, never a requirement: a private window, a full quota
 * or a browser with storage switched off throws on access, every touch is guarded,
 * and the queue then behaves exactly as it did before — in memory, behind the unload
 * sheet.
 */
(() => {
  'use strict';

  let counter = 0;

  /** Where the owed writes live between loads. One list for the whole origin. */
  const STORE_KEY = 'beadcause.submits';
  /**
   * A record older than this is dropped rather than replayed. The daemon remembers a
   * nonce for the same week (lib/submitonce.js), so past it a replay could no longer
   * be recognised as one — and an answer a week stale is better given again by hand,
   * from its draft, than posted blind.
   */
  const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

  /** Unguessable enough to be one write's name, and nothing more. */
  function mint() {
    try {
      const a = new Uint8Array(12);
      window.crypto.getRandomValues(a);
      return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
    }
  }

  /**
   * The phone's storage, or nothing. Reading `window.localStorage` itself throws in
   * some private modes, which is why this is a function and not a constant.
   */
  function defaultStorage() {
    try {
      return window.localStorage || null;
    } catch {
      return null;
    }
  }

  /**
   * The persisted half. Read-modify-write on every change rather than a copy held in
   * memory, so two tabs on one phone do not overwrite each other's records.
   */
  function shelf(storage, now) {
    const read = () => {
      if (!storage) return [];
      try {
        const list = JSON.parse(storage.getItem(STORE_KEY) || '[]');
        return Array.isArray(list) ? list.filter((r) => r && typeof r.once === 'string' && typeof r.path === 'string') : [];
      } catch {
        return [];
      }
    };
    const write = (list) => {
      if (!storage) return false;
      try {
        if (list.length) storage.setItem(STORE_KEY, JSON.stringify(list));
        else storage.removeItem(STORE_KEY);
        return true;
      } catch {
        return false;
      }
    };
    return {
      /** Everything owed and young enough to replay, oldest first. Expired ones go. */
      all() {
        const list = read();
        const fresh = list.filter((r) => !(now() - (r.at || 0) > MAX_AGE_MS));
        if (fresh.length !== list.length) write(fresh);
        return fresh;
      },
      put(record) {
        const list = read().filter((r) => r.once !== record.once);
        list.push(record);
        return write(list);
      },
      drop(once) {
        const list = read();
        const kept = list.filter((r) => r.once !== once);
        if (kept.length !== list.length) write(kept);
      },
    };
  }

  /**
   * One queue for the whole inbox.
   *
   * `add(key, run, record)` puts a job on the end and returns its ref. `run(once)` sends
   * for real and is awaited; whether it resolves or throws, the next one starts. `once`
   * is the job's nonce, for the caller to send as `x-beadcause-once`. `record`, when
   * given, is what a later load needs to send the same write again — `{ path, body }`
   * plus anything the caller wants back — and is what gets persisted.
   *
   * `onChange` is called with the queue every time it moves — including with an empty
   * list, so a caller can drop its pending marker without tracking that itself — and
   * each item says whether it is merely waiting, actually on the wire, or carried over
   * from an earlier load.
   *
   * `paused: true` holds the drain until `resume()`: the page restores its owed writes
   * before it knows whether the daemon will have it, and sends them once a first load
   * has said it will.
   */
  function create({ onChange = () => {}, storage = defaultStorage(), paused = false, now = () => Date.now() } = {}) {
    /** Tapped and not yet started, oldest first. */
    const pending = [];
    /** The one job whose write is actually out. */
    let active = null;
    let held = Boolean(paused);
    const kept = shelf(storage, now);

    const item = (e, sending) => ({ ref: e.ref, key: e.key, sending, replay: Boolean(e.replay) });
    const list = () => [...(active ? [item(active, true)] : []), ...pending.map((e) => item(e, false))];
    const announce = () => onChange(list());

    function enqueue(entry) {
      pending.push(entry);
      announce();
      // Not awaited: the whole point is that the tap returns before this does.
      pump();
      return entry.ref;
    }

    function add(key, run, record = null) {
      const once = mint();
      const entry = { ref: `s${++counter}`, key, run, once };
      // Written before the job can start, so there is no instant in which the write is
      // out and the phone holds no copy of it.
      if (record) kept.put({ ...record, key, once, at: now() });
      return enqueue(entry);
    }

    /**
     * Put back whatever an earlier load accepted and never heard about.
     *
     * `makeRun(record)` builds the job for one record — the caller knows how to send it
     * and what to do with the answer. Records already on this queue (a second call, or
     * a record this load wrote itself) are skipped. Returns the records restored.
     */
    function restore(makeRun) {
      const mine = new Set([...pending, ...(active ? [active] : [])].map((e) => e.once));
      const owed = kept.all().filter((r) => !mine.has(r.once));
      for (const r of owed) {
        const run = makeRun(r);
        if (typeof run !== 'function') {
          kept.drop(r.once);
          continue;
        }
        pending.push({ ref: `s${++counter}`, key: r.key, run, once: r.once, replay: true });
      }
      if (owed.length) {
        announce();
        pump();
      }
      return owed;
    }

    async function pump() {
      // One drain at a time. A second call while one is running is a no-op, because
      // the loop below will reach whatever it just pushed.
      if (active || held) return;
      while (pending.length && !held) {
        active = pending.shift();
        announce();
        let keep = false;
        try {
          await active.run(active.once);
        } catch (err) {
          // The job said what went wrong to whoever it belongs to. Swallowed here on
          // purpose: see the note above about one refusal stranding the queue. The one
          // thing a job can ask of it is `keep` — "the daemon never heard this, hold the
          // copy for the next load" — which a replay says when it could not reach the
          // daemon at all, since that is no answer and dropping the copy would lose it.
          keep = Boolean(err && err.keep);
        }
        // Settled, so the daemon has answered or the job has handed the card back with
        // its draft — either way this copy has done its work. A tab killed *before*
        // this line is the case the copy exists for.
        if (!keep) kept.drop(active.once);
        active = null;
        announce();
      }
    }

    /**
     * Everything tapped and not yet written — the one on the wire included.
     *
     * That inclusion is the whole reason this is not `pending.length`: the guard that
     * asks the phone not to close mid-drain has to count the write that is out, which
     * is precisely the one that would be lost.
     */
    const size = () => pending.length + (active ? 1 : 0);

    return {
      add,
      restore,
      list,
      size,
      /** Start draining a queue created `paused`. */
      resume() {
        held = false;
        pump();
      },
      /** What is on the phone right now, restored or not. For a page that boots before it can send. */
      stored: () => kept.all(),
      /** True while a write is genuinely out, as opposed to merely queued behind one. */
      sending: () => Boolean(active),
      /** Is this card's write still owed? For a caller that wants to say so on the card. */
      has: (key) => (active && active.key === key) || pending.some((e) => e.key === key),
    };
  }

  window.beadcause = window.beadcause || {};
  window.beadcause.submitQueue = { create, STORE_KEY, MAX_AGE_MS };
})();
