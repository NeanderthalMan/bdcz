/**
 * A bead with no definition of done — held if it is new, drafted one if it is not.
 *
 * bc-ip8t0.4 measured it: half the open beads in the bc- tracker had empty
 * `acceptance_criteria`, nearly all of them filed by hand or by an advocate, and a worker
 * with no stated definition of done decides for itself what done means. Adam's ruling on
 * that bead (2026-11-29, `new-only-plus-bdcz`, built under bc-ip8t0.74) is what this file
 * is:
 *
 * > Hold only beads created after the deploy. Existing beads keep dispatching, and get
 * > drafted-acceptance cards at most 5 a day, batched into one card. Have /bdcz propose an
 * > acceptance line when it files. Exempt epics, ship beads and handoffs.
 *
 * Three halves, and only the first is a hold:
 *
 * 1. **The hold** — `heldForAcceptance`, read by `withoutAcceptance` in lib/advocate.js.
 *    A bead *created after the hold began* in its workspace, with no acceptance and no
 *    exemption, gets no window, and the Work page says why (`heldByAcceptance`). A bead
 *    created before keeps dispatching exactly as it did. "After the deploy" is a stamp
 *    this file writes the first time it is asked about a workspace (`holdSince`), so it
 *    is the moment this code first ran there and not a date somebody had to guess at
 *    authoring time — and a workspace added next month starts its own clock rather than
 *    finding every bead it already had held.
 * 2. **The drafts** — `pickForDrafting` and `draftAcceptance`. Once a day, at most
 *    `DRAFTS_PER_CARD` beads without acceptance (held ones first, because they are the
 *    ones waiting) get a drafted acceptance from the cheap model, written from the bead's
 *    own text, and all of them go on **one** card. Never a second card while one is
 *    unanswered: eighty beads must not become eighty cards, and five a day stacked up
 *    unanswered for a week is thirty-five.
 * 3. **The answer** — `applyAnswer`, called from `/api/respond` in lib/server.js before
 *    the card closes. Accept writes the field, which is the whole of what puts a held
 *    bead back in the queue (the hold reads the field and nothing else). Edit is the same
 *    with Adam's words in place of the draft. Decline writes nothing and labels the bead
 *    `acceptance:declined`, so it is not drafted again; a held bead stays held until
 *    somebody writes one by hand, and the Work page says that too.
 *
 * Exempt, because something other than the bead's own field already says what done is:
 * epics (their children), ship beads (the deploy), handoffs (the brief), and merge beads
 * (the merge — they are delivery machinery like ship beads, filed by bin/deliver.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './atomic.js';
import { CONFIG_DIR } from './config.js';
import { isShipBead } from './shipbead.js';
import { MODEL_BY_TIER } from './complexity.js';

/** Put on a bead whose drafted acceptance was declined, so it is not drafted again. */
export const DECLINED_LABEL = 'acceptance:declined';
/** The batched card itself. Alongside `human` and `card`. */
export const DRAFTS_LABEL = 'acceptance-drafts';
/** What the handoff skill files with (skills/handoff/SKILL.md). */
export const HANDOFF_LABEL = 'handoff';
/** What bin/deliver.js puts on a merge bead (lib/mergequeue.js). */
export const MERGE_LABEL = 'merge-queue';

/** The ruling's number: at most five beads a day, batched into one card. */
export const DRAFTS_PER_CARD = 5;
/** And "a day". A card is never filed sooner than this after the last one. */
export const CARD_EVERY_MS = 24 * 60 * 60 * 1000;
/** The cheap model, by the same table every other cheap choice here reads. */
export const DRAFT_MODEL = MODEL_BY_TIER.low;
/** Generous: five beads, one structured answer, no tools. */
export const DRAFT_TIMEOUT_MS = 4 * 60 * 1000;

/** `{ since: { <workspace>: iso }, lastCardAt: { <workspace>: iso } }`. */
export const STATE_PATH = path.join(CONFIG_DIR, 'acceptance-hold.json');

const labelsOf = (row) => (row?.labels || []).map((l) => String(l).trim());
const oneLine = (s) => String(s || '').split('\n')[0];

/** Does this bead say what done is? Either spelling — `bd --json` rows and drafts differ. */
export const hasAcceptance = (row) => String(row?.acceptance_criteria ?? row?.acceptance ?? '').trim().length > 0;

/**
 * Why this bead never needs its own acceptance, or `''`.
 *
 * The four kinds whose definition of done lives somewhere other than their own field.
 */
export function exemptWhy(row) {
  const type = String(row?.issue_type || row?.type || '').toLowerCase();
  if (type === 'epic') return 'an epic — its children say what done is';
  if (isShipBead(row)) return 'a ship bead — the deploy is what done is';
  const labels = labelsOf(row);
  if (labels.includes(HANDOFF_LABEL)) return 'a handoff — its brief says what done is';
  if (labels.includes(MERGE_LABEL)) return 'a merge bead — the merge is what done is';
  return '';
}

/* ------------------------------------------------------------------- state */

export function readState(file = STATE_PATH) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      since: raw && typeof raw.since === 'object' && raw.since ? raw.since : {},
      lastCardAt: raw && typeof raw.lastCardAt === 'object' && raw.lastCardAt ? raw.lastCardAt : {},
    };
  } catch {
    return { since: {}, lastCardAt: {} };
  }
}

function writeState(state, file = STATE_PATH) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, state);
    return true;
  } catch {
    return false;
  }
}

/**
 * When the hold began in this workspace — stamped the first time anything asks.
 *
 * A stamp that cannot be written is still returned for this call: the hold then begins
 * again on the next read, which only ever moves the line *later*, so the failure mode is
 * holding fewer beads, never more.
 */
export function holdSince(workspace, { now = Date.now(), file = STATE_PATH } = {}) {
  const state = readState(file);
  const had = state.since[workspace];
  if (had && Number.isFinite(Date.parse(had))) return had;
  const stamp = new Date(now).toISOString();
  state.since[workspace] = stamp;
  writeState(state, file);
  return stamp;
}

export function lastCardAt(workspace, { file = STATE_PATH } = {}) {
  return readState(file).lastCardAt[workspace] || null;
}

export function markCard(workspace, { now = Date.now(), file = STATE_PATH } = {}) {
  const state = readState(file);
  state.lastCardAt[workspace] = new Date(now).toISOString();
  return writeState(state, file);
}

/* -------------------------------------------------------------------- hold */

/**
 * Is this bead held for want of acceptance? Only a *new* one — created strictly after
 * `since` — with no acceptance and no exemption. A row with no readable `created_at` is
 * not held: a hold that rests on evidence the row does not carry is not one to withhold
 * work over, which is the rule every other filter in lib/advocate.js keeps.
 */
export function heldForAcceptance(row, since) {
  if (!row || hasAcceptance(row) || exemptWhy(row)) return false;
  const created = Date.parse(row.created_at || row.createdAt || '');
  const line = Date.parse(since || '');
  if (!Number.isFinite(created) || !Number.isFinite(line)) return false;
  return created > line;
}

/**
 * The sentence the Work page shows for one held bead — what it waits on and the way out.
 * `card` is the open drafts card, if this bead is on it.
 */
export function holdWhy(row, { card = '' } = {}) {
  const base = 'created after the acceptance hold began, with no acceptance criteria';
  if (card) return `${base} — a drafted acceptance is waiting for you on ${card}`;
  if (labelsOf(row).includes(DECLINED_LABEL)) {
    return `${base} — its drafted acceptance was declined, so it waits until somebody writes one (bd update ${row.id} --acceptance …)`;
  }
  return `${base} — a drafted acceptance goes out on the next daily card, or write one (bd update ${row.id} --acceptance …)`;
}

/* ------------------------------------------------------------------ drafts */

/**
 * Which beads go on the next card: no acceptance, not exempt, not declined before, not on
 * an open card. Held beads first (they are the ones not moving), then by priority, then
 * oldest first. At most `max`.
 */
export function pickForDrafting(rows, { since = '', max = DRAFTS_PER_CARD, onCard = new Set() } = {}) {
  const candidates = (rows || []).filter(
    (r) => r?.id && !hasAcceptance(r) && !exemptWhy(r) && !labelsOf(r).includes(DECLINED_LABEL) && !onCard.has(r.id)
  );
  const rank = (r) => [
    heldForAcceptance(r, since) ? 0 : 1,
    Number.isInteger(r.priority) ? r.priority : 2,
    Date.parse(r.created_at || '') || 0,
  ];
  return candidates
    .map((r) => ({ r, k: rank(r) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2])
    .slice(0, max)
    .map(({ r }) => r);
}

const clip = (s, n) => {
  const t = String(s || '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

export function draftPrompt(rows) {
  const beads = rows
    .map(
      (r) =>
        `### ${r.id} — ${r.title || '(untitled)'}\ntype: ${r.issue_type || 'task'}\n\n${clip(r.description, 2500) || '(no description)'}`
    )
    .join('\n\n');
  return `Each bead below is a piece of work in a tracker with no acceptance criteria — nothing
says what "done" means. Draft acceptance criteria for each, from the bead's own text only.

Rules:
- One to three short, checkable statements, as numbered lines ("1. ...").
- Each says something a reviewer could verify: a behaviour, a command's output, a file
  that exists, a page that shows something.
- Draw only on what the bead already says. Do not add requirements, scope or a plan it
  does not ask for. If the text is thin, state the most literal outcome of its title.
- Plain sentences, no headings, no preamble.

${beads}
`;
}

export function draftSchema(ids) {
  return {
    type: 'object',
    properties: {
      drafts: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'string', enum: ids }, acceptance: { type: 'string' } },
          required: ['id', 'acceptance'],
        },
      },
    },
    required: ['drafts'],
  };
}

/** `Map<id, text>` from the model's answer — unknown ids and empty drafts dropped. */
export function parseDrafts(answer, ids) {
  const out = new Map();
  let parsed = null;
  try {
    parsed = JSON.parse(String(answer || ''));
  } catch {
    const m = String(answer || '').match(/\{[\s\S]*\}/);
    if (m) {
      try {
        parsed = JSON.parse(m[0]);
      } catch {
        parsed = null;
      }
    }
  }
  const wanted = new Set(ids);
  for (const d of parsed?.drafts || []) {
    const id = String(d?.id || '').trim();
    const text = String(d?.acceptance || '').trim();
    if (wanted.has(id) && text && !out.has(id)) out.set(id, text);
  }
  return out;
}

/**
 * One cheap-model run for the whole batch. Returns `[{ id, title, acceptance }]` for the
 * beads it drafted; a bead it said nothing about is simply not on the card.
 */
export async function draftAcceptance(rows, { runImpl, cfg = null, dir = process.cwd(), key = null } = {}) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const answer = await runImpl({
    dir,
    prompt: draftPrompt(rows),
    systemText:
      'You draft acceptance criteria for tracker beads from their own text. You read; you never write. ' +
      'You answer through the structured output and nothing else.',
    jsonSchema: draftSchema(ids),
    timeoutMs: DRAFT_TIMEOUT_MS,
    model: DRAFT_MODEL,
    cfg,
    key,
    meta: { kind: 'acceptance-drafts', beads: ids.length },
    tmpPrefix: 'beadcause-acceptance',
  });
  const drafts = parseDrafts(answer, ids);
  return rows.filter((r) => drafts.has(r.id)).map((r) => ({ id: r.id, title: r.title || r.id, acceptance: drafts.get(r.id) }));
}

/* -------------------------------------------------------------------- card */

const DATA_FENCE = 'acceptance-drafts';
const DATA_RE = new RegExp('```' + DATA_FENCE + '\\n([\\s\\S]*?)\\n```');

export const cardTitle = (drafts) =>
  `Drafted acceptance for ${drafts.length} bead${drafts.length === 1 ? '' : 's'}: accept, edit or decline`;

/**
 * The card: each draft readable, the drafts again as data in `design` (what `applyAnswer`
 * reads, so the answer acts on exactly what was shown), and one decision block.
 */
export function cardBody(drafts, { held = new Set() } = {}) {
  const n = drafts.length;
  const items = drafts
    .map((d, i) => {
      const quoted = d.acceptance
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n');
      return `**${i + 1}. ${d.id}** — ${d.title}${held.has(d.id) ? ' _(held until this has acceptance)_' : ''}\n\n${quoted}`;
    })
    .join('\n\n');
  return `These beads say nothing about what done means, so a worker would decide for itself. Below is a drafted acceptance for each, written by the cheap model from the bead's own text.

${items}

**Accepting** writes the draft into the bead's acceptance field, which puts a held bead back in the queue. **Declining** writes nothing and the bead is not drafted again.

To mix, type one line per bead instead of tapping: \`1 accept\`, \`2 decline\`, or \`3: <your own acceptance>\` to edit. A bead you leave out is drafted again on a later card.

\`\`\`decision
question: Write these ${n} drafted acceptance criteria into their beads?
options:
  - id: accept-all
    label: Accept all ${n}
    hint: Each bead gets its draft as written
    response: "Accept all ${n} drafted acceptance criteria as written."
    recommended: true
  - id: decline-all
    label: Decline all ${n}
    hint: Nothing is written; none of them is drafted again
    response: "Decline all ${n} drafts; write none of them."
\`\`\`
`;
}

export const cardData = (drafts) =>
  '```' + DATA_FENCE + '\n' + JSON.stringify(drafts.map((d) => ({ id: d.id, acceptance: d.acceptance }))) + '\n```';

/** The drafts a card carries, in order, or `[]` for anything that is not one. */
export function draftsOn(card) {
  if (!labelsOf(card).includes(DRAFTS_LABEL)) return [];
  for (const field of [card?.design, card?.notes, card?.description]) {
    const m = String(field || '').match(DATA_RE);
    if (!m) continue;
    try {
      const list = JSON.parse(m[1]);
      return Array.isArray(list) ? list.filter((d) => d && d.id && d.acceptance) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * What an answer asks for, bead by bead: `[{ id, act: 'accept'|'edit'|'decline', text }]`.
 *
 * A tapped option settles the whole card. Typed text is read a line at a time — `N accept`,
 * `N decline`, `N: <text>` (an edit), with N the number on the card or the bead id — and
 * "accept all" / "decline all" typed out mean what the buttons do. A bead no line names is
 * left alone.
 */
export function parseAnswer(response, option, drafts) {
  const all = (act) => drafts.map((d) => ({ id: d.id, act, text: act === 'accept' ? d.acceptance : '' }));
  if (option === 'accept-all') return all('accept');
  if (option === 'decline-all') return all('decline');
  const said = String(response || '').trim();
  if (/^accept(ed)?( all)?(\b|$)/i.test(said) && !/\n/.test(said) && !/^accept\s+\d/i.test(said)) return all('accept');
  if (/^decline(d)?( all)?(\b|$)/i.test(said) && !/\n/.test(said) && !/^decline\s+\d/i.test(said)) return all('decline');

  const byKey = (key) => {
    const k = String(key).trim();
    if (/^\d+$/.test(k)) return drafts[Number(k) - 1] || null;
    return drafts.find((d) => d.id.toLowerCase() === k.toLowerCase()) || null;
  };
  const out = new Map();
  for (const line of said.split('\n')) {
    const m = line.match(/^\s*(?:[-*]\s*)?(\d+|[a-z]{1,5}-[a-z0-9.]+)\s*(?:[:.)\-—]\s*)?(.*)$/i);
    if (!m) continue;
    const d = byKey(m[1]);
    if (!d) continue;
    const rest = m[2].trim();
    if (/^(accept(ed)?|yes|ok)\.?$/i.test(rest)) out.set(d.id, { id: d.id, act: 'accept', text: d.acceptance });
    else if (/^(decline(d)?|no|skip|reject(ed)?)\.?$/i.test(rest)) out.set(d.id, { id: d.id, act: 'decline', text: '' });
    else if (rest) out.set(d.id, { id: d.id, act: 'edit', text: rest.replace(/^edit\b\s*:?\s*/i, '') });
  }
  return [...out.values()];
}

/**
 * Do what the answer says, before the card closes. Never throws: a bead that cannot be
 * written is named in the note and comes back on a later card, because it carries neither
 * acceptance nor the declined label.
 *
 * Returns `{ note, result }` — `note` is the sentence for the card's thread, `''` when the
 * bead is not a drafts card at all (every other question leaves here).
 */
export async function applyAnswer(bd, ws, card, response, { option = null, actor = null } = {}) {
  const drafts = draftsOn(card);
  if (!drafts.length) return { note: '', result: null };
  const acts = parseAnswer(response, option, drafts);
  if (!acts.length) {
    return {
      note: 'Nothing written — the answer named none of the drafts. They come back on a later card.',
      result: { written: [], declined: [], failed: [] },
    };
  }
  const written = [];
  const declined = [];
  const failed = [];
  for (const act of acts) {
    try {
      if (act.act === 'decline') {
        await bd.update(ws, act.id, { addLabels: [DECLINED_LABEL] });
        declined.push(act.id);
        await bd
          .comment(ws, act.id, `The drafted acceptance on ${card.id} was declined. Nothing was written, and this bead will not be drafted again; give it acceptance by hand if it needs one.`, { actor })
          .catch(() => {});
      } else {
        await bd.update(ws, act.id, { acceptance: act.text });
        written.push(act.id);
        await bd
          .comment(
            ws,
            act.id,
            `Acceptance criteria written from ${card.id} (${act.act === 'edit' ? 'edited' : 'the draft, accepted'}). A bead held for want of acceptance is back in the queue.`,
            { actor }
          )
          .catch(() => {});
      }
    } catch (err) {
      failed.push(`${act.id} (${oneLine(err?.message || err)})`);
    }
  }
  const note = [
    written.length ? `Acceptance written, back in the queue: ${written.join(', ')}.` : '',
    declined.length ? `Declined, not drafted again: ${declined.join(', ')}.` : '',
    failed.length ? `Could not write: ${failed.join('; ')} — these come back on a later card.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { note, result: { written, declined, failed } };
}
