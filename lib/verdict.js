/**
 * The four verdicts on a bead nobody has endorsed yet — and what each one costs.
 *
 * lib/endorse.js is the *hold*: an agent-filed bead arrives carrying `unendorsed` and
 * nothing may open a session on it. lib/filing.js is what puts a bead under that hold.
 * This file is the other end of the trade — the four things Adam can say about one,
 * server-side, so the phone (bc-3zo9.4) is a list of rows and four buttons rather than
 * a place where the decisions are also invented.
 *
 * They are deliberately different acts, and the difference is what each leaves behind:
 *
 * - **Endorse** — the marker comes off and the bead becomes ordinary work: the advocate
 *   queues it on the next tick and a session can be opened on it from that moment. This
 *   is the only verdict that changes what may be *worked*, so it is the only one that
 *   has to be idempotent — two taps on a slow train is one endorsement and no error
 *   card. It is also the only one that may be aimed at a bead that is not held, for the
 *   same reason: the second tap must land on something.
 * - **Revoke** — closed, with the reason on the close. Not deleted: what an agent found
 *   at 02:00 and what you thought of it are both worth having in three weeks, when the
 *   same thing gets filed again and the only useful question is whether it was looked at
 *   before. The marker stays on the closed bead so `bd list --label unendorsed` is still
 *   the honest history of the feature.
 * - **Adjust** — the ✎ of the proposal card, retargeted at a bead that already exists.
 *   Exactly the six fields `applyEdits` normalises (lib/proposal.js), through the same
 *   `normalizeBead` clamps, so a priority typed as "high" or a type bd has never heard
 *   of is dealt with here rather than half way through a `bd update`. **It keeps the
 *   marker** unless the same call endorses: rewriting a title is not the same act as
 *   saying the work should happen, and conflating them would mean every typo fix was an
 *   endorsement.
 * - **Ask for changes** — a comment and nothing else. The bead stays held, so the next
 *   session that touches it reads your objection instead of re-filing the same bead next
 *   week. Not a label: the queue can read the thread, and a second marker that had to be
 *   cleared by three of the four verdicts is a state machine nobody asked for.
 *
 * **Every verdict takes a list.** One id is a list of one, and the group case is the one
 * a busy week actually produces — six discoveries filed overnight, five of them fine.
 * So one bead's failure never loses the others: each is caught, each gets a row in the
 * result, and the caller is told what landed and what did not. Embedded Dolt is
 * single-writer and a `bd` write can lose a lock race (`Bd.run` retries, and then it is
 * a real error); a group endorse that dropped four beads because the second collided
 * would be worse than no group endorse at all.
 *
 * **Held is required, except to endorse.** Revoke, adjust and ask-for-changes refuse a
 * bead that is no longer held, because between the queue being drawn on the phone and a
 * thumb landing on it, the bead may have been endorsed on the laptop — and closing work
 * that was endorsed a minute ago, over a stale list, is the one outcome this whole
 * feature exists to prevent. Adjust is let through when the same call endorses, since
 * "adjust and endorse" twice is the same double-tap that endorse itself has to survive.
 */
import { UNENDORSED, isHeld, refusal, endorse } from './endorse.js';
import { FILED_LABEL, isFiledWhileLabel } from './filing.js';
import { assertNotShipBead } from './shipbead.js';
import { isOwnerLabel } from './ownership.js';
import { isAddresseeLabel } from './addressee.js';
import { isRanLabel } from './ranmodel.js';
import { isCtxLabel } from './sessiontokens.js';
import { normalizeBead } from './proposal.js';
import {
  adjustPlan as adjustedPlan,
  formatDecline,
  formatEndorsement,
  formatHold,
  formatPlan,
  formatRevise,
  groupKey,
  MAX_ASK_CHARS,
  pendingGroups,
  planRevision,
  readPlanState,
  validatePlan,
} from './plan.js';

/** The four. Anything else on a request is a client bug, not a verdict. */
export const VERDICTS = ['endorse', 'revoke', 'adjust', 'changes'];

/**
 * What adjust may rewrite, and nothing else.
 *
 * The same six the proposal card's ✎ offers, because they are the fields a bead can be
 * *wrong* about in a way you would fix before agreeing to it. Notes and design are the
 * filing agent's provenance (lib/filing.js writes the whole of `notes`), and deps are
 * the trail back to the work that found it — rewriting either from a phone would erase
 * the record the endorsement queue is reading from.
 */
export const EDITABLE = ['title', 'type', 'priority', 'description', 'acceptance', 'labels'];

/** The label that puts a bead in Adam's inbox and out of every advocate tick. */
const HUMAN_LABEL = 'human';

/**
 * Labels a verdict will not let you set or clear as ordinary labels.
 *
 * `unendorsed` is the hold and it moves only by endorsing; `agent-filed` is provenance
 * and it survives endorsement on purpose (lib/filing.js). Both would otherwise be
 * collateral of an adjust that set `labels: []` meaning "clear the two labels I can see
 * on the card".
 *
 * `human` is the third: it is the daemon's marker in the same sense `unendorsed` is —
 * nothing offers it as a chip to type, and `normalizeEdits` already drops it from the
 * *incoming* set for that reason (below). Without it here, that same asymmetry bit from
 * the other side: `updateFor`'s removal half saw it on the bead, never saw it in `want`,
 * and every save through `/api/bead/edit` or `/api/bead/adjust` took it off a bead that
 * had one — silently dismissing a question waiting on Adam and handing the bead straight
 * back to the queue. bc-ka5y.46.
 */
export const PROTECTED_LABELS = [UNENDORSED, FILED_LABEL, HUMAN_LABEL];

/**
 * The same guard, asked one label at a time — because the other two protected things are
 * *prefixes* rather than strings.
 *
 * `owner:<handle>` (lib/ownership.js) says who is answerable for a P0, and there is a
 * different one of it for every person, so no list can name them all. It has to be
 * protected for exactly the reason the other two are: the ✎ posts the label set the card
 * is showing, "remove what I no longer see" is how a removal is expressed, and the owner
 * label is not something a card offers you to type. Without this, adjusting a P0's title
 * from the phone would quietly hand it back to nobody.
 *
 * `for:<handle>` (lib/addressee.js) is the same argument aimed at the other question —
 * *whose decision is this* rather than *whose bead is this* — and it protects something
 * strictly worse to lose. An owner silently cleared is a bead that reads as untriaged; an
 * addressee silently cleared is a question that starts ringing five phones that had been
 * told it was not theirs, which is the fan-out the whole file exists to stop. It also
 * covers `for:everyone`, which `isAddresseeLabel` deliberately answers true for: that one
 * is a deliberate "this is for whoever is free", and an adjust dropping it would undo a
 * decision somebody made.
 *
 * Setting either is a route of its own — `POST /api/bead/owner`, `POST /api/bead/addressee`
 * — for the same reason endorsing is: it is a decision about the bead rather than a field
 * of it, and it should be one deliberate act rather than a side effect of saving a form.
 *
 * `ran:<model>` (lib/ranmodel.js) is the third prefix, and it is protected for a reason
 * the other two do not have: it is not a decision at all, it is a *record* — what a
 * session that has already finished was actually billed to. There is nothing to decide
 * about it and no route that sets it, so the only thing the ✎ could ever do to one is
 * lose it, and losing it loses the only surviving copy of what an unattended hour cost.
 * Note this is not the same argument as `complexity:`, which is deliberately *not*
 * protected: that one is a claim somebody made about the work, the ✎ offers it as a
 * chip, and correcting it from a phone is exactly what it is there for.
 *
 * `ctx:<verdict>` (lib/sessiontokens.js, bc-nc6o.8) is the same argument as `ran:` a
 * second time and travels with it: whether a finished session fitted the window it was
 * routed into is a measurement, not a decision, and the ✎ can only lose it. Losing it
 * matters more than losing most records here, because it is the only feedback the tier
 * decision has ever had — a bead whose `ctx:over` was dropped by an unrelated title edit
 * goes back into the queue rated exactly as badly as it was the first time.
 *
 * `filed-while:<bead>` (lib/filing.js, bc-xl7n.76.1) is the fifth prefix and the same
 * argument as `ran:` again: a record of which bead was being worked at file time, not a
 * decision, and the only thing an adjust that posted `labels: []` could do to it is lose
 * the one fact the advocate console's endorsement subcard now reads in preference to the
 * bead's own live ancestry.
 *

 * **This is not the list a create is checked against, and the difference is deliberate.**
 * `daemonOnly` (lib/proposedlabels.js) is the same question asked of a bead that does not
 * exist yet, and it gives a different answer for exactly two of these: `owner:` and
 * `for:` are protected *here* because the ✎ posts the set the card is showing, so a label
 * it does not offer is lost by omission — and a create cannot lose anything by omission.
 * It also refuses three this one does not, for the opposite reason: `held:`,
 * `superseded-by:` and `ship` are records of something that has already happened, which a
 * bead being created has not. Neither list is a superset of the other; each has its
 * argument written where it lives, and test/proposedlabels.mjs fails if a family is added
 * to one without being decided in the other. bc-xl7n.44.
 */
export const isProtectedLabel = (label) => {
  const l = clean(label);
  return (
    PROTECTED_LABELS.includes(l) ||
    isOwnerLabel(l) ||
    isAddresseeLabel(l) ||
    isRanLabel(l) ||
    isCtxLabel(l) ||
    isFiledWhileLabel(l)
  );
};

/** How many beads one call may act on. A group tap is a handful; 500 is a mistake. */
export const MAX_IDS = 100;

/**
 * What a revoke's close reason starts with, and what it says when you typed nothing.
 *
 * The prefix is fixed so `bd list --status closed` reads as a class of thing rather
 * than as six differently-worded closes — this is the one place a bead is closed
 * *without* the work having happened, and that is worth being able to see at a glance.
 */
export const REVOKED_PREFIX = 'Revoked before endorsement';
export const REVOKED_REASON = `${REVOKED_PREFIX} — not work worth doing`;

/**
 * How an adjust announces itself on the thread.
 *
 * Named rather than inlined because there is now a second act that writes the same line
 * about a bead that is not a proposal (`lib/beadedit.js`), and the two wordings are the
 * only thing in the thread that tells them apart — so they are worth being able to grep
 * for, and worth being unable to drift into each other.
 */
export const ADJUSTED_PREFIX = '_Adjusted before endorsement:_';

const clean = (v) => String(v ?? '').trim();

/**
 * What a `bd --json` row calls the field an edit calls something shorter.
 *
 * Two of the six do not have the name you would guess: a row carries `issue_type` and
 * `acceptance_criteria`, and reading `issue.type` off one gets `undefined` — which is
 * not a crash, it is a comparison that never matches, so *every* adjust would write
 * every field and the thread would fill with "type ? → task". The flags on `bd update`
 * are the short names, which is why the two vocabularies exist at all.
 */
const ROW_FIELD = {
  title: 'title',
  type: 'issue_type',
  description: 'description',
  acceptance: 'acceptance_criteria',
};

/** A field off a bd row, by the edit's name for it — falling back to the short name. */
const valueOf = (issue, key) => clean(issue?.[ROW_FIELD[key]] ?? issue?.[key]);

/** `{ id }`, `{ ids: [...] }` or `{ ids: 'a,b' }` → a deduped list, in the order given. */
export function parseIds(body) {
  const raw = body?.ids ?? body?.id ?? [];
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  return [...new Set(list.map(clean).filter(Boolean))];
}

/**
 * A patch, through the same clamps a proposed bead goes through — and only the keys it
 * actually names.
 *
 * `normalizeBead` fills every field with a default, which is right when it is building
 * a bead and wrong when it is describing a change: run over `{ priority: 3 }` it would
 * hand back an empty description too, and an adjust that quietly blanked the
 * description of a bead you were only re-prioritising is exactly the failure that makes
 * people stop using the ✎. So the normalised object is computed and then *narrowed* to
 * the keys that were asked for.
 *
 * **Blanking a text field is not an edit.** A cleared title is dropped because an
 * untitled bead is not a bead — the same call `applyEdits` makes, for the same reason —
 * and a cleared description or acceptance is dropped with it, on the grounds that a form
 * which arrives with an empty box is far more often a client that failed to load the
 * bead than a person who meant to erase the only account of what the work is. A bead
 * whose description you want gone is a bead you want revoked. Labels are the exception,
 * because an empty list of labels is a thing somebody can mean.
 */
export function normalizeEdits(patch) {
  if (!patch || typeof patch !== 'object') return {};
  const asked = EDITABLE.filter((k) => patch[k] !== undefined && patch[k] !== null);
  if (!asked.length) return {};

  // normalizeBead refuses an untitled bead, so it is given one it will never be asked
  // for unless the patch carried a real title of its own.
  const title = clean(patch.title);
  const norm = normalizeBead({ ...patch, title: title || 'x' }) || {};

  const out = {};
  for (const key of asked) {
    if (key === 'title' && !title) continue;
    if ((key === 'description' || key === 'acceptance') && !clean(patch[key])) continue;
    if (key === 'labels') {
      // Read off the patch rather than off `norm`, and this is the one field where the
      // two differ. `normalizeBead` lifts a `complexity:` label into a field of its own
      // (lib/complexity.js) because a proposed bead carries the tier in one place — but
      // a *real* bead carries it as a label, the ✎ shows it as a chip like any other,
      // and "remove what I no longer see" is how a removal is expressed here. Through
      // the proposal normaliser, saving a bead whose title you had just fixed would
      // quietly take its tier off as collateral. Same clamps as there, minus that one.
      out.labels = (Array.isArray(patch.labels) ? patch.labels : [])
        .map((l) => clean(l))
        .filter((l) => l && !isProtectedLabel(l));
      continue;
    }
    out[key] = norm[key];
  }
  return out;
}

/**
 * Which of these edits would actually change the bead, and the `bd update` to do it.
 *
 * Computed against the row rather than applied blind, so an adjust that re-sends the
 * values already on the bead is no `bd` write at all — which is what makes a phone that
 * posts the whole form on every save cheap, and what keeps a bead's history free of a
 * dozen "updated" commits that changed nothing.
 *
 * Labels are a *replacement* set, minus the protected two: what the card shows is what
 * the bead has, so a label the card no longer lists is a label you removed. The removal
 * is expressed as `--remove-label` rather than `--set-labels` precisely so the two
 * protected ones cannot be caught by it.
 */
export function updateFor(issue, edits) {
  const update = {};
  const changed = [];
  const has = (k) => Object.prototype.hasOwnProperty.call(edits, k);

  for (const key of ['title', 'type', 'description', 'acceptance']) {
    if (!has(key)) continue;
    if (clean(edits[key]) === valueOf(issue, key)) continue;
    update[key] = edits[key];
    changed.push(key);
  }
  if (has('priority') && Number(issue?.priority) !== Number(edits.priority)) {
    update.priority = edits.priority;
    changed.push('priority');
  }
  if (has('labels')) {
    const current = (issue?.labels || []).map((l) => clean(l)).filter(Boolean);
    const want = new Set(edits.labels);
    const addLabels = [...want].filter((l) => !current.includes(l));
    const removeLabels = current.filter((l) => !want.has(l) && !isProtectedLabel(l));
    if (addLabels.length) update.addLabels = addLabels;
    if (removeLabels.length) update.removeLabels = removeLabels;
    if (addLabels.length || removeLabels.length) changed.push('labels');
  }
  return { update, changed };
}

/**
 * One line for the thread saying what you rewrote, so the bead explains why it no
 * longer reads the way the agent filed it.
 *
 * Old → new for the short fields, names only for the long ones: a comment that quoted
 * two paragraphs of description back at itself would bury the change it was announcing,
 * and `bd` keeps the previous value anyway.
 *
 * The opening words are an argument rather than decoration, which is why they are a
 * parameter: `lib/beadedit.js` writes the same line about a bead that was endorsed weeks
 * ago, and "adjusted before endorsement" would be a false sentence on it. The default is
 * the adjust's, so the verdict path reads exactly as it did.
 */
export function changeSummary(issue, update, prefix = ADJUSTED_PREFIX) {
  const bits = [];
  if (update.title) bits.push(`title (was “${valueOf(issue, 'title')}”)`);
  if (update.type) bits.push(`type ${valueOf(issue, 'type') || '?'} → ${update.type}`);
  if (update.priority !== undefined) bits.push(`priority P${issue?.priority ?? '?'} → P${update.priority}`);
  if (update.description) bits.push('description');
  if (update.acceptance) bits.push('acceptance');
  if (update.addLabels || update.removeLabels) {
    const moved = [
      ...(update.addLabels || []).map((l) => `+${l}`),
      ...(update.removeLabels || []).map((l) => `−${l}`),
    ];
    bits.push(`labels (${moved.join(' ')})`);
  }
  return bits.length ? `${prefix} ${bits.join(', ')}.` : '';
}

/**
 * `bd show` for a bead that may not exist, as a 404 refusal rather than a 500.
 *
 * Exported because lib/discuss.js needs the same read before it writes a comment, and
 * bd's two spellings of "there is no such bead" are worth knowing in exactly one place.
 * A discussion is not a verdict — but "the id on this row is gone" is the same fact
 * however you arrived at it, and a second copy of this is the copy that misses the next
 * spelling bd invents.
 */
export async function loadBead(bd, ws, id) {
  let issue = null;
  try {
    issue = await bd.show(ws, id);
  } catch (err) {
    // bd 1.1.2 says "no issue found matching" here and "not found" elsewhere — the
    // same read /api/bead makes, and for the same reason: an id that is gone is a
    // thing you tapped, not a server that broke.
    if (!/no issues? found|not found/i.test(String(err?.message || ''))) throw err;
  }
  if (!issue) throw Object.assign(new Error(`no such bead: ${id}`), { status: 404 });
  return issue;
}

/** The refusal every verdict but endorse gives a bead that is no longer held. */
const notHeld = (id) =>
  refusal(id, `it is not ${UNENDORSED} — it has already been endorsed, so this is not a verdict on a proposal`);

/**
 * Endorse: the marker comes off and that is the whole of it.
 *
 * Idempotent by construction — `endorse` in lib/endorse.js reports `endorsed: false` and
 * does no write when the bead was never held — so a second tap is a 200 that says
 * nothing happened, which is the truth and not an error.
 *
 * **A ship bead is refused here rather than endorsed.** lib/endorsequeue.js already keeps
 * them off the screen this verdict is given from, so nothing you can tap reaches this line
 * — but "Endorse all" posts the ids it drew, and the whole lesson of lib/shipbead.js is
 * that a promise held only by a filter is a promise one press can break. Endorsing a ship
 * bead means nothing anyway: it is not a proposal, and only a deploy closes it.
 */
async function endorseOne(bd, ws, id) {
  const issue = assertNotShipBead(await loadBead(bd, ws, id));
  const { endorsed } = await endorse(bd, ws, issue);
  return { id, verdict: 'endorse', ok: true, endorsed, title: clean(issue.title) };
}

/**
 * Revoke: closed with the reason, marker left on.
 *
 * A bead that is already closed is `revoked: false, already: true` rather than an
 * error — `bd close` on a closed issue is not a thing worth failing a group over, and
 * the second tap of a double-tap means the same as the first.
 */
async function revokeOne(bd, ws, id, { reason }) {
  const issue = await loadBead(bd, ws, id);
  if (!isHeld(issue)) throw notHeld(id);
  if (clean(issue.status) === 'closed') {
    return { id, verdict: 'revoke', ok: true, revoked: false, already: true, title: clean(issue.title) };
  }
  await bd.close(ws, id, reason);
  return { id, verdict: 'revoke', ok: true, revoked: true, already: false, reason, title: clean(issue.title) };
}

/**
 * Adjust: rewrite the six fields, keep the hold — unless this call endorses too.
 *
 * The endorsement goes *after* the update, and only if the update landed. "Adjusted and
 * endorsed" is one decision made in one tap, and half of it is the wrong half to keep:
 * a bead endorsed with the title you were in the middle of fixing is workable, and one
 * adjusted but still held is simply still waiting for you.
 */
async function adjustOne(bd, ws, id, { edits, alsoEndorse, actor }) {
  const issue = await loadBead(bd, ws, id);
  if (!isHeld(issue) && !alsoEndorse) throw notHeld(id);

  const { update, changed } = updateFor(issue, edits);
  if (changed.length) {
    await bd.update(ws, id, update);
    // The note is worth having and not worth failing over: the fields are already
    // rewritten, and losing the adjust to a comment that could not be written would
    // undo nothing and report a failure that did not happen.
    const summary = changeSummary(issue, update);
    if (summary) await bd.noteOnly(ws, id, summary, { actor }).catch(() => {});
  }
  const { endorsed } = alsoEndorse ? await endorse(bd, ws, id) : { endorsed: false };
  return { id, verdict: 'adjust', ok: true, changed, endorsed, title: clean(update.title || issue.title) };
}

/**
 * Ask for changes: your objection on the thread, the bead left exactly where it was.
 *
 * Written as you rather than as the daemon, because this one *is* a sentence somebody
 * said — the note in lib/bd.js `commission` draws that line, and the whole value of the
 * comment is that the next session reads it as a person's objection.
 */
async function changesOne(bd, ws, id, { note, actor }) {
  const issue = await loadBead(bd, ws, id);
  if (!isHeld(issue)) throw notHeld(id);
  await bd.comment(ws, id, note, { actor });
  return { id, verdict: 'changes', ok: true, noted: true, title: clean(issue.title) };
}

/**
 * Run one verdict over one bead or a list of them, and report each outcome separately.
 *
 * Sequential rather than parallel on purpose: embedded Dolt is single-writer, so six
 * concurrent writes into one workspace is six lock races and a slower answer than doing
 * them in a row. The list is a handful of beads (`MAX_IDS`), and the caller is a thumb.
 *
 * Never throws for a bead. A `bd` that fell over on the third id leaves the first two
 * done, the third in `failed` with its reason, and the rest still attempted — which is
 * what makes retrying a group tap safe, since every verdict here is either idempotent
 * or reports that it had already happened.
 */
export async function applyVerdict(bd, ws, { verdict, ids, reason = '', note = '', edits = {}, endorse: alsoEndorse = false, actor = null } = {}) {
  const results = [];
  for (const id of ids || []) {
    try {
      if (verdict === 'endorse') results.push(await endorseOne(bd, ws, id));
      else if (verdict === 'revoke') results.push(await revokeOne(bd, ws, id, { reason: reason || REVOKED_REASON }));
      else if (verdict === 'adjust') results.push(await adjustOne(bd, ws, id, { edits, alsoEndorse, actor }));
      else if (verdict === 'changes') results.push(await changesOne(bd, ws, id, { note, actor }));
      else throw Object.assign(new Error(`${verdict} is not a verdict`), { status: 400 });
    } catch (err) {
      results.push({
        id,
        verdict,
        ok: false,
        status: Number(err?.status) || 500,
        unendorsed: Boolean(err?.unendorsed),
        ship: Boolean(err?.ship),
        error: String(err?.message || err).split('\n')[0],
      });
    }
  }
  const ok = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  return { verdict, results, ok, failed };
}

/**
 * What HTTP status a group deserves.
 *
 * Anything at all having worked is a 200 with the rows in it — a group of six where the
 * fifth lost a lock race is not a failed request, and a client that threw the whole
 * response away over it would show you five beads still sitting in the queue that are
 * not there any more. Only a call where *nothing* landed takes the failure's own status,
 * so the single-id case — which is most taps — still reads as a plain 404 or 409.
 */
/**
 * Lift `unendorsed` off every bead a plan names — and leave its ship beads alone.
 *
 * A planner's groups can name a ship bead (lib/release.js files one per merged pull
 * request, and a plan that tracks a content run lists them). `endorseOne` refuses those,
 * rightly: lib/shipbead.js is the guarantee that no tap makes one workable, and `unendorsed`
 * is half of what keeps it off the ready queue. But a plan endorsement is not a request to
 * work them, so that refusal is not a failure of the tap: reporting it as one turned every
 * endorsement of such a plan into a red toast and an app-error incident — bc-wjhlf, where
 * dv-2uu's plan named three and its endorsement read "11 beads endorsed with it, 3 refused".
 * They are moved from `failed` to `skipped` here, still in `results` with their reason.
 */
export async function endorsePlanBeads(bd, ws, ids) {
  const out = await applyVerdict(bd, ws, { verdict: 'endorse', ids });
  const skipped = out.failed.filter((r) => r.ship);
  return { ...out, failed: out.failed.filter((r) => !r.ship), skipped };
}

/**
 * Endorse an epic's plan — bc-ar647.1. The one writer of the record lib/plan.js reads as
 * "a person said yes to these groups", and the door `POST /api/plan/endorse` opens.
 *
 * Two acts in one, in this order, because the second is what makes the first worth doing:
 *
 * 1. **The groups.** An endorsement comment naming every group of the current plan nobody
 *    had endorsed yet, written as the person (`by`) rather than as the daemon — it is a
 *    sentence somebody said. Only the pending ones: a revision that changed one group is
 *    one group to say yes to again, and the comment says which.
 * 2. **The beads.** `unendorsed` lifted from every bead the plan names, through
 *    `applyVerdict` — the same path as the endorsement queue, so a bead endorsed here leaves
 *    every device's queue by the same event. A planner files its beads held; a plan nobody
 *    could dispatch until each of them was endorsed by hand as well would be two taps for
 *    one decision.
 *
 * `revision` is what the caller was looking at (`planRevision`). Given and stale, nothing is
 * written and the answer is a 409 carrying the current one: endorsing a plan the person has
 * not seen is the exact thing the gate exists to stop, and a re-entered planner can rewrite
 * it in the minute between drawing the card and the tap. Omitted, the current plan is what
 * is endorsed — a CLI that has just printed the plan is allowed to say "this one".
 *
 * Repeating it is not an error: a plan with nothing pending writes no comment, and the
 * bead half is idempotent already.
 */
export async function endorsePlan(bd, ws, epicId, { revision = '', by = '' } = {}) {
  const { plan, endorsed } = await readPlanState(bd, ws, epicId);
  if (!plan) throw Object.assign(new Error(`${epicId} carries no plan to endorse`), { status: 404 });
  const current = planRevision(plan);
  const asked = clean(revision);
  if (asked && asked !== current) {
    throw Object.assign(new Error(`${epicId}'s plan has been revised since that one (${asked}) — it is ${current} now; read it again`), {
      status: 409,
      revision: current,
    });
  }
  const pending = pendingGroups(plan, endorsed);
  if (pending.length) {
    await bd.comment(ws, epicId, formatEndorsement(plan, { by, groups: pending }), by ? { actor: by } : {});
  }
  const named = [...new Set(plan.groups.flatMap((g) => g.beads || []))];
  const beads = await endorsePlanBeads(bd, ws, named);
  return {
    epic: epicId,
    revision: current,
    groups: pending.map((g) => ({ name: g.name, key: groupKey(g) })),
    already: !pending.length,
    beads,
  };
}

/** How long a decline's reason may be — it ends up in a `bd comment` argument. */
export const MAX_DECLINE_REASON = 500;

/**
 * Decline an epic's plan — bc-ar647.3. The Inbox card's other button, and the one writer of
 * the record lib/plan.js reads as "not this plan" (see `parseDecline`).
 *
 * It writes one comment, as the person, naming the revision they were looking at, and
 * nothing else: no group is endorsed and no bead's hold is lifted, so what the gate already
 * does — dispatch nothing nobody said yes to — is what keeps on happening. The card leaves
 * the Inbox because the revision is declined, and comes back when a planner revises it.
 *
 * `revision` behaves exactly as `endorsePlan`'s does: given and stale is a 409 carrying the
 * current one, because declining a plan you have not seen is as wrong as endorsing one.
 * Declining a revision already declined writes nothing.
 */
export async function declinePlan(bd, ws, epicId, { revision = '', by = '', reason = '' } = {}) {
  const { plan, declined } = await readPlanState(bd, ws, epicId);
  if (!plan) throw Object.assign(new Error(`${epicId} carries no plan to decline`), { status: 404 });
  const current = planRevision(plan);
  const asked = clean(revision);
  if (asked && asked !== current) {
    throw Object.assign(new Error(`${epicId}'s plan has been revised since that one (${asked}) — it is ${current} now; read it again`), {
      status: 409,
      revision: current,
    });
  }
  const already = Boolean(declined?.has(current));
  if (!already) {
    const why = clean(reason).slice(0, MAX_DECLINE_REASON);
    await bd.comment(ws, epicId, formatDecline(plan, { by, reason: why }), by ? { actor: by } : {});
  }
  return { epic: epicId, revision: current, already };
}

/* ------------------------------------------------ the plan view's own acts — bc-ar647.4

   Three more writers beside `endorsePlan` and `declinePlan`, each one comment (or two) as
   the person, each refusing a stale `revision` with the same 409 — acting on a plan you
   have not seen is as wrong here as endorsing one. lib/plan.js's block on "what the plan
   view can do to a plan" is the argument for each record's shape. */

/** The plan, its state and its current revision — or the 404 / 409 every act here shares. */
async function currentPlan(bd, ws, epicId, revision, verb) {
  const state = await readPlanState(bd, ws, epicId);
  if (!state.plan) throw Object.assign(new Error(`${epicId} carries no plan to ${verb}`), { status: 404 });
  const current = planRevision(state.plan);
  const asked = clean(revision);
  if (asked && asked !== current) {
    throw Object.assign(new Error(`${epicId}'s plan has been revised since that one (${asked}) — it is ${current} now; read it again`), {
      status: 409,
      revision: current,
    });
  }
  return { ...state, current };
}

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

/** Endorse these groups (those not already endorsed) and lift `unendorsed` off their beads. */
async function endorseGroups(bd, ws, epicId, plan, endorsed, groups, by) {
  const pending = groups.filter((g) => !endorsed.has(groupKey(g)));
  if (pending.length) await bd.comment(ws, epicId, formatEndorsement(plan, { by, groups: pending }), by ? { actor: by } : {});
  const ids = [...new Set(groups.flatMap((g) => g.beads || []))];
  const beads = await endorsePlanBeads(bd, ws, ids);
  return { pending, beads };
}

/**
 * A structural edit from the plan view: move a bead between groups, leave one out, merge
 * two groups (lib/plan.js `adjustPlan`). The result goes through `validatePlan` exactly as
 * a planner's plan does — overlap, repo and size — and is written as a new plan comment by
 * the person, followed at once by their endorsement of every group in it: a plan somebody
 * just edited is one they said yes to. A refusal is a 400 with `validatePlan`'s sentence,
 * and nothing is written.
 *
 * Membership needs no graph here: every bead the edited plan names was already in the plan
 * it was edited from, which is the set `validatePlan` is handed as the epic's children.
 */
export async function adjustPlan(bd, ws, epicId, { revision = '', ops = [], by = '' } = {}) {
  const { plan, endorsed } = await currentPlan(bd, ws, epicId, revision, 'adjust');
  const members = [...new Set([...plan.groups.flatMap((g) => g.beads || []), ...(plan.left || [])])];
  let next;
  try {
    next = validatePlan(adjustedPlan(plan, ops), { epic: epicId, children: members });
  } catch (err) {
    throw badRequest(err.message);
  }
  const revisionNext = planRevision(next);
  if (revisionNext === planRevision(plan)) throw badRequest('that leaves the plan exactly as it is');
  await bd.comment(ws, epicId, formatPlan(next, { by: by || 'a person' }), by ? { actor: by } : {});
  const { pending, beads } = await endorseGroups(bd, ws, epicId, next, endorsed, next.groups, by);
  return {
    epic: epicId,
    revision: revisionNext,
    plan: next,
    groups: pending.map((g) => ({ name: g.name, key: groupKey(g) })),
    beads,
  };
}

/**
 * Ask the planner to change something — "change group X's prompt to say…". One comment,
 * naming the revision; lib/advocate.js re-opens the planner in its revising mode while that
 * revision is the plan, with the ask quoted in its brief. Nothing is edited in place.
 */
export async function askPlanner(bd, ws, epicId, { revision = '', group = '', ask = '', by = '' } = {}) {
  const { plan, current } = await currentPlan(bd, ws, epicId, revision, 'revise');
  const what = clean(ask);
  if (!what) throw badRequest('say what the planner should change');
  if (what.length > MAX_ASK_CHARS) throw badRequest(`that is ${what.length} characters; an ask may be ${MAX_ASK_CHARS}`);
  const name = clean(group);
  if (name && !plan.groups.some((g) => g.name === name)) throw badRequest(`the plan has no group called "${name}"`);
  await bd.comment(ws, epicId, formatRevise(plan, { group: name, ask: what, by }), by ? { actor: by } : {});
  return { epic: epicId, revision: current, group: name || null };
}

/**
 * Hold one group, or release it. A hold endorses **every other** group still waiting (and
 * lifts their beads' `unendorsed`), because "endorse the rest and keep this one back" is the
 * one tap it is. A release endorses the released group if nobody had — releasing it is
 * saying it may go. Holding a group already held, or releasing one that is not, writes no
 * hold record.
 */
export async function holdGroup(bd, ws, epicId, { revision = '', group = '', release = false, by = '' } = {}) {
  const { plan, endorsed, held, current } = await currentPlan(bd, ws, epicId, revision, release ? 'release' : 'hold');
  const name = clean(group);
  const target = plan.groups.find((g) => g.name === name);
  if (!target) throw badRequest(`the plan has no group called "${name}"`);
  const already = release ? !held.has(name) : held.has(name);
  if (!already) await bd.comment(ws, epicId, formatHold(name, { held: !release, by }), by ? { actor: by } : {});
  const others = release ? [target] : plan.groups.filter((g) => g !== target && !held.has(g.name));
  const { pending, beads } = await endorseGroups(bd, ws, epicId, plan, endorsed, others, by);
  return {
    epic: epicId,
    revision: current,
    group: name,
    held: !release,
    already,
    groups: pending.map((g) => ({ name: g.name, key: groupKey(g) })),
    beads,
  };
}

export const statusFor = ({ ok, failed }) => (ok.length || !failed.length ? 200 : failed[0].status || 500);

/**
 * What goes on the wire — and `ok` is a boolean here, where it is a list inside.
 *
 * The two are different questions and they were briefly the same word: `applyVerdict`
 * means "the rows that worked", a client means `if (!res.ok)`. Spreading the one into
 * the other handed the phone an array where it expected a flag, which is true for an
 * empty group and false for nothing else — a bug that reads as working right up until
 * the day a verdict fails. So the shape is built here, once, rather than assembled at
 * four call sites.
 *
 * `applied` is the ids that moved, which is what a queue needs to take rows off the
 * screen; `results` is every bead in the order they were asked for, failures included,
 * which is what a card needs to say what went wrong with which.
 */
export const verdictBody = (out) => ({
  ok: out.failed.length === 0,
  verdict: out.verdict,
  results: out.results,
  applied: out.ok.map((r) => r.id),
  failed: out.failed,
  skipped: (out.skipped || []).map((r) => r.id),
});
