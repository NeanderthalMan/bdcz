/**
 * The inbox sweep's server half — bc-ip8t0.8.
 *
 * The inbox had become a backlog: 81 cards on 2026-11-29, forty of them a month to three
 * months old, and 44 with no `decision` block to tap. The sweep is a view over the stale
 * ones (public/inboxsweep.js) with three ways to end a card that the ordinary card did not
 * offer in one tap: defer it to a date, close it with a reason, or send it back to an agent
 * because there was nothing to tap in the first place. Answering is not here — that is
 * `/api/respond`, unchanged, called once per card.
 *
 * What lives here is what the route and `withoutDismissed` need and a test can drive
 * without a server: what counts as a date to defer to, when a dated deferral is due, and
 * the two sentences written on the thread.
 */

/** `YYYY-MM-DD` for a Date, in local time — the day the person tapping means. */
export function dayOf(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * The date a deferral may be recorded with, or null.
 *
 * Only a calendar day, and only one after today. A past or present date would be a
 * deferral that ends on the next sweep — the card blinks off and straight back — and
 * that is a refusal the caller should hear, not a write it should get.
 */
export function deferDate(raw, now = new Date()) {
  const s = String(raw ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // `new Date(2026, 1, 31)` is March 3rd: a day that does not exist does not round-trip.
  if (dayOf(d) !== s) return null;
  return s > dayOf(now) ? s : null;
}

/** Has a dated deferral reached its day? False for every record without one. */
export function dueBack(rec, now = new Date()) {
  const until = rec && typeof rec.until === 'string' ? rec.until : '';
  return Boolean(until) && dayOf(now) >= until;
}

/** What closing from the sweep writes on the thread. The reason is required. */
export function closeNote(reason) {
  const why = String(reason ?? '').trim();
  return why ? `Closed from the inbox sweep: ${why}` : '';
}

/**
 * What "send it back for shaping" writes on the thread, addressed to whichever agent the
 * hand-back puts on it.
 *
 * The card reached the inbox with no options to tap, so the only thing the person could
 * do from a phone was type. The hand-back takes the `human` label off and reopens the bead
 * (`bd.commission`), which makes it ready work — and the session that picks it up reads
 * the thread first, so this is its brief. The one thing it must not do is the bead's work:
 * it is being asked to rewrite the *question*, through the command that writes a block
 * where the card will read it (bin/b7e-recard), and put the label back.
 */
export function shapeNote(ws, id, extra = '') {
  const more = String(extra ?? '').trim();
  return [
    'Sent back from the inbox sweep for shaping: this card has nothing to tap.',
    '',
    `Do not start the work. Re-ask the question with \`b7e-recard -w ${ws} -b ${id} --reason "shaping from the inbox sweep"\`,` +
      ' ending in a ```decision block with two to four options, exactly one marked `recommended: true`,' +
      ' each with a full-sentence `response` — then `bd label add ' +
      `${id} human\` so it comes back to the inbox. If the question no longer needs asking, say so in a comment and close it.`,
    ...(more ? ['', more] : []),
  ].join('\n');
}

/** The actions `/api/sweep` takes. Defer is `/api/dismiss` with `until`. */
export const SWEEP_ACTIONS = new Set(['close', 'shape']);
