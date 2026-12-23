/**
 * Beads whose pull request merged somewhere beadcause was not looking.
 *
 * Everything that closes a bead here does it on the *inside* of an act it performed:
 * the tap on a delivery card merges and then closes (lib/server.js), and a worker that
 * merges its own pull request closes on the way out (bin/deliver.js). Both are correct
 * and both share one blind spot — **the merge button on github.com**. A pull request
 * merged there is merged as far as `main` is concerned and invisible as far as the
 * tracker is concerned, so the bead stays open, stays in `bd ready`, and the advocate
 * keeps opening fresh sessions onto work that is already in main.
 *
 * bc-4irq is the worked example and it cost two full sessions. #29 was merged at
 * 19:43:54 by the GitHub web identity; `~/Library/Logs/beadcause.log` has no `[pr] …
 * merged #29` line, because nothing here did it. Two hours later the advocate released
 * the slot ("still open after 2h"), and attempt 2 spent its whole life proving there was
 * nothing left to do.
 *
 * So: ask GitHub which pull requests merged, work out which beads they were for, and
 * close the ones still open — the same two writes a card merge makes, in the same
 * order. It is deliberately a *sweep* rather than a hook, because there is nothing to
 * hook: GitHub is not going to call this laptop, and a webhook would be a second way in
 * with its own failure modes for a question a periodic read answers exactly.
 *
 * Three rules, and each of them is a way this could do harm rather than good:
 *
 * 1. **GitHub's `MERGED` is the only evidence accepted.** Not local ancestry: a repo
 *    whose `main` has not been fetched in a day would close nothing, and one where a
 *    branch was merged by hand into a local main would close things that never reached
 *    origin. `state: MERGED` on a pull request means it is in the base branch on the
 *    remote, which is the fact the bead is about.
 *
 * 2. **A bead that already said it landed is left alone.** `Landed as #42` on an *open*
 *    bead means it was closed once and somebody reopened it — a human decision that this
 *    must not undo, and undoing it would be a fight rather than a bug: reopen, swept
 *    closed, reopen, swept closed. `bd` clears `closed_at` on reopen, so the bead's own
 *    fields cannot tell you this; its comments can, and that is what is read.
 *
 * 3. **The question closes before the work bead, and on the strength of the merge.** A
 *    delivery parks its bead behind the question with `bd dep add`, and bd will not close
 *    a bead with an open blocker — so the other order silently fails on exactly the case
 *    that most needs this: a worker that could not merge, a card in the inbox, and Adam
 *    merging from the pull request page instead of from the card. What bd would refuse is
 *    then asked outright, before a word is written, because of how rule 2 reads a comment
 *    this might have left.
 *
 *    The card closes *outside* the bead loop, which is bc-u579 and the tail of the same
 *    story. Inside it, a card only closed while a bead behind it was still open and
 *    unskipped — so three ordinary states left one on the phone for good: a work bead
 *    somebody closed by hand, a bead rule 2 leaves alone because it was reopened, and a
 *    pull request that resolves to no bead at all (hand-opened, or a prefix the tracker
 *    would not hand back this tick). Nothing else sweeps a delivery card, so "for good"
 *    is literal. The card asks one question — *merge #42?* — and `state: MERGED` is the
 *    whole answer to it; what became of the work bead afterwards is a different question
 *    and never made this one less answered. The ordering above survives the move, because
 *    outside the loop is still before it.
 *
 * Nothing here merges, pushes or deploys anything. It reads GitHub and writes two kinds
 * of line to the tracker, and — since bc-6sqs — moves one ref on this laptop:
 *
 * 4. **A sweep that closed something fast-forwards the local base.** Not a fourth kind
 *    of write so much as the other half of the first three. `bc-0ntp` made a worker's
 *    own delivery bring the main checkout up (`landParent`, bin/deliver.js) and the tap
 *    on a delivery card has always done it (lib/server.js), which left exactly one door
 *    into `main` that did not: a pull request merged **on github.com itself**, from a
 *    phone browser or by somebody else. That is the door this file exists for. So the
 *    bead closed, the board drew merged, and local `main` stayed behind until something
 *    else happened to fetch — every worktree cut afterwards branching from before the
 *    merge, which is the staleness bc-0ntp was filed about arriving by the one route it
 *    did not close.
 *
 *    It is `landLocally` unchanged, including its refusal to touch a checkout with
 *    *edited* work in it — see lib/prboard.js, which calls fast-forwarding over
 *    somebody's open files the most destructive thing in this codebase, and means it.
 *    Untracked residue is the one thing it steps past (bc-45g8), here as everywhere.
 *
 *    **Only when this sweep closed something**, and that gate is the whole of the cost
 *    control. A fetch and a fast-forward per repo per interval, over a workspace of
 *    forty checkouts, is forty fetches every ten minutes for a question that is nearly
 *    always "no" — where "this sweep just closed a bead over a merge nothing here
 *    performed" is precisely the moment the answer is known to be "yes". What it does
 *    not cover is a hand-merged pull request with no bead behind it at all; nothing
 *    here noticed that merge either, and the next one that does will bring the checkout
 *    up past both.
 *
 * 5. **And a sweep that closed something asks for the *other* sweep.** The same gate
 *    again, and for a reason one sentence along from rule 4's: a merge does not only
 *    leave this laptop behind, it leaves every branch still open behind it measured
 *    against a base it has never seen, and some of them stop fitting. Three of the four
 *    doors into `main` know the moment they merge and record it on the spot
 *    (lib/mergesweep.js). This is the fourth, the one where nothing here performed the
 *    merge at all, and so the trigger arrives late — minutes, or the length of an
 *    advocate interval — and has to fire exactly once anyway. Recording it is all this
 *    does; the sweep itself belongs to the daemon, which is the only process holding the
 *    registry that stops two resolver windows opening on one branch.
 *
 *    It is deliberately behind the *close*, not behind the merge, so a repo where every
 *    merged bead is already closed asks for nothing: this sweep runs against every
 *    checkout every ten minutes, and a `gh pr list` per repo per tick for a question
 *    whose answer is nearly always "nothing" is the cost rule 4 refused to pay either.
 *    The blind spot is the same one and it is the same size — a hand-merged pull request
 *    with no bead behind it is not noticed here, and the next merge that is sweeps past
 *    both.
 *
 * 6. **A card whose pull request is not in this repo at all is closed on GitHub saying
 *    so — never on GitHub failing to say anything.** Rules 1–5 are all "it merged", which
 *    leaves one card with no ending: one filed against a repo this workspace no longer
 *    points at, whose number the current repo does not have (bc-iaju1.11; bc-2g8s sat on
 *    the phone 32 days). See `orphanedCards`. It does not raise rules 4 and 5: nothing
 *    merged, so nothing landed locally and no branch stopped fitting.
 *
 * Every failure is a returned sentence rather than a throw — a sweep is a courtesy on
 * top of the advocate's tick, and it may not be able to take the tick down with it.
 */
import { beadsFor, candidateTiers, prefixFor } from './beadref.js';
import { parseDelivery, DELIVERY_LABEL } from './delivery.js';
import { requestSweep } from './mergesweep.js';
import * as pr from './pr.js';
import { landLocally } from './prboard.js';

/**
 * How far back the sweep looks — and, now, how far back it actually reaches.
 *
 * This used to be a fortnight sitting behind a forty-row cap on the query, which meant
 * the cap decided and the fortnight was decoration: forty merged pull requests is under
 * a day on this repo, and a bead that fell out of the far end did not fall out for a
 * fortnight, it fell out *for good* — the next sweep asked the same question of a window
 * that had moved further forward, so nothing ever looked at it again. bc-8ug and bc-jin
 * are what that cost: both merged well inside the fourteen days, both roughly a hundred
 * pull requests back by the time anything swept, both left `in_progress` over shipped
 * work, bc-jin holding three beads out of `bd ready` behind it for two days, until
 * bc-4qmp closed them by hand.
 *
 * bc-4qmp made the stranding visible (`truncated`, below). This is the other half, and
 * it took three changes rather than a bigger number, because a bigger number is what the
 * cap was protecting against:
 *
 * 1. **The window goes into the query.** `pr.listMergedSince` asks GitHub for a span of
 *    time, bisecting when a slice comes back full, so the fortnight is the fortnight and
 *    the limit is only a guard against a runaway answer.
 * 2. **The fields shrink.** A merged pull request is not a merge decision, so the sweep
 *    stops asking for `statusCheckRollup` — measured at 15.9s against 2.2s for the same
 *    152 rows. Asking about a fortnight is now *cheaper in wall-clock* than asking about
 *    forty rows used to be.
 * 3. **The per-row `bd` work is gated on one query.** This is the one that mattered, and
 *    the reason the cap existed: `beadsFor` costs a `bd show` per candidate **here** —
 *    bc-iaju1.10 moved every other caller onto the shared index and left this one asking
 *    the tracker, because this is the one that closes on what it reads; see the note at the
 *    call — and there is a `bd comments` and a `bd show` behind every bead it resolves, so a wide window used
 *    to multiply subprocesses by how busy the fortnight had been. `candidateTiers` is
 *    pure string work, though, and one `bd list` says which beads are not closed — so a
 *    row naming no live bead is decided without spawning anything, and it is the rows
 *    that could actually close something that pay. A quiet fortnight and a frantic one
 *    now cost the same sweep.
 *
 * What deliberately did *not* change is retrying. A bead a transient refusal skipped
 * stays open, so it stays in the live set, so its pull request is examined again on every
 * tick for the full fourteen days — which is why the gate is built from open beads rather
 * than from a memo of pull requests already decided about.
 */
const RECENT_DAYS = 14;

/**
 * How many rows one query may answer with before the window is halved and asked again,
 * and the ceiling on the whole sweep.
 *
 * `PAGE_LIMIT` is not a window any more, so it costs nothing to be generous with: on a
 * repo merging 120 a day it is about four days, which is one query for the fortnight
 * most weeks and two on the worst of them. `MAX_ROWS` is the runaway guard — the point
 * past which the honest answer is `truncated` and a line in the log, not thirty seconds
 * of `gh` every ten minutes.
 */
const PAGE_LIMIT = 500;
const MAX_ROWS = 4000;

/**
 * Has this bead already been told it landed on this pull request?
 *
 * The guard behind rule 2 above, and the wording is load-bearing. `Landed as [#42](…)`
 * is what bin/deliver.js writes and what this file writes; `Delivered as [#42](…)` is
 * what a delivery that *could not* merge writes, and that one must not match — a bead
 * waiting on a question about #42 is precisely a bead this should close when #42 turns
 * out to have merged.
 */
async function alreadyLanded(bd, ws, id, number) {
  let comments;
  try {
    comments = await bd.comments(ws, id);
  } catch {
    // A tracker that will not answer is not evidence either way, and the safe reading
    // of "I cannot tell whether I already said this" is to say nothing.
    return true;
  }
  const re = new RegExp(`\\blanded as \\[?#${number}\\b`, 'i');
  return (comments || []).some((c) => re.test(String(c.text || c.body || c.comment || '')));
}

/**
 * Every open delivery question, indexed by the pull request it acts on.
 *
 * Read off the `beadpr` block rather than the title, because the block is the one place
 * in the codebase where a question states outright which PR it acts on — see
 * lib/delivery.js. The values are lists rather than single ids: two deliveries on one
 * branch is a state the tracker permits, and a sweep that closed only the first would
 * leave the other on the phone.
 *
 * Asked **once per sweep**, where it used to be asked once per merged pull request. It
 * is the same list every time and it is not cheap — `bd` here is a subprocess and a Dolt
 * read — so the old shape cost `bd` calls in proportion to how busy the fortnight had
 * been rather than to how many cards exist. Nothing reads it back mid-loop: a card is
 * closed at most once, because one pull request number appears in `merged` once.
 */
async function deliveryCards(bd, ws) {
  const by = new Map();
  // What else the block says about each card, for `orphanedCards` below: which repo it
  // was filed against and which work bead it parks. Kept beside the number index rather
  // than inside it so the merged-pull-request loop still reads a plain list of ids.
  const meta = new Map();
  let open;
  try {
    open = await bd.listLabel(ws, DELIVERY_LABEL);
  } catch {
    return { by, meta };
  }
  for (const q of open || []) {
    if (q.status === 'closed') continue;
    const d = parseDelivery([q.description, q.design, q.notes].filter(Boolean).join('\n\n'));
    if (!d || d.error) continue;
    const n = Number(d.number);
    if (!Number.isFinite(n)) continue;
    if (!by.has(n)) by.set(n, []);
    by.get(n).push(q.id);
    // The repo from its own field or out of its pull request URL (bc-t4i0x c4): an older or
    // hand-written card may name it only in the link, and must still be judged foreign.
    const repo = String(d.repo || (String(d.url || '').match(/github\.com\/([^/]+\/[^/]+)\/pull\//) || [])[1] || '').trim();
    meta.set(q.id, { repo, bead: d.bead || '' });
  }
  return { by, meta };
}

/**
 * Every bead in this workspace that is not closed, as a set of ids — or `null`.
 *
 * The gate that makes a fortnight affordable, and the `null` is the important half.
 * Everything this is used for is a *skip*, so an unreadable tracker must not be allowed
 * to look like an empty one: a Dolt read mid-write returning nothing would silently
 * decide that no bead is live and sweep past every merged pull request in the window,
 * reporting a clean tick. `null` means "do not gate", which costs one expensive sweep
 * and cannot cost a missed close.
 *
 * Asked once per sweep for the same reason `deliveryCards` is: `bd` here is a subprocess
 * and a Dolt read, and the whole point is to pay for one of those instead of hundreds.
 */
async function liveBeads(bd, ws) {
  try {
    const rows = await bd.listLive(ws);
    const ids = new Set();
    for (const b of rows || []) if (b?.id) ids.add(String(b.id).toLowerCase());
    return ids;
  } catch {
    return null;
  }
}

/**
 * Could this pull request close anything at all, without asking `bd` about it?
 *
 * `candidateTiers` is pure — it reads the title, the branch and the body and never
 * touches the tracker — so every id this pull request could possibly resolve to is
 * knowable for free. If none of them is a bead that is currently open, then whatever
 * `beadsFor` would return is either closed or does not exist, and the loop below would
 * write nothing either way. Skipping is not an optimisation of the *answer*, it is the
 * same answer reached without spawning three subprocesses to hear it.
 *
 * Note it is deliberately generous: it flattens the tiers rather than respecting them.
 * A row whose strongest tier names a closed bead and whose weakest names an open one is
 * let through, and `beadsFor` then applies the tiering exactly as it always did and
 * returns the closed one. One wasted `bd show` on a rare shape is the right price for a
 * gate that can never change what the sweep decides.
 */
function couldCloseSomething(row, prefix, live) {
  if (!live) return true;
  for (const tier of candidateTiers(row, prefix)) for (const id of tier) if (live.has(id)) return true;
  return false;
}

/** What the bead is told, and what `bd show` will print about it months later. */
export function landedNote(row, base) {
  const sha = String(row.mergeCommit || '').slice(0, 8);
  return (
    `## Landed as [#${row.number}](${row.url})\n\n` +
    `Merged into \`${base}\`${sha ? ` as \`${sha}\`` : ''} on GitHub rather than from a delivery card, ` +
    `so nothing in beadcause closed this at the time. Closed by the advocate's sweep, which is ` +
    `also what stops a session being opened on work that is already in ${base}.`
  );
}

/** The close reason. Deliberately says where the merge happened; see lib/advocate.js. */
export function landedReason(row, base) {
  const sha = String(row.mergeCommit || '').slice(0, 8);
  return `Merged #${row.number}${sha ? ` as ${sha}` : ''} into ${base} on GitHub`;
}

/**
 * Delivery cards whose pull request is not in this repo at all — bc-iaju1.11, and rule 6
 * in the header.
 *
 * Every other ending in this file is "GitHub says it merged", so a card naming a number
 * the repo does not have has none: the merged window never contains it and nothing else
 * sweeps a card. bc-2g8s is the live one — `Merge #410`, filed when origin was
 * `olduser/beadcause`, sitting on the phone since 2026-08-18 in a repo whose pull requests
 * stop in the eighties. And it is not only stuck but unanswerable: every act on the card
 * (merge, decline, request changes) runs `gh` against *this* checkout, so any tap on it
 * can only say there is no such pull request. Nothing is being kept alive by leaving it.
 *
 * **Closing needs the evidence to be that the pull request is *gone*, never that GitHub
 * did not answer**, and there are two independent pieces, both asked here and both
 * required. First the number must be higher than any pull request the repo has (one
 * `gh pr list` for the whole sweep, made only when some card is unresolved at all), which
 * is what keeps a sweep over thirty open cards from probing thirty pull requests every
 * ten minutes. Then `pr.exists` must hear GitHub's own sentence for a pull request that
 * is not under a repository that *did* resolve. An outage, a rate limit, a timeout and the
 * wrong active account — this Mac's routine — all come back as `unknown` and write nothing.
 * The `unknown` ones are returned as skips rather than swallowed, so the sweep is not
 * silent about a card it could not settle.
 *
 * Deliberately not attempted: re-resolving the number against the slug the block still
 * carries. That repo is the one origin moved away from, an account that can see this one
 * cannot be assumed to see that one, and the card's actions could not reach it anyway.
 * The block's `repo` is only quoted in the reason, so whoever finds the closed card can
 * tell "never existed" from "moved".
 *
 * The work bead the card parked is told, because closing the card releases it: it goes
 * back to being ordinary work, and a session opening on it with no word why is the kind of
 * surprise a comment prevents. It is not closed — nothing says its work landed.
 */
async function orphanedCards(bd, ws, dir, cards, meta, known) {
  const out = { closed: [], skipped: [] };
  const unresolved = [...cards].filter(([number]) => !known.has(number));
  if (!unresolved.length) return out;

  let top;
  try {
    top = await pr.highestNumber(dir);
  } catch {
    // Not knowing where the repo's numbers end is not evidence that any of them is missing.
    return out;
  }
  if (top === null) return out;

  let slug = null;
  try {
    slug = await pr.slugFor(dir);
  } catch {
    /* only wording — the reason simply says "this repo" */
  }

  // bc-xl7n.182: a card filed against a *different* repository is not about this one at
  // all. A workspace that lives in one tracker repo can track dozens of service repos, so
  // `#669` from example-service is checked against the tracker repo's pull requests,
  // is "gone" there, and the card closes while its work bead goes back to ready — over a
  // pull request that merged weeks ago. Same repo *name* under another owner is still the
  // migration case this rule was written for (olduser/x -> NeanderthalMan/x), so only a
  // different name is skipped. We cannot probe the other repo from this checkout.
  const repoName = (r) => String(r || '').toLowerCase().split('/').pop();
  const foreign = (id) => {
    const { repo = '' } = meta.get(id) || {};
    return Boolean(repo && slug && repoName(repo) !== repoName(slug));
  };

  for (const [number, allIds] of unresolved) {
    const ids = [];
    for (const id of allIds) {
      // Settled by `crossRepoCards`, which asks the card's own repo (bc-yy9c0).
      if (!foreign(id)) ids.push(id);
    }
    if (!ids.length) continue;
    if (number <= top) continue;
    const probe = await pr.exists(dir, number);
    if (probe.state === 'found') continue;
    if (probe.state !== 'gone') {
      for (const id of ids) out.skipped.push({ id, number, why: `could not tell whether #${number} exists — ${String(probe.said || 'no answer').split('\n')[0]}` });
      continue;
    }
    for (const id of ids) {
      const { repo = '', bead = '' } = meta.get(id) || {};
      const elsewhere = repo && slug && repo.toLowerCase() !== slug.toLowerCase();
      const where = slug || 'this repo';
      const reason =
        `No pull request #${number} in ${where} — GitHub says it does not exist` +
        `${elsewhere ? `; this card was filed against ${repo}` : ''}, so there is nothing here for it to act on`;
      try {
        await bd.close(ws, id, reason);
      } catch (err) {
        out.skipped.push({ id, number, why: `could not close the orphaned delivery question — ${String(err.message || err).split('\n')[0]}` });
        continue;
      }
      out.closed.push({ id, number, repo, bead });
      if (!bead || bead === id) continue;
      try {
        const work = await bd.show(ws, bead);
        if (work && String(work.status || '').toLowerCase() === 'closed') continue;
        await bd.comment(
          ws,
          bead,
          `Its delivery card ${id} named pull request #${number}, which does not exist in ${where}` +
            `${elsewhere ? ` (the card was filed against ${repo})` : ''}, so the advocate's sweep closed the card rather than ` +
            `leave it on the phone. Nothing says this work landed — it is ordinary work again.`
        );
      } catch {
        /* the card is what mattered, and it closed */
      }
    }
  }
  return out;
}

/**
 * Delivery cards whose pull request lives in **another** repository — bc-yy9c0.
 *
 * A workspace whose tracker repo is not its pull requests' repo (for example one
 * `architecture` tracker, ~40 service repos) files cards naming `owner/service#674`. Every
 * other rule in this file reads *this* checkout's merges, so such a card used to be skipped
 * for ever — "cannot tell from this checkout whether it exists" — and Adam found seven of
 * them on 2026-11-09 still asking to merge pull requests that had merged in October. The
 * card names its repo, so it is asked there (`pr.viewIn`, `gh pr view -R`, with the
 * checkout's own account — the one that can see that org).
 *
 * - **Merged:** the card closes, and so does its work bead, through the same close gate and
 *   with the same note a same-repo merge gets.
 * - **Closed unmerged:** the card closes as declined; the work bead is told and stays open
 *   (nothing says its work landed).
 * - **Open, or no answer:** nothing is written. A failure to ask is a skip with its reason,
 *   never a verdict.
 *
 * One `gh` call per foreign card per sweep, asking for six fields rather than `PR_FIELDS`.
 * They are few (a card closes the first time it resolves), and a card that stays open is a
 * pull request that is genuinely still open.
 *
 * **Who runs it** (bc-t4i0x c1): "foreign" here means *no checkout in this workspace is that
 * repo*. A multi-repo workspace sweeps each of its forty checkouts with `reconcileLanded`,
 * and to each of them every other checkout's card looks foreign; were this run inside each
 * of those sweeps, every open card would be asked about forty times on the shared work
 * account, and the first non-owning checkout to see a merge would close the bead here —
 * the path that, rightly for a repo with no checkout, skips the owning checkout's
 * fast-forward and conflict sweep. So the advocate turns it off per checkout
 * (`crossRepo: false`) and calls `settleCrossRepo` once per workspace, after the loop,
 * with every checkout's repo in `owned`. A card for a repo that *has* a checkout is that
 * checkout's to settle, through rules 1–5.
 */
async function crossRepoCards(bd, ws, dir, cards, meta, foreign, { markMerged = null } = {}) {
  const out = { cards: [], closed: [], retired: [], skipped: [] };
  const asked = new Set();
  for (const [number, ids] of cards) {
    for (const id of ids) {
      if (!foreign(id) || asked.has(id)) continue;
      asked.add(id);
      const { repo = '', bead = '' } = meta.get(id) || {};
      let view;
      try {
        view = await pr.viewIn(dir, repo, number);
      } catch (err) {
        out.skipped.push({ id, number, why: `could not read ${repo}#${number} — ${String(err.message || err).split('\n')[0]}` });
        continue;
      }
      const state = String(view.state || '').toUpperCase();
      if (state === 'OPEN' || !state) continue;
      const merged = state === 'MERGED' || Boolean(view.mergedAt);
      const where = `${repo}#${number}`;
      const row = { number, url: view.url || `https://github.com/${repo}/pull/${number}`, mergeCommit: view.mergeCommit || '' };
      const base = view.base || 'main';
      // The work bead is settled-or-not *before* the card closes (bc-t4i0x c3). The card is
      // the only thing that brings this pull request back to a later sweep — there is no
      // merged window for another repo — so a bead that cannot be closed now keeps its card
      // open and is asked about again next sweep, rather than being reported once and lost.
      let work = null;
      if (merged && bead && bead !== id) {
        try {
          work = await bd.show(ws, bead);
        } catch (err) {
          out.skipped.push({ id: bead, number, why: `could not read it — ${String(err.message || err).split('\n')[0]}` });
          continue;
        }
        if (work && String(work.status || '').toLowerCase() === 'closed') work = null;
      }
      if (work) {
        let gate = null;
        try {
          gate = await bd.closeGate(ws, bead, { reason: landedReason(row, base) });
        } catch (err) {
          gate = `could not ask whether it can be closed — ${String(err.message || err).split('\n')[0]}`;
        }
        // The card itself may be what blocks its bead; it is about to close, so it is no
        // reason to keep the bead open.
        if (gate && typeof gate === 'object' && gate.kind === 'blocked' && (gate.blockers || []).every((b) => b.id === id)) gate = null;
        if (gate) {
          out.skipped.push({ id: bead, number, why: typeof gate === 'string' ? gate : gate.reason || 'bd would refuse to close it' });
          continue;
        }
      }
      try {
        await bd.close(ws, id, merged ? `Merged ${where} on GitHub before this was answered` : `${where} was closed without merging, so there is nothing to merge`);
      } catch (err) {
        out.skipped.push({ id, number, why: `could not close the delivery question — ${String(err.message || err).split('\n')[0]}` });
        continue;
      }
      if (!merged) {
        out.retired.push({ id, number, repo, bead });
        if (bead && bead !== id) {
          await bd
            .comment(ws, bead, `Its delivery card ${id} was for ${where}, which was closed on GitHub without merging, so the sweep retired the card. Nothing says this work landed — it is ordinary work again.`)
            .catch(() => {});
        }
        continue;
      }
      out.cards.push({ id, number, repo, url: row.url });
      if (!work) continue;
      await bd.comment(ws, bead, landedNote(row, base).replace(`[#${number}]`, `[${where}]`)).catch(() => {});
      if (markMerged) await Promise.resolve(markMerged(bead)).catch(() => {});
      try {
        // `Merged #N …` kept as the reason's head — that is the shape `isMergeReason`
        // (lib/bd.js) recognises, and an epic gate turns on it — with the repo after it.
        await bd.close(ws, bead, `${landedReason(row, base)} (${repo})`, { overClaim: true });
        out.closed.push({ id: bead, title: work.title || '', number, url: row.url, sha: row.mergeCommit, questions: [id] });
      } catch (err) {
        out.skipped.push({ id: bead, number, why: `could not close it — ${String(err.message || err).split('\n')[0]}` });
      }
    }
  }
  return out;
}

/**
 * The once-per-workspace half of `crossRepoCards` — the advocate's call, after it has swept
 * every checkout with `crossRepo: false`. `owned` is every repo the workspace has a
 * checkout for (`owner/name` or bare names, compared on the name, as `foreignCard` is); a
 * card naming one of those is left to that checkout's own sweep. A card with no repo is
 * never foreign. `dir` is only whose `gh` account asks.
 */
export async function settleCrossRepo(bd, ws, dir, { owned = [], markMerged = null } = {}) {
  const repoName = (r) => String(r || '').toLowerCase().split('/').pop();
  const mine = new Set([...owned].map(repoName).filter(Boolean));
  const { by: cards, meta } = await deliveryCards(bd, ws);
  const foreign = (id) => {
    const { repo = '' } = meta.get(id) || {};
    return Boolean(repo && mine.size && !mine.has(repoName(repo)));
  };
  return crossRepoCards(bd, ws, dir, cards, meta, foreign, { markMerged });
}

/**
 * Sweep one repo. Returns what it closed and what it deliberately did not.
 *
 * `rows` exists for the tests and for a caller that has already asked GitHub this
 * minute; everything else leaves it alone and pays for the window (`pr.listMergedSince`,
 * usually one query), one `bd list` for the cards and one for the live beads.
 *
 * `key` is the repo unit this checkout is — `globex/atrium-service`, or the workspace
 * name where the workspace is the repo — and it is only ever used to ask for the conflict
 * sweep in rule 5, which is keyed the way lib/resolvers.js serialises. A caller that does
 * not know it gets the workspace's name, which is right for every single-repo workspace
 * and refused by `unitFor` for the others rather than resolved to the wrong checkout.
 */
export async function reconcileLanded(
  bd,
  ws,
  dir,
  {
    base = 'main',
    key = '',
    limit = PAGE_LIMIT,
    rows = null,
    now = Date.now(),
    land = landLocally,
    request = requestSweep,
    /**
     * Rename the window that delivered this from `QUEUED-` to `DONE-` — lib/retitle.js,
     * and the same call lib/mergequeue.js makes in `finish`. This is the door for a pull
     * request merged on github.com, which the queue never sees and so never renames, and
     * a window left saying `QUEUED-` is one still claiming to be waiting on a queue that
     * is not going to touch it. Injected, like everything else here, so a test of the
     * sweep does not need a `~/.claude` to run.
     */
    markMerged = null,
    /**
     * Ask other repos about this tracker's cards for them (`crossRepoCards`). On for a
     * caller with one checkout; the advocate turns it off for each of a workspace's
     * checkouts and runs `settleCrossRepo` once instead — see `crossRepoCards`.
     */
    crossRepo = true,
  } = {}
) {
  const out = { ok: false, reason: '', checked: 0, closed: [], cards: [], orphaned: [], skipped: [], truncated: null, landed: null, swept: null };

  const gh = await pr.available();
  if (!gh.ok) {
    out.reason = gh.reason;
    return out;
  }

  const cutoff = now - RECENT_DAYS * 86400000;
  let merged = rows;
  // Set only when this asked GitHub itself. An injected list is the caller's window and
  // not this function's, so its reach is judged by the old evidence further down: a list
  // that came back full and never reached the cutoff was decided by its own cap.
  let covered = null;
  let reachedCap = limit;
  if (!merged) {
    try {
      const fetched = await pr.listMergedSince(dir, { since: cutoff, until: now, limit, maxRows: MAX_ROWS });
      merged = fetched.rows;
      covered = fetched.complete;
      if (fetched.cap) reachedCap = fetched.cap;
    } catch (err) {
      out.reason = `gh pr list failed — ${String(err.message || err).split('\n')[0]}`;
      return out;
    }
  }

  const prefix = await prefixFor(bd, ws);
  if (!prefix) {
    // Every candidate id is built from the prefix, so without one there is nothing to
    // match and nothing to say. A tracker mid-write is the ordinary cause.
    out.reason = `cannot read an id prefix for ${ws.name}`;
    return out;
  }

  out.ok = true;
  const seen = new Map();
  const { by: cards, meta: cardMeta } = await deliveryCards(bd, ws);
  const live = await liveBeads(bd, ws);
  // bc-xl7n.254: a card filed against another repository names *that* repo's pull request
  // number, which this repo's merged list says nothing about. cl-qu8m (acme/widgets
  // #188) was closed as merged because architecture's own #188 had merged. Same rule as
  // `orphanedCards`: only a different repo *name* is foreign; no slug means no judgement.
  let slug = null;
  try {
    slug = await pr.slugFor(dir);
  } catch {
    /* without a slug nothing is judged foreign, which is the old behaviour */
  }
  const repoName = (r) => String(r || '').toLowerCase().split('/').pop();
  const foreignCard = (id) => {
    const { repo = '' } = cardMeta.get(id) || {};
    return Boolean(repo && slug && repoName(repo) !== repoName(slug));
  };
  let aged = 0;
  let oldest = null;

  for (const row of merged || []) {
    if (String(row.state || '').toUpperCase() !== 'MERGED') continue;
    if (row.mergedAt) oldest = row.mergedAt;
    // Aged out rather than dropped silently: an old merged PR whose bead is still open
    // is a different problem from the one this exists for, and the count travels back
    // so the caller can say how many it did not look at.
    if (row.mergedAt && new Date(row.mergedAt).getTime() < cutoff) {
      aged += 1;
      out.skipped.push({ number: row.number, why: `merged more than ${RECENT_DAYS} days ago` });
      continue;
    }
    out.checked += 1;

    // The questions first — see rule 3, for both halves of it. *Before* the beads,
    // because a card is what blocks the bead behind it and bd refuses that close while
    // it is open; and *outside* their loop, because a merged pull request with no bead
    // left open behind it is precisely where the card used to strand. A failure here is
    // worth reporting and is not worth abandoning the closes below for: the worst case
    // is a stale card, and a bead close will simply refuse if the dependency is really
    // what blocks it.
    const questions = [];
    for (const q of cards.get(Number(row.number)) || []) {
      // Another repo's #N, not this one's — `crossRepoCards` asks that repo (bc-yy9c0).
      if (foreignCard(q)) continue;
      try {
        await bd.close(ws, q, `Merged #${row.number} on GitHub before this was answered`);
        questions.push(q);
        out.cards.push({ id: q, number: row.number, url: row.url });
      } catch (err) {
        out.skipped.push({ id: q, number: row.number, why: `could not close the delivery question — ${String(err.message || err).split('\n')[0]}` });
      }
    }

    // And now the gate that lets the window be a fortnight at all. Every id this row
    // could resolve to is readable from the row itself; if not one of them is a bead
    // that is currently open, `beadsFor` can only come back with closed beads or with
    // nothing, and the loop under it would write nothing either way. So it is skipped
    // here instead — silently, because "a merged pull request whose beads are closed"
    // is not a state anybody needs telling about, and on a fortnight of merges it is
    // very nearly all of them. See `couldCloseSomething`.
    if (!couldCloseSomething(row, prefix, live)) continue;

    /**
     * `live: true` — this one resolve does not read the shared snapshot. bc-iaju1.10.
     *
     * Everything else that asks "which bead is this pull request for" now answers out of
     * `Bd.graph`'s per-workspace index, which is up to a minute old (see lib/beadref.js).
     * Identity does not go stale, so that is safe for a board and for a hold. **This** loop
     * is the one that turns the answer into a write, and the line directly below is why:
     * it branches on `status`, which is exactly the field a minute can change. A stale
     * `open` sends a bead that is already closed to `closeGate`; a stale `closed` skips a
     * close this sweep owed and comments nothing about it. So it pays for its own reads.
     *
     * It costs almost nothing to leave it paying: `couldCloseSomething` above has already
     * thrown out every merged pull request whose beads are all closed, which on a fortnight
     * of merges is very nearly all of them. Traced over a real poll cycle, this call site
     * spawned **zero** `bd` processes while lib/prboard.js and lib/inflight.js spawned 145.
     */
    for (const bead of await beadsFor(bd, ws, prefix, row, seen, { live: true })) {
      if (String(bead.status || '').toLowerCase() === 'closed') continue;
      if (await alreadyLanded(bd, ws, bead.id, row.number)) {
        out.skipped.push({ id: bead.id, number: row.number, why: 'it was closed on this PR once and reopened' });
        continue;
      }

      // Asked *before* the comment is written, and that order is the whole reason the
      // gate is consulted at all here. A comment saying "Landed as #42" on a bead the
      // close then refused would satisfy `alreadyLanded` on every future sweep — one
      // transient refusal would blind this to that bead permanently. `closeGate` writes
      // nothing and costs one `bd show`; see lib/bd.js for what it knows.
      //
      // `closeGate` answers `null` or an **object** — `{ kind, blockers, reason }` — and
      // the sentence is on `.reason`, which is how lib/server.js and lib/owed.js read it.
      // This file used to interpolate the object, so the one line the advocate prints
      // about a bead it could not close read `left bc-goo open — [object Object]`. A dry
      // run over the real fortnight hit it twelve times in one tick: every skip the
      // sweep reported was unreadable, which is a close cousin of not reporting it.
      //
      // The reason goes in with it, because **this sweep is what closed bc-ka5y**: an
      // epic naming twenty-three adoptees, closed as "Merged #212 as 72789c0b into main
      // on GitHub" with twenty-one of them still open. A merge is no evidence about an
      // epic's theme, so the gate refuses that close outright now (lib/bd.js) and the
      // epic comes back as a skip — which is a sentence in the advocate's report rather
      // than a classification quietly deleted.
      let gate = null;
      try {
        gate = await bd.closeGate(ws, bead.id, { reason: landedReason(row, base) });
      } catch (err) {
        gate = `could not ask whether it can be closed — ${String(err.message || err).split('\n')[0]}`;
      }
      if (gate) {
        const why = typeof gate === 'string' ? gate : gate.reason || 'bd would refuse to close it';
        out.skipped.push({ id: bead.id, number: row.number, why });
        continue;
      }

      try {
        await bd.comment(ws, bead.id, landedNote(row, base));
      } catch {
        // The comment is the record and the close is the claim. A tracker that took
        // one and not the other should still make the claim — an open bead is what
        // costs a session, and a missing comment costs a sentence.
      }
      // Before the close, for lib/mergequeue.js's reason: closing the bead is what makes
      // the window reapable, and a rename after it races the signal that closes it.
      if (markMerged) {
        try {
          await markMerged(bead.id);
        } catch {
          /* A window wearing a stale name is cosmetic; the close below is not. */
        }
      }
      try {
        await bd.close(ws, bead.id, landedReason(row, base), { overClaim: true });
        out.closed.push({ id: bead.id, title: bead.title || '', number: row.number, url: row.url, sha: row.mergeCommit || '', questions });
      } catch (err) {
        out.skipped.push({ id: bead.id, number: row.number, why: `could not close it — ${String(err.message || err).split('\n')[0]}` });
      }
    }
  }

  // Cards no window can ever resolve: the pull request they name is not in this repo.
  // After the loop, so a card that *did* match a row has already been dealt with, and
  // `known` holds every number GitHub listed in any state — an open pull request, or one
  // that aged out of the window, is not a candidate however unlike a merge it looks.
  // Which repo this checkout is, for a caller that sweeps several and then asks the rest.
  out.slug = slug;
  if (crossRepo) {
    // Kept apart from `cards`/`closed`: those two trigger a fast-forward of *this*
    // checkout and a conflict sweep of *this* repo, and another repo's merge is neither.
    const settled = await crossRepoCards(bd, ws, dir, cards, cardMeta, foreignCard, { markMerged });
    out.foreign = { cards: settled.cards, closed: settled.closed, retired: settled.retired };
    out.skipped.push(...settled.skipped);
  }

  {
    const known = new Set((merged || []).map((r) => Number(r.number)));
    const orphans = await orphanedCards(bd, ws, dir, cards, cardMeta, known);
    out.orphaned.push(...orphans.closed);
    out.skipped.push(...orphans.skipped);
  }

  // The window closed under us, and that is the one failure this sweep cannot see from
  // the inside. Everything older than the oldest row it saw is then not merely unswept
  // this tick — it is unswept for good, because the next tick asks about a window that
  // has moved further forward. bc-8ug and bc-jin are what fell through it. Nothing is
  // guessed and nothing extra is asked for: this is a report, and what to do about it
  // belongs to whoever reads it.
  //
  // Two ways to know, because there are two ways in. When this asked GitHub itself,
  // `pr.listMergedSince` knows outright whether it covered the span it was given —
  // `MAX_ROWS`, or a slice too narrow to halve. When the rows were handed in, that is
  // the caller's window and the only evidence available is the shape of the list: full
  // to its limit and never reaching the cutoff means the limit decided.
  const short = covered === null ? (merged || []).length >= limit && aged === 0 : !covered;
  if (short && oldest) {
    out.truncated = { limit: reachedCap, oldest, days: Math.max(0, Math.round((now - new Date(oldest).getTime()) / 86400000)) };
  }

  // And bring this Mac up to what GitHub has — rule 4 in the header. Last, after every
  // write to the tracker, because the tracker is the part that matters and a git that
  // will not answer must not cost a bead its close. Wrapped for the same reason: a
  // fetch fails on a laptop with no network, and a sweep that closed six beads has
  // succeeded whatever the checkout then did.
  if (out.closed.length || out.cards.length) {
    try {
      out.landed = await land(dir, base);
    } catch (err) {
      out.landed = { fetched: false, advanced: false, note: `could not bring local ${base} up — ${String(err.message || err).split('\n')[0]}` };
    }

    // And rule 5. The number is the highest pull request this sweep closed something
    // over, which in a repo is the merge that moved the base last — the one the
    // resolver's brief should name, and the one candidate a sweep can skip outright.
    // Everything else about which branches conflict is asked of GitHub at sweep time,
    // so an approximate `after` costs nothing and a wrong one would only cost a sweep
    // re-reading a pull request that is already merged.
    const numbers = [...out.closed, ...out.cards].map((r) => Number(r.number)).filter((n) => Number.isInteger(n) && n > 0);
    out.swept = request({
      workspace: ws.name,
      key: key || ws.name,
      number: numbers.length ? Math.max(...numbers) : null,
      base,
      why: `a merge on github.com in ${key || ws.name}`,
    });
  }

  return out;
}

/**
 * One line for the log and the card. Empty when the sweep did nothing worth saying.
 *
 * Cards get their own clause rather than being folded into the bead count, because they
 * are the half that can now happen *alone*: a merged pull request with nothing open
 * behind it closes a card and no bead, and a summary that only counted beads would say
 * nothing at all about the tick that finally cleared the phone.
 */
export function describeLanded(result) {
  if (!result.ok) return result.reason ? `landed sweep skipped — ${result.reason}` : '';
  const cards = result.cards || [];
  const parts = [];
  if (result.closed.length) {
    const named = result.closed.map((c) => `${c.id} (#${c.number})`).join(', ');
    parts.push(`closed ${result.closed.length} bead${result.closed.length === 1 ? '' : 's'} merged on GitHub — ${named}`);
  }
  if (cards.length) {
    const named = cards.map((c) => `${c.id} (#${c.number})`).join(', ');
    parts.push(
      `${parts.length ? 'and ' : 'closed '}${cards.length} stale delivery card${cards.length === 1 ? '' : 's'}${parts.length ? '' : ' for a pull request already merged'} — ${named}`
    );
  }
  const orphaned = result.orphaned || [];
  if (orphaned.length) {
    const named = orphaned.map((c) => `${c.id} (#${c.number})`).join(', ');
    parts.push(
      `${parts.length ? 'and ' : 'closed '}${orphaned.length} delivery card${orphaned.length === 1 ? '' : 's'} whose pull request is not in this repo — ${named}`
    );
  }
  // bc-yy9c0: cards for pull requests in another repo, read from that repo.
  const foreign = result.foreign || {};
  const fCards = [...(foreign.cards || []), ...(foreign.retired || [])];
  if (fCards.length) {
    const named = fCards.map((c) => `${c.id} (${c.repo ? `${c.repo}#` : '#'}${c.number})`).join(', ');
    const beads = (foreign.closed || []).length;
    parts.push(
      `${parts.length ? 'and ' : 'closed '}${fCards.length} delivery card${fCards.length === 1 ? '' : 's'} for another repo's pull request` +
        `${beads ? ` (and ${beads} work bead${beads === 1 ? '' : 's'} it merged)` : ''} — ${named}`
    );
  }
  if (result.truncated && parts.length) parts.push(describeTruncation(result.truncated));
  return parts.join(', ');
}

/**
 * How far back the sweep actually reached, when the cap decided it and not the cutoff.
 *
 * Its own export because it belongs on two different clocks. `describeLanded` says what
 * one tick did and is written whenever a tick did something; this is a standing state —
 * true every ten minutes until the repo quietens down or the cap moves — so the caller
 * that logs it should log it when it *changes*, not when it holds. See lib/advocate.js.
 */
export function describeTruncation(t) {
  if (!t) return '';
  const reach = t.days <= 0 ? 'less than a day back' : `${t.days} day${t.days === 1 ? '' : 's'} back`;
  return (
    `the query cap of ${t.limit} was reached before the ${RECENT_DAYS}-day window — ` +
    `nothing merged earlier than ${String(t.oldest).slice(0, 10)} (${reach}) was looked at, ` +
    `and nothing will look at it later either`
  );
}

/** For the tests, and for anything that wants to state the window rather than assume it. */
export const windowDays = () => RECENT_DAYS;
