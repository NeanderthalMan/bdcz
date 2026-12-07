/**
 * Why something was rejected — one short fixed list (bc-ip8t0.12).
 *
 * Before this, every "no" in the app carried at most a sentence: an optional box on
 * closing a pull request, a required one on a demo decline, a comment on a plan. The
 * sentence is worth having and stays, but nothing can count sentences. So rework could not
 * be counted by cause, and the next attempt at a bead was told only to read the comments.
 *
 * Now every rejection — declining a plan, declining a held bead, closing a pull request
 * unmerged, declining a delivery, requesting changes on one, declining a demo — records
 * one of these, plus the optional sentence:
 *
 *   - It goes on the bead as the label `rejected:<id>`, which `bd list --label
 *     rejected:scope` counts. A label rather than a field because labels are the one
 *     structured thing every bead already has, every query already filters on, and the
 *     advocate's queue row already carries into the worker's brief.
 *   - It goes into that brief (`rejectedBrief`), so the next session is told *what kind*
 *     of wrong the last attempt was, not only that there are comments.
 *
 * **Keep it short.** It is a row of chips on a phone; a list long enough to need
 * scrolling is a list nobody reads before tapping the first one. Five was the starting
 * point the bead suggested, and the bar for a sixth is that rejections are being filed
 * under the wrong one of these five.
 *
 * The browser has its own copy in public/reasons.js — the inbox and the DemoMode page are
 * classic scripts and cannot import this — and test/rejectreasons.mjs holds the two to
 * the same ids in the same order.
 */

/** The list, in the order the chips are drawn. `id` is what is stored; `label` is shown. */
export const REJECT_REASONS = Object.freeze([
  Object.freeze({ id: 'scope', label: 'Scope', brief: 'it did more or less than the bead asked' }),
  Object.freeze({ id: 'approach', label: 'Wrong approach', brief: 'the approach itself was wrong, not the details' }),
  Object.freeze({ id: 'quality', label: 'Quality', brief: 'the approach was right but the work was not good enough' }),
  Object.freeze({ id: 'duplicate', label: 'Duplicate', brief: 'it repeated work that already exists or is under way' }),
  Object.freeze({ id: 'stale', label: 'Stale', brief: 'it was overtaken — the code or the need moved on' }),
]);

/** The label prefix. `rejected:approach` and so on. */
export const REJECTED_PREFIX = 'rejected:';

const BY_ID = new Map(REJECT_REASONS.map((r) => [r.id, r]));

/**
 * A reason id as sent by a client, checked against the list.
 *
 * `{ code: null }` for nothing sent — older phones and ntfy action buttons send no code,
 * and a rejection is not refused for it; `{ error }` for something sent that is not on the
 * list, because a typo stored as a label is a cause nobody will ever count.
 */
export function readReasonCode(raw) {
  if (raw === undefined || raw === null || raw === '') return { code: null };
  const code = String(raw).trim().toLowerCase();
  if (BY_ID.has(code)) return { code };
  return { error: `reasonCode must be one of ${REJECT_REASONS.map((r) => r.id).join(', ')}` };
}

/** The label for a reason id, or null for none. */
export const reasonLabel = (code) => (code && BY_ID.has(code) ? `${REJECTED_PREFIX}${code}` : null);

/** The shown name for an id — "Wrong approach" — or the id itself when it is not one of ours. */
export const reasonName = (code) => BY_ID.get(code)?.label || String(code || '');

/** A reason and its sentence as one line, for a comment: "Wrong approach — use the queue". */
export function reasonLine(code, text = '') {
  const t = String(text || '').trim();
  if (!code || !BY_ID.has(code)) return t;
  return t ? `${reasonName(code)} — ${t}` : reasonName(code);
}

/**
 * The reason carried inside an answer's text, on the delivery wire.
 *
 * A delivery card's answer is a response string and nothing else (lib/delivery.js —
 * `CHANGES:` and `DECLINE:` are the protocol), and it may sit in the send queue or come
 * from an ntfy button. So the reason rides in the string too, as a bracketed id straight
 * after the marker: `DECLINE: [approach] use the merge queue`. `withReason` writes it and
 * `splitReason` reads it back off the note; anything that is not one of our ids stays in
 * the note untouched, so a sentence that happens to start with brackets is not eaten.
 */
export const withReason = (code, note = '') => (code && BY_ID.has(code) ? `[${code}]${note ? ` ${note}` : ''}` : String(note || ''));

export function splitReason(note) {
  const text = String(note || '');
  const m = text.match(/^\s*\[([a-z-]+)\]\s*/);
  if (!m || !BY_ID.has(m[1])) return { code: null, note: text.trim() };
  return { code: m[1], note: text.slice(m[0].length).trim() };
}

/** Every reason a bead's labels record, in list order. */
export function reasonsOn(labels) {
  const have = new Set((Array.isArray(labels) ? labels : []).map(String));
  return REJECT_REASONS.filter((r) => have.has(`${REJECTED_PREFIX}${r.id}`));
}

/**
 * Put the label on each bead named. Best effort and per bead, like every other
 * bookkeeping write that follows an act which already happened: the pull request is
 * closed whether or not the label lands, so a failure is a warning, never a refusal.
 * Returns the sentences for the ones that failed.
 */
export async function labelRejected(bd, ws, ids, code) {
  const label = reasonLabel(code);
  const failed = [];
  if (!label) return failed;
  for (const id of new Set((ids || []).filter(Boolean))) {
    try {
      await bd.addLabel(ws, id, label);
    } catch (err) {
      failed.push(`could not label ${id} ${label} — ${String(err?.message || err).split('\n')[0]}`);
    }
  }
  return failed;
}

/**
 * The section of a worker's brief that says what the last rejections were for.
 *
 * Empty for a bead with no `rejected:` label, so the brief of every bead nobody has
 * rejected does not shift by a character. Where there is one, it names the cause and
 * what that cause asks of this attempt, and points at the comment that carries the
 * sentence — the label holds the kind of wrong, the thread holds the particulars.
 */
export function rejectedBrief(labels, { owner = 'the owner' } = {}) {
  const found = reasonsOn(labels);
  if (!found.length) return '';
  const lines = found.map((r) => `- **${r.label}** — ${r.brief}.`);
  return `
**Earlier work on this bead was rejected by ${owner}, and said why.** Recorded as \`${REJECTED_PREFIX}\`
labels — the cause, not the particulars:

${lines.join('\n')}

The particulars are in the comment that rejection left on this bead (headed "This approach was
declined", "Changes requested" or "Declined", or on the closed pull request). Read it before you
plan, and do not repeat the kind of mistake named above.
`;
}
