/**
 * One card for the beads the advocate has stopped opening windows on — bc-ip8t0.14.
 *
 * `maxAttemptsPerBead` retires a bead after two windows end without delivering. Before
 * this, retiring was silent. The tick note gained a suffix and the console a pill, both
 * of them read only when somebody is looking at the advocate. `lib/attemptaudit.js` once
 * found 64 beads at the cap, 36 of them live work, about a third of the ready queue, and
 * nothing had told anyone.
 *
 * So a retired bead now reaches the inbox, and it reaches it **batched**: one `human` card
 * per workspace, listing every bead at the cap with why its last attempt ended
 * (lib/attemptoutcome.js). It is amended in place as beads join or leave the list, and it
 * closes itself when the list is empty. It never makes one card per bead, because a bad
 * night can retire twenty.
 *
 * ## The answer
 *
 * Two options. **Re-arm them** clears the attempt count on every bead the card lists, so
 * the advocate opens a window on each again, on the escalated model (`escalateForAttempt`,
 * lib/complexity.js). The server's ordinary answer path writes the response as a comment
 * and closes the card. The next tick sees the card closed, finds `REARM_TOKEN` in its
 * comments and does the re-arm. **Leave them** closes the card with nothing re-armed, and
 * those beads are not put on a card again unless they are re-armed some other way and
 * retire again.
 *
 * ## What is kept
 *
 * One record per advocate, persisted with the rest of its state: `{ id, ids, shown }`.
 * `id` is the open card, `ids` the beads it lists, and `shown` the beads already put in
 * front of somebody. The tracker cannot answer these questions cheaply: the tick's own
 * export carries no descriptions and no close times, and a card listing a bead is only
 * readable from its body.
 *
 * Everything effectful arrives as an argument, for lib/stalled.js's reason.
 */
export const RETIRED_LABEL = 'attempt-cap';
export const HUMAN_LABEL = 'human';
export const CARD_LABEL = 'card';
/** The phrase in the re-arm response that the advocate looks for in the card's comments. */
export const REARM_TOKEN = 'Re-arm every bead on this card';

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export const retiredTitle = (workspace, n) =>
  `${n} bead${n === 1 ? '' : 's'} in ${workspace} stopped at the attempt cap — no window will open on ${n === 1 ? 'it' : 'them'} again`;

/**
 * The card's body. `rows` is `[{ id, title, attempts, claimed, outcome }]`, where
 * `outcome` is the bead's last recorded attempt outcome or null.
 */
export function retiredBody({ workspace, cap, rows = [] }) {
  const lines = [
    `The ${workspace} advocate opened ${cap} window${cap === 1 ? '' : 's'} on each bead below, and none of them delivered, ` +
      `closed the bead or asked a question. \`maxAttemptsPerBead\` is ${cap}, so nothing will open another window on these ` +
      'unless you say so.',
    '',
  ];
  for (const r of rows) {
    const o = r.outcome;
    const why = o ? ` — last ended \`${o.reason}\`${o.detail || o.lastWords ? `: ${clip(o.detail || o.lastWords, 180)}` : ''}` : '';
    lines.push(`- **${r.id}** ${clip(r.title, 90)} (${r.attempts} attempt${r.attempts === 1 ? '' : 's'}${r.claimed ? ', still claimed' : ''})${why}`);
  }
  lines.push(
    '',
    'Re-arming clears their attempt counts. The next window on each runs on a stronger model at a higher effort, and is told ' +
      'why the last one ended. If a bead keeps failing the same way, it needs a person to look at it, not a third window.',
    '',
    '```decision',
    `question: Re-arm the ${rows.length} bead${rows.length === 1 ? '' : 's'} stopped at the attempt cap?`,
    'options:',
    '  - id: rearm',
    '    label: Re-arm them',
    '    hint: Clears their attempt counts; the next window on each is escalated',
    `    response: "${REARM_TOKEN} so the advocate opens a window on each again."`,
    '    recommended: true',
    '  - id: leave',
    '    label: Leave them retired',
    '    hint: Nothing re-opens them; I will look at them myself',
    '    response: "Leave these beads retired; I will look at them myself."',
    '```'
  );
  return lines.join('\n');
}

export function retiredIssue(spec) {
  return {
    title: retiredTitle(spec.workspace, spec.rows.length),
    type: 'task',
    priority: 2,
    body: retiredBody(spec),
    // No `unendorsed`, for lib/stalled.js's reason: this is the daemon reporting on itself.
    labels: [RETIRED_LABEL, HUMAN_LABEL, CARD_LABEL],
  };
}

/** Did a card's comments choose re-arm? */
export const choseRearm = (comments = []) =>
  (comments || []).some((c) => String(c?.text ?? c?.body ?? c?.comment ?? '').includes(REARM_TOKEN));

const sameSet = (x, y) => x.length === y.length && x.every((v) => y.includes(v));

/**
 * One workspace, one tick. Returns `{ act, record, id }`, where `record` is the new
 * persisted record and `act` is one of `none`, `unknown`, `file`, `update`, `close`,
 * `answered`, `hold`.
 *
 * - `retired` — `[{ id, title, attempts, claimed }]`, the advocate's `givenUp` list.
 * - `record` — the persisted `{ id, ids, shown }`, or null.
 * - `status(id)` — the card's status from the tracker, or null when it cannot be read.
 * - `outcomeOf(beadId)` — the bead's last attempt outcome, or null.
 * - `file(issue)`, `update(id, fields)`, `close(id, reason)`, `comments(id)` — the tracker.
 * - `rearm(ids)` — clear the attempt counts on these beads.
 */
export async function sweepRetired(
  { workspace, cap, retired = [], record = null },
  { status, outcomeOf = () => null, file, update, close, comments, rearm, log = () => {} }
) {
  const rec = { id: record?.id || null, ids: [...(record?.ids || [])], shown: { ...(record?.shown || {}) } };
  const now = new Map(retired.map((r) => [r.id, r]));
  // A bead that is no longer at the cap leaves `shown`, so if it is re-armed by any route
  // and then retires again, it reaches a card again.
  for (const id of Object.keys(rec.shown)) if (!now.has(id)) delete rec.shown[id];

  if (rec.id) {
    const st = await Promise.resolve(status(rec.id)).catch(() => null);
    if (st === null || st === undefined) return { act: 'unknown', record: rec, id: rec.id };
    if (st === 'closed') {
      // Answered, or closed by hand. Either way it is done; read the answer once.
      const said = await Promise.resolve(comments(rec.id)).catch(() => []);
      const ids = rec.ids.filter((id) => now.has(id));
      if (choseRearm(said) && ids.length) {
        await rearm(ids);
        for (const id of ids) delete rec.shown[id];
        log(`re-armed ${ids.length} bead(s) from ${rec.id}: ${ids.join(', ')}`);
      }
      return { act: 'answered', record: { id: null, ids: [], shown: rec.shown }, id: rec.id };
    }
  }

  const fresh = retired.filter((r) => !(r.id in rec.shown)).map((r) => r.id);
  const listed = [...rec.ids.filter((id) => now.has(id)), ...fresh.filter((id) => !rec.ids.includes(id))];
  const rows = listed.map((id) => ({ ...now.get(id), outcome: outcomeOf(id) }));

  if (rec.id) {
    if (!listed.length) {
      await close(rec.id, `Nothing in ${workspace} is at the attempt cap any more, so there is nothing left to decide.`);
      log(`closed ${rec.id}: no bead is at the attempt cap now`);
      return { act: 'close', record: { id: null, ids: [], shown: rec.shown }, id: rec.id };
    }
    if (sameSet(listed, rec.ids)) return { act: 'hold', record: rec, id: rec.id };
    await update(rec.id, { title: retiredTitle(workspace, rows.length), description: retiredBody({ workspace, cap, rows }) });
    for (const id of listed) rec.shown[id] = now.get(id).attempts;
    log(`updated ${rec.id}: ${listed.length} bead(s) at the attempt cap`);
    return { act: 'update', record: { ...rec, ids: listed }, id: rec.id };
  }

  if (!fresh.length) return { act: 'none', record: rec, id: null };
  const id = await file(retiredIssue({ workspace, cap, rows }));
  for (const b of listed) rec.shown[b] = now.get(b).attempts;
  log(`filed ${id}: ${listed.length} bead(s) at the attempt cap`);
  return { act: 'file', record: { id, ids: listed, shown: rec.shown }, id };
}
