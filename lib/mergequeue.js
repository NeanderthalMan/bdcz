/**
 * The tick — one pass over the merge queue, in the daemon.
 *
 * lib/mergeadvocate.js decides; this does. One function, called once per workspace per
 * poll cycle, that walks the open merge-beads and moves each one exactly one step:
 * downmerge, wait, merge, or hand over. Then it stops. Nothing here blocks on a check
 * that is still running, and that is the shape rather than an optimisation — see below.
 *
 * ## Why it does not wait
 *
 * `bin/deliver.js` waited: `pr.settle` polls for up to five minutes and the worker sat
 * there. That was correct for a process whose only job was one pull request. A daemon
 * tick serving every workspace cannot spend five minutes on one branch, and it does not
 * need to: the next tick is a minute away and the pull request will still be there. So a
 * branch whose checks are pending is left exactly where it is, **without spending an
 * attempt**, and looked at again next time. The queue is a state machine driven by
 * GitHub's own state, not a procedure with waits in it.
 *
 * That is also what makes the retry budget mean something. `MAX_ATTEMPTS` counts
 * *refusals* — things that will not fix themselves by being looked at again — and never
 * counts waits. A pull request can sit in the queue for an hour of pending checks and
 * still have all three of its attempts.
 *
 * ## The six outcomes
 *
 * Per merge-bead, in this order, because each one makes the next meaningful:
 *
 * 1. **Gone** — the pull request is merged or closed already, on github.com or by a tap.
 *    Nothing to do but finish the bookkeeping the merge would have done: close both
 *    beads. A queue that treated this as an error would strand every pull request Adam
 *    merged from his phone.
 * 2. **Behind** — the base has moved. `pr.updateBranch` asks GitHub to merge it in, which
 *    is the downmerge, and the tick ends there: the checks are now re-running against
 *    what is actually going to land, and judging the old ones would be judging a diff
 *    that no longer exists.
 *
 *    **Unless the repo said not to wait** — `trustChecksAcrossDownmerge`, bc-kbvhg. Where
 *    it is on, a downmerge GitHub put in with no conflict, on a branch already passing,
 *    carries straight on to the verdict below and merges on this tick. The cost it
 *    removes is real and measured: `MAX_DOWNMERGES` is 3 and `main` here takes about
 *    forty merges a day, so a branch can pay for three whole gate runs over a diff that
 *    never changed. The risk it takes is bc-rcrt's, and lib/spaces.js argues it where the
 *    switch lives.
 * 3. **Unreviewed** — where a workspace asks for a review, nothing merges until one has
 *    happened: no verdict is a wait, a reviewer's comments open the worker's window
 *    again, and a refusal or the round cap becomes a card. lib/reviewgate.js, bc-36xx.4.
 * 4. **Conflicted** — the downmerge will not go in on its own. This is the one case that
 *    needs an agent, and it gets a resolver window through lib/resolvers.js, which owns
 *    one-window-per-pull-request and the two-at-a-time cap. And exactly one window: a
 *    resolver that ends with the branch still conflicting has *declined* it, which is an
 *    ending its brief offers it, and that is a refusal like any other rather than a reason
 *    to open the next one — bc-5mdsw, and `declined` in lib/mergebead.js.
 * 5. **Pending** — nothing has spoken. Leave it.
 * 6. **A verdict** — `gateVerdict` in lib/mergeadvocate.js. Merge, or record the refusal
 *    and let the attempt count carry it towards a card.
 *
 * ## What it must not become
 *
 * The merge itself goes through the existing door (`pr.merge`, the same call the button
 * on the phone makes) and the deploy is not this module's business at all: a merge to
 * `origin/main` is picked up by the settle window in lib/release.js, which already
 * debounces four merges into one deploy. A queue in front of a deploy that works must not
 * grow a second one.
 */
import { baselineNote, cardedFor, failureNote, gateVerdict, queueFor, strandedPrs } from './mergeadvocate.js';
import {
  integrityState,
  MAX_ATTEMPTS,
  MAX_RECLAIMS,
  MERGE_ASSIGNEE,
  MERGE_LABEL,
  mergeSpec,
  queueState,
  refusalKey,
  reviewEscalation,
  reviewState,
  vetoOwed,
  vetoRound,
  withQueueBlock,
  withReviewBlock,
} from './mergebead.js';
import { DELIVERY_LABEL, parseDelivery } from './delivery.js';
import { judgeReview, reviewGated, reviewRefusal } from './reviewgate.js';
import { integrityGated, integrityHold } from './integrityaudit.js';
import { REVIEW_ADVOCATE, approvalComment, approvalNote, approvedReview } from './reviewadvocate.js';
import { freshVerdict, inlineComments, reviewFromVerdict, threadIdsFor } from './reviewsync.js';
import { fileReviewFollowUp, followUpFrom, followUpOwed, followUpSentence } from './reviewfollowup.js';
import { advocatedRootOver } from './followupnudge.js';
import { homeIn } from './homing.js';
import { oweClose } from './owed.js';
import { approvalHold, approvalRefusal } from './approval.js';
import { exemptFrom, holdRefusal } from './redbase.js';
import { git, gitCode, ok } from './gitref.js';
import { carriesAnsweredClose } from './answeredclose.js';
import { toQuestion } from './decision.js';
import { answerFromComments } from './beadanswer.js';
import { DEAD_BASE_FIELDS, gitEnvIn } from './pr.js';
import { foldBranch, planFold } from './changesets.js';
import { claimRefusal } from './claimgate.js';
import { REFUSAL_LABEL, refusalComment } from './capa.js';
import { supersededBy } from './superseded.js';

/**
 * How many merge-beads one tick will act on.
 *
 * Two — and it is no longer what keeps a merge honest, so read this before changing it.
 *
 * Every merge moves the base under every other branch in the queue, so a second merge on
 * the same base in the same tick would be judged on checks that ran before the first one
 * landed: the stale-baseline problem this whole queue exists to fix, reintroduced inside a
 * single pass (bc-rcrt.3). This number used to be the whole of the answer — "small enough
 * that the second one is looked at again before a third goes out" — and it was not an
 * answer: it bounded how many untested combinations went out, it did not stop one.
 *
 * **What stops it now is `movedBases` in the loop below.** Once a tick has merged into a
 * repo's base, anything else queued on that same base is downmerged — on its base's turn,
 * see `DOWNMERGE_ONE_AT_A_TIME` — instead of merged, and waits for its checks to run
 * against what just landed. So on one base a tick merges
 * one branch; the second slot is for a *different* repo or base, which a workspace of
 * forty repos (globex) has plenty of and a merge into one cannot make stale.
 *
 * **Why not simply 1**, which the bead offered as the other way to close it. When it was
 * offered the ordinary merge path never asked whether a green branch's base had moved
 * (`mergeStateStatus` never reads `BEHIND` on an unprotected repo), so 1 would only have
 * moved the untested merge to the next tick, thirty seconds later. It asks now — the one
 * gate just above the merge covers both the base this tick moved (`movedBases`) and
 * anything that landed since the checks fired across ticks (`landedSince`, bc-rcrt.4/.5)
 * — so 1 would buy nothing that gate does not already give, and it would halve the drain
 * rate of a multi-repo workspace for a hazard that does not exist across repos.
 *
 * Reads and downmerges are not merges and are not counted against it — but downmerges have
 * their own, stricter rule now: see `DOWNMERGE_ONE_AT_A_TIME` below.
 */
export const MERGES_PER_TICK = 2;

/**
 * How far back the strand report looks, and why it is a number at all — bc-uxrix.
 *
 * It used to take `lib/pr.js`'s default of 40 by saying nothing, and `gh pr list` sorts
 * newest first. Measured on olduser/beadcause on 2026-08-24: 75 open pull requests, of which
 * the query returned #656..#699 — so 35 of them could not be reported as stranded whatever
 * state they were in, and the 35 were the *oldest*, which is precisely where a strand
 * accumulates. The tick's own line ("1 open with no merge-bead") read as a complete count
 * and was not one, which is the failure `strandedPrs` exists to end wearing a different hat.
 *
 * Two hundred because the cost is one `gh pr list` per repo per sweep either way — the
 * limit is on the query, not on a second round trip — and because no repository here has
 * been within a factor of two of it. It is a ceiling rather than a window, and unlike the
 * old one the sweep **says when it hits it**: a report that reached its own bound and
 * presented the result as the whole answer is the exact bug being fixed, so reproducing it
 * one order of magnitude higher would be no fix at all.
 */
export const STRAND_SCAN_MAX = 200;

/**
 * One downmerge per base at a time — the next pull request in line, and nobody else
 * (bc-lkddg).
 *
 * A downmerge is a push, and a push starts a CI run: four shards on one or two
 * self-hosted runners on this Mac. The queue used to bring the base into every branch
 * that needed it in the same tick, so one change to `main` — or the red-main hold lifting
 * — cost ~50 runs at once ("57 downmerged"; 2026-09-30, after #105), and `main`'s own run,
 * the one the hold was waiting on, queued behind all of them. Adam: "only downmerge main
 * into the next PR at a time."
 *
 * So a base has a **turn**, held by at most one branch: the one the queue last brought the
 * base into (or re-ran cancelled checks for), and also any branch whose checks are simply
 * still running. While a base has a holder, every other branch on it that would have been
 * downmerged waits instead — untouched, and counted as nothing: no attempt, no downmerge.
 * `out.turn` lists them and the tick's line names the holder.
 *
 * **The holder is stamped (`turnAt`) and sorted first**, which is what makes "next in line"
 * true across ticks rather than only within one: the loop is in bead-id order, and without
 * the stamp a branch downmerged last tick that sorts late would be overtaken by an earlier
 * one asking for a downmerge of its own. The stamp is released the moment the holder's
 * checks stop running — it then merges, is refused, or is judged stale — and the next
 * branch takes the turn in that same tick.
 *
 * **Merges are unaffected.** A branch that is green and current still merges whoever holds
 * the turn; only the pushes that start CI are serialised. And one base's turn says nothing
 * about another's, so a workspace of forty repos still downmerges forty ways at once.
 */
export const DOWNMERGE_ONE_AT_A_TIME = true;

/**
 * How many times one pull request will be downmerged before it is judged as it stands.
 *
 * See the `BEHIND` branch below for the argument. Three, for the same reason
 * `MAX_ATTEMPTS` is three: the thing being waited for either resolves within a tick or
 * two or is not going to, and past that the wait has stopped being a wait.
 *
 * **What it bounds is the asks, and the stale arm keeps successes and refusals apart**
 * (bc-johbj): `state.downmerges + state.downmergeRefusals` is what is compared against
 * this, so a standing refusal cannot spend a GitHub write every tick for ever, while
 * `downmerges` still means only the times the base actually went in. Three of *those* is
 * a branch that was unlucky; three refusals is usually the environment, and the two must
 * not be reported with the same sentence.
 */
export const MAX_DOWNMERGES = 3;

/**
 * Is every file a red check names outside the pull request's own diff — bc-dgx7.210.
 *
 * On #454 the queue said three times "this failure came in with this branch" for a
 * failure in lib/landed.js, which the branch never touched: it held the old copy of a file
 * `main` had since fixed. A branch cannot have broken a file it does not change, so a red
 * check whose log names source files and none of them is in `git diff main...branch` is
 * the base's, carried in by a stale merge — and the remedy is the base, brought in and
 * tested again, not an attempt. Pure, for the tests.
 *
 * Conservative in the direction that costs least: no path in the excerpt, or any path
 * that IS in the diff, answers false and the refusal stands as it was.
 */
export function failureOutsideDiff(failure, touched) {
  const diff = new Set((touched || []).map((f) => String(f)));
  if (!diff.size) return false;
  const named = new Set();
  for (const line of Array.isArray(failure) ? failure : [String(failure || '')]) {
    for (const m of String(line).matchAll(/(?:^|[\s('"`=])((?:[\w.-]+\/)+[\w.-]+\.(?:m?js|cjs|ts|tsx|json|sh|py|md))(?::\d+)?/g)) {
      named.add(m[1].replace(/^\.\//, ''));
    }
  }
  if (!named.size) return false;
  return [...named].every((f) => !diff.has(f));
}


/**
 * Once `MAX_DOWNMERGES` is spent, how long before the queue asks GitHub again anyway —
 * bc-xl7n.144.
 *
 * The bound above is right and stays right: a standing refusal must not cost a write
 * every tick for ever. What was missing is a way *back*. `downmerges: 0` used to be
 * written in exactly two places — a merge-bead's creation and a fresh admit — and a bead
 * held on the stale arm got neither, so a branch exhausted on something that has since
 * stopped being true (bc-johbj: twelve pull requests refused with a flat 404 from the
 * wrong `gh` account, all twelve still holding when the account was fixed) sat there
 * for ever with no route back short of a hand repair.
 *
 * So the exhausted arm keeps asking — once per this interval, rather than never again.
 * That is the whole of what "the condition cleared" is allowed to mean here: not a
 * changed refusal reason (a standing 404 gives byte-identical text every time, which is
 * exactly the case that needs rescuing) and not a successful downmerge elsewhere
 * (deadlocks precisely when every queued branch is exhausted at once, which is the
 * shape an environmental failure actually produces). A clock has neither problem: every
 * exhausted bead reprobes on its own schedule, whether or not any other branch ever
 * moves. Thirty minutes is long enough that the cost is a write every half hour rather
 * than every tick, and short enough that a repaired environment is noticed the same day
 * rather than needing bc-xl7n.143's hand repair again.
 */
export const REPROBE_INTERVAL_MS = 30 * 60 * 1000;

/**
 * How many commits the base has that this branch does not — measured in the checkout
 * rather than asked of GitHub. bc-xl7n.121.
 *
 * `mergeStateStatus` is GitHub's **mergeability** field, and `BEHIND` there does not mean
 * "the base has moved". It means "the base has moved *and this repository refuses a merge
 * until you update*", which is only ever true under a branch-protection rule requiring
 * branches to be up to date. `NeanderthalMan/beadcause` has no protection at all — `gh api
 * repos/NeanderthalMan/beadcause/branches/main/protection` answers *403 Upgrade to GitHub Pro*,
 * because a private repo on a free plan cannot carry a protection rule (on `olduser/beadcause`,
 * the home until 2026-09-18, the same call was a *404 Branch not protected*) — so
 * GitHub reports `CLEAN` however far a branch drifts, and the `BEHIND` arm below has
 * therefore never executed once here: `grep -c "brought .* into "` over 209,308 lines of
 * the daemon log is **0**. That is why the stale branch's promised remedy never ran, and
 * why twelve pull requests were held on it for five days.
 *
 * `rev-list --count <head>..<base>` carries no such condition. It is the git relationship
 * the stale docblock actually reasons about — *is there anything to bring in* — and both
 * readings are kept because they answer different questions. Nothing here replaces the
 * `BEHIND` arm: a repo that does require branches to be current still says so through
 * GitHub, and turning every queued branch on an unprotected repo into a downmerge is the
 * failure `MAX_DOWNMERGES` was written about, on a `main` that moves twenty times an hour.
 *
 * **`null` is "could not tell", and it is not zero.** A head this checkout has never
 * fetched, a base ref that is not here, a directory that is not a repository — the caller
 * waits rather than acts, for the same reason an unreadable stamp leaves the stale
 * question unasked. Acting on a guess is the direction that spends GitHub writes on a
 * branch there is nothing to do for.
 */
export async function behindBase(dir, head, base) {
  const tip = String(head || '').trim();
  const name = String(base || '').trim();
  if (!dir || !tip || !name) return null;
  // The commit has to be here before it can be measured against anything, and `cat-file
  // -e` answers that with an exit code rather than a throw — `gitCode`, lib/gitref.js.
  const present = await gitCode(dir, ['cat-file', '-e', `${tip}^{commit}`]);
  if (present.code !== 0) return null;
  // origin's copy of the base first, for `pickBase`'s reason in lib/notinmain.js: local
  // `main` on a Mac running twenty sessions is routinely behind the thing it is being
  // compared against, and answering from it would under-report every time.
  for (const ref of [`refs/remotes/origin/${name}`, `refs/heads/${name}`]) {
    const out = await ok(git(dir, ['rev-list', '--count', `${tip}..${ref}`]));
    if (out === null) continue;
    const n = Number(String(out).trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * How often one checkout's refs are worth re-reading — bc-xl7n.164.
 *
 * The same two minutes `FETCH_MS` holds in lib/prboard.js, which fetches this same
 * checkout for its own reasons: below that floor a fetch is nearly always a round trip
 * that transfers nothing, and the cost is not the bytes but the ref-store locks, in a
 * repository whose worktrees number in the hundreds. Well under `REPROBE_INTERVAL_MS`, so
 * a branch due for a re-probe is never the thing this floor makes wait.
 */
const REFRESH_FLOOR_MS = 120_000;

/**
 * When each checkout was last fetched, and what happened — keyed by directory, because a
 * workspace of forty repos has forty origins. Module-level on purpose: the sweep's own memo
 * bounds a tick and this is what bounds the ticks, which is the half `fetchHeads` below
 * would otherwise leave to luck. Injectable there so a suite brings its own.
 */
const lastRefresh = new Map();

/**
 * Bring origin's branch refs into this checkout — bc-xl7n.164.
 *
 * `behindBase` above answers `null` for a head this checkout has never fetched and the
 * caller waits, which is right on its own terms: acting on a guess spends a GitHub write
 * on a branch there may be nothing to do for. What was missing is that **nothing on this
 * path ever fetched**, so "could not tell" was a permanent answer rather than a one-tick
 * one — and the stale hold's only promised remedy is the downmerge that the null skips.
 *
 * Measured on 2026-09-20, one tick: 6 downmerged, 28 held on checks older than the base.
 * Every one of the six was logged by *worktree name* — a session was sitting on the
 * branch, so its head was present and the drift was computable — and the 28 were named by
 * pull request number alone. A dry-run fetch from the main checkout listed all of their
 * heads as pending. Worktrees here are retired routinely, so "the head happens to be
 * local" is a condition that expires on every branch eventually.
 *
 * **One fetch, not one per branch.** This updates every remote-tracking ref in a single
 * round trip — 33 were pending on that dry run — where asking for each pull request's head
 * separately would be 28 network reads a tick for the same answer. The caller runs it at
 * most once per checkout per tick, and only when a branch actually could not be measured:
 * a tick with every head present does not reach it at all, and an incremental refresh that
 * finds nothing new transfers nothing.
 *
 * `--no-write-fetch-head` because twenty sessions share this ref store and `FETCH_HEAD` is
 * one file all of them would be writing; nothing here reads it. Remote-tracking refs are
 * the whole of what this touches — no local branch, no working tree, and no `--prune`,
 * which would delete refs on the strength of one read of a remote that may simply have
 * been unreachable. `refreshRemote` in lib/prboard.js is the same act on the same checkout
 * for the same reason and states the safety the same way; the difference is that it wants
 * only the *base* ref and this wants the heads, so it can name a ref and this cannot.
 *
 * **Refreshing the base matters as much as the head**, which is why this is a whole fetch
 * rather than the narrower `fetch origin <sha>`. `behindBase` counts `<head>..origin/<base>`,
 * so a stale `origin/main` under-reports the drift and can answer a confident `0` for a
 * branch that is genuinely behind — the same silent hold in a new disguise. One fetch
 * answers both halves.
 *
 * **The worst case, and it is guarded rather than merely stated.** A head that is on no
 * origin ref at all — a fork, or a branch deleted under an open pull request — cannot be
 * fixed by fetching, so such a branch asks for this every tick for as long as it is
 * queued, and the sweep's own memo only bounds it *within* one tick. At the default
 * `pollSeconds` of 30 that is 120 whole-ref-store fetches an hour, in a checkout better
 * than a hundred worktrees share; `refreshRemote` in lib/prboard.js keeps a `lastFetch`
 * map against exactly that, and holds a single ref to one fetch every two minutes. So this
 * keeps the same floor, for the same reason and at the same cadence.
 *
 * **A fetch moments ago is an answer, not a miss.** Inside the floor this reports what it
 * reported then rather than a flat `false`: the caller's question is whether origin is as
 * current as a fetch would make it, and thirty seconds after a successful one it is. That
 * is what keeps the tick's sentence honest — a head still absent against a freshly-read
 * origin is a head that is genuinely not there, and saying "could not refresh origin"
 * about it would send a reader after the wrong thing. The stamp is kept whether the fetch
 * worked or not, so an unreachable remote is asked once per floor rather than once per
 * tick, and the failure is what later callers are told.
 */
export async function fetchHeads(dir, { now = Date.now(), floorMs = REFRESH_FLOOR_MS, seen = lastRefresh } = {}) {
  if (!dir) return false;
  const last = seen.get(dir);
  if (last && now - last.at < floorMs) return last.ok;
  const { code } = await gitCode(dir, ['fetch', '--quiet', '--no-write-fetch-head', 'origin'], {
    env: await gitEnvIn(dir).catch(() => undefined),
  });
  const ok = code === 0;
  seen.set(dir, { at: now, ok });
  return ok;
}

/**
 * How many commits have landed on `base` since `since` that `head` does not already
 * carry — bc-rcrt.4, and the question the ordinary merge path never used to ask.
 *
 * A green branch's checks are a verdict on the branch merged with the base *as it stood
 * when they fired* (`fired`, lib/pr.js). Being behind the base is not by itself a problem
 * — a push after the base moved builds a fresh merge ref, so its run already saw every
 * commit that was there — which is why `behindBase` alone is the wrong gate and turning it
 * on for every green branch is the failure `MAX_DOWNMERGES` was written about. What makes
 * a verdict out of date is narrower: a commit on the base, not in the branch, that arrived
 * *after* the run began. That is the combination nothing tested.
 *
 * **Arrived is read as committer time**, which GitHub stamps at the moment of a merge,
 * squash or rebase through a pull request — the only door into `main` here — on the same
 * clock that stamped the check's start. A direct push of a commit made earlier and pushed
 * later can read as older than it is, which errs towards merging, i.e. the behaviour this
 * replaced; it cannot err towards a needless downmerge.
 *
 * **It fetches first.** A daemon's checkout is not fetched by anything on this path, so
 * `origin/<base>` there can predate the very merge this is looking for — including one
 * this same tick just made, which is what lets this subsume the within-a-tick case rather
 * than depend on the tick remembering it. The pull request's head comes along too
 * (`refs/pull/N/head`, lib/candidate.js's reason), because a head this checkout has never
 * seen cannot be measured against anything. A fetch that fails is not fatal: the reading
 * is taken from whatever is here, which can only under-report.
 *
 * **`null` is "could not tell"** — no start time, no head, no base ref — and the caller
 * treats it as it always did: merge on the checks it has, and say so.
 */
export async function landedSince(dir, { head, base, number = null, since } = {}) {
  const tip = String(head || '').trim();
  const name = String(base || '').trim();
  const from = Date.parse(String(since || ''));
  if (!dir || !tip || !name || !Number.isFinite(from)) return null;
  const refs = [name];
  if (number) refs.push(`refs/pull/${number}/head`);
  await gitCode(dir, ['fetch', '--quiet', '--no-write-fetch-head', 'origin', ...refs], {
    env: await gitEnvIn(dir).catch(() => undefined),
  }).catch(() => null);
  const present = await gitCode(dir, ['cat-file', '-e', `${tip}^{commit}`]);
  if (present.code !== 0) return null;
  for (const ref of [`refs/remotes/origin/${name}`, `refs/heads/${name}`]) {
    const out = await ok(git(dir, ['log', '--format=%ct', `${tip}..${ref}`]));
    if (out === null) continue;
    const cutoff = Math.floor(from / 1000);
    return String(out)
      .split('\n')
      .map((line) => Number(line.trim()))
      .filter((t) => Number.isFinite(t) && t > 0 && t > cutoff).length;
  }
  return null;
}

const first = (err) => String(err?.message || err || '').split('\n')[0];
const iso = () => new Date().toISOString();

/**
 * One pass. Returns what happened, in a shape the advocate's note is built from and a
 * test can assert without a network.
 *
 * Everything effectful arrives as an argument, for `sweepInMain`'s reason in lib/inmain.js
 * and `workPromptFor`'s in lib/session.js: what is under test here is a decision procedure
 * that merges to `main`, and a test must be able to drive every branch of it without a
 * checkout, a tracker or GitHub.
 *
 * - `bd` — the tracker (lib/bd.js), for the rows, the notes and the two closes.
 * - `resolve(spec)` — the checkout a pull request's `gh` calls must run in, or a sentence
 *   saying why there isn't one. In a workspace of forty repos this is the whole of
 *   bc-l853.6: `gh pr merge 123` in the wrong checkout merges a different repo's #123,
 *   and it does not fail while doing it.
 * - `prApi` — lib/pr.js, injected so a test can hand back states rather than mock a
 *   process.
 * - `openResolver(entry, dir)` — a resolver window on a conflicted branch. Truthy when one
 *   opened; the bead is marked `resolving` so the queue leaves it alone until it is not.
 * - `resolverOn(entry)` — and the other end of it: is a resolver *still* on this pull
 *   request, live or in line for one of the two slots? lib/resolvers.js is the answer and
 *   the daemon is the only process that may hold it, which is why this arrives as a
 *   function rather than an import. `false` on a branch that still conflicts is the one
 *   thing `resolving` cannot say by itself — the window ended without making the branch
 *   mergeable — and it is what turns a stand-down into a spent attempt (bc-5mdsw). Not
 *   wired, and the branch is simply left flagged, exactly as it was before.
 * - `openAnswer(entry, dir)` — the worker again, on a pull request its reviewer has
 *   commented on (`openReviewAnswerSession`, lib/session.js). Truthy when one opened, or
 *   when this Mac is at its cap and it is in line; the same three-answers-count reading
 *   `openResolver` documents, because it is the same registry.
 * - `openReview(entry, dir, outcome)` — the reviewer, on a pull request nothing has judged yet
 *   (`openReviewAdvocateSession`, lib/session.js). The same registry and the same reading
 *   again, and it is the *other half* of `openAnswer`: between them they are the whole
 *   review loop, one window at a time per pull request whichever of them opened it.
 *   `outcome` is the gate's own decision, passed on because `outcome.why` is the sentence
 *   the window is opened *because* — "nothing has reviewed this pull request yet" and "the
 *   worker has answered every comment from round 1" are two very different briefs, and the
 *   gate is the only thing that already knows which one this is.
 * - `openVeto(entry, dir, why)` — the worker again, on a pull request its reviewer **vetoed**
 *   (bc-36xx.35, Adam's answer to bc-i9nz7): the same answer door as `openAnswer`, briefed
 *   that the loop is over and the card is with Adam. Opened beside the card rather than
 *   instead of it, and **once** per vetoed round — `vetoedRound` in the queue block is the
 *   record. `true` when a window went up, `'queued'` when it is in line (both recorded),
 *   `'busy'` when another window already holds this pull request (typically the reviewer
 *   that just wrote the veto, still open), and falsy when nothing could be opened; the last
 *   two leave it owed for the card pass to try again.
 * - `raise(entry, why, opts)` — hand it to Adam. lib/mergeadvocate.js's failure path.
 *   `opts.stranded` (with `opts.into`) marks a pull request that already merged into a
 *   dead base; its card offers no Merge — see `strandedBody` in lib/mergeraise.js.
 * - `afterMerge(entry, landed, dir)` — the sweep and the local `main`, which are
 *   lib/mergesweep.js's and lib/prboard.js's and belong to whatever wired this up.
 * - `markMerged(beadId)` — rename the window that delivered this branch from `QUEUED-`
 *   to `DONE-`, which is lib/retitle.js. Injected rather than imported for the reason
 *   everything else here is: a test asserting the queue said "this landed" should not
 *   have to own a `~/.claude` directory to hear it.
 * - `tellAdvocate({ root, title, followUp, spec, issue })` — the Effort Advocate of the root a review
 *   follow-up was just filed under, told that it is there (bc-9ntye.3, `tellEffortAdvocate`
 *   in lib/followupnudge.js). Injected for `markMerged`'s reason one step stronger: the
 *   real one types into an iTerm window, and a suite that merged a fake pull request must
 *   never be able to reach a session on Adam's Mac. Called on the few merges that actually
 *   filed a follow-up under an *advocated* root, and on no others — see `askAdvocate`.
 * - `announceLanding(spec, issue, { landed, findings })` — the phone's landed card
 *   (`landedEvent`, lib/news.js), told once this merge's review follow-up — if it filed
 *   one — has a bead id to name. **Not `afterMerge`, on purpose, and that is bc-9ntye.5**:
 *   `afterMerge` fires above, before `finish` runs, and `finish` is where a follow-up is
 *   filed and `findings` is minted — so a card built in `afterMerge` cannot say where an
 *   open finding went. Called from inside `finish`, once, only on the path that merges
 *   through the queue: a pull request Adam merged himself from GitHub or the phone does
 *   not get one either way, which is unchanged — that door was never wired to `afterMerge`
 *   and stays that way, for the reason in lib/server.js's own comment on it (a tap of
 *   yours must not chime for it).
 * - `holdFor(spec, where)` — is this pull request's base red, and is somebody fixing it?
 *   lib/redbase.js, and the reason it is a *function* of the spec rather than a flag on
 *   the sweep: "the base is red" is a fact about one repository on one branch, and a
 *   workspace of forty checkouts has forty independent answers. Asked here, at the point
 *   a merge is about to be judged, so the reading is taken exactly where the harm is and
 *   costs nothing at all in a workspace with an empty queue.
 * - `owner` — whose pull request this is, for the sentences a folded-in review verdict
 *   carries onto GitHub (`approvalNote`, `approvalComment`, lib/reviewadvocate.js): "Adam
 *   has not read this diff" and its like. Not asked of anything on the happy path where no
 *   verdict is waiting to be folded in.
 */
/**
 * How long a carded pull request is left alone between re-askings — bc-91srt.
 *
 * Ten minutes, and the number is about what it is watching rather than about cost alone.
 * A card's reason lapses on the world's schedule: a check run finishes, a base is
 * repaired, a resolver pushes. None of that happens at tick resolution, so asking every
 * minute buys nothing and spends a GitHub round trip per card per workspace to learn the
 * same answer ten times over.
 *
 * It is also what makes `anyQueued` safe to widen. That gate now answers *yes* while any
 * card exists, which is what makes the reclaim reachable at all; this is the bound that
 * stops the honest answer becoming a busy loop.
 */
const RECLAIM_COOLDOWN_MS = 10 * 60 * 1000;

/** The default `suiteCache` — one per process, trimmed to `SUITE_CACHE_MAX` entries. */
const SUITE_CACHE = new Map();
const SUITE_CACHE_MAX = 200;

/**
 * The suites behind a red check, judged against the base's tip — bc-ip8t0.69.
 *
 * `gateVerdict` compares check names, and `main`'s `test` check runs only the suites its
 * push touched, so a suite can be red on `main` while `main` reports green — and a pull
 * request that runs the whole roster is then blamed for it. This asks the question one
 * level down: which suites did the branch's run fail (`prApi.failedSuites`, from the
 * whole log), and are those red on the tip of the base too (`prApi.suitesOnBaseTip`,
 * which runs them there)? The answer is `gateVerdict`'s `suites` input.
 *
 * `null` whenever the question could not be asked in full — no reader wired, a red check
 * whose log named no suites, too many suites, no worktree — and `null` leaves the verdict
 * exactly as it was, the strict rule by name. Pure plumbing; the decision is
 * `suitesOnBase` in lib/mergeadvocate.js.
 */
export async function suiteJudgement(prApi, dir, base, view, broke) {
  if (typeof prApi?.failedSuites !== 'function' || typeof prApi?.suitesOnBaseTip !== 'function') return null;
  const jobs = await prApi.failedSuites(dir, view?.checks?.failedUrls || []).catch(() => null);
  if (!jobs) return null;
  const names = Object.keys(jobs);
  // A check's log is keyed by its job; a log with no job prefix is one job, and then it
  // can only stand for a single red check.
  const pick = (check) => jobs[check] || (names.length === 1 && names[0] === '' && broke.length === 1 ? jobs[''] : null);
  const branch = [];
  const checks = [];
  for (const check of broke) {
    const rows = pick(check);
    if (!rows?.length) return null;
    checks.push(check);
    branch.push(...rows);
  }
  const ran = await prApi.suitesOnBaseTip(dir, base, branch.map((r) => r.suite)).catch(() => null);
  if (!ran) return null;
  return { checks, branch, base: ran.results, at: `${base}@${String(ran.sha || '').slice(0, 8)}` };
}

/**
 * Is this pull request stacked on a branch that has already merged — bc-t408a?
 *
 * In another workspace, 2026-11-01: #1156 merged into its own base, and then the queue merged #1168
 * (based on #1156's branch) and #1171 (based on #1168's) into branches that no longer led
 * anywhere, and closed both beads as delivered. Their commits reached neither the next
 * branch down the stack nor `main`. GitHub retargets a stacked pull request by itself only
 * when the base branch is *deleted*, and this queue never deletes branches.
 *
 * So: a base that is not the repo's default branch, whose own pull request has merged and
 * none is open any more, is dead. `{ number, into, mergedAt }` names the pull request that
 * merged it and where it went; `null` for a live base, the default branch, or anything that
 * cannot be read (a `prApi` without `defaultBranch` or `list`, a `gh` that fails) — the
 * merge path then runs exactly as it did before this existed.
 *
 * `before` is for a pull request that has itself already merged: a base that merged
 * *after* it carried its commits onward, so it only counts as dead when it merged first.
 *
 * **A merged pull request from the base is not enough on its own — bc-xl7n.321.1.** A
 * long-lived integration branch (gitflow's `develop`, a `release/*`) has a pull request
 * from it merge into `main` at every release, and every pull request into it afterwards
 * is ordinary work, not a stack on a dead branch. What tells the two apart is whether the
 * base still holds anything its merge did not carry: a dead stacked branch's tip is what
 * its own pull request merged, while `develop` has gone on gathering commits since its
 * release. So `prApi.commitsBetween(merged.headSha, tip)` is asked — from the head the
 * base's own pull request merged, not from the branch it merged `into` — and the base is
 * dead only when the answer is `behind` or `identical`. Comparing from `into` recognises
 * only a base merged with a merge commit: a squash- or rebase-merged base's tip is never
 * an ancestor of `into`, so it reads `diverged` and a dead stack passes as live (the
 * bc-t408a regression review bc-ru470 c1 caught). The tip is the branch as it is now for
 * an open pull request, and `<mergeCommit>^1` — the base just before this pull request
 * landed on it — for one that has already merged (`landed`), because by then its own
 * merge commit is on the base. Whatever cannot be read here (no `commitsBetween`, no
 * `headSha` on the merged row, no merge commit, a `gh` that fails) keeps the answer from
 * the merged pull request alone, which is the answer this function gave before.
 *
 * What it still calls dead: a `develop` that has not moved since its release merged —
 * the containment reads the same as a finished stack's. The refusal is a hand-back, and
 * the first commit on `develop` after the release clears it.
 *
 * What it calls live although it is dead (review bc-ru470 c2, c3). Both depend on a merge
 * made by hand, outside the queue, and both fail open: the stacked pull request is merged,
 * or its bead closes as delivered.
 * - **A dead base that something then landed on.** After one out-of-queue merge into a
 *   finished stack (the merged path hands that one back), the base holds commits its own
 *   merge did not carry. From then on it reads exactly like a `develop` that moved on,
 *   and containment alone cannot tell the two apart.
 * - **A pull request rebase-merged onto a dead base.** `<mergeCommit>^1` is then that pull
 *   request's own previous commit and not the base before it landed. A single-parent
 *   merge commit cannot be read as "rebase" either, because a squash merge has one parent
 *   too, and for a squash `^1` is the right commit.
 *
 * **Only the direct base is asked, never the base's base — bc-xl7n.321.5, intended.** Take
 * main←A←B←C: C merges into B, then B is merged by hand into A after A had merged. C's base B
 * merged after C did, so C's commits reached C's base and C's bead closes, although they
 * never reach `main`. That is left so on purpose. B's bead is the one the merged path keeps
 * open, and B's branch tip holds C's commits, so recovering B from its branch (a new pull
 * request from it, or retargeting it) carries C onward too: the strand is one repair, owned
 * by one open bead. Walking the chain would not be consistent anyway: the queue usually
 * sees C merged while B is still open, when nothing has died yet, and would keep C open
 * only when a hand-merge of B happened to beat the tick. test/mergequeue.mjs pins this.
 */
export async function deadBase(prApi, dir, base, { before = null, landed = null } = {}) {
  if (!base || typeof prApi?.defaultBranch !== 'function' || typeof prApi?.list !== 'function') return null;
  const trunk = await prApi.defaultBranch(dir).catch(() => null);
  if (!trunk || base === trunk) return null;
  // Only the fields read below — not the board's set, whose check rollup is ~7x the rest (bc-xl7n.321.4).
  const rows = await prApi.list(dir, { state: 'all', head: base, limit: 20, fields: DEAD_BASE_FIELDS }).catch(() => null);
  if (!Array.isArray(rows)) return null;
  const mine = rows.filter((r) => (r.headRefName || r.head || r.branch) === base || !(r.headRefName || r.head || r.branch));
  if (mine.some((r) => String(r.state || '').toUpperCase() === 'OPEN')) return null;
  const merged = mine
    .filter((r) => r.mergedAt)
    .sort((a, b) => String(b.mergedAt).localeCompare(String(a.mergedAt)))[0];
  if (!merged) return null;
  if (before && Date.parse(merged.mergedAt) > Date.parse(before)) return null;
  const into = merged.base || merged.baseRefName || '';
  const dead = { number: merged.number, into, mergedAt: merged.mergedAt };
  const carried = String(merged.headSha || '').trim();
  if (!carried || typeof prApi.commitsBetween !== 'function') return dead;
  const tip = before ? (landed ? `${landed}^1` : '') : base;
  if (!tip) return dead;
  const cmp = await prApi.commitsBetween(dir, carried, tip).catch(() => null);
  const status = String(cmp?.status || '');
  if (!status) return dead;
  return status === 'behind' || status === 'identical' ? dead : null;
}

/** The sentence a stacked pull request on a dead base is handed back with. */
export function deadBaseRefusal(spec, base, dead, { merged = false } = {}) {
  const where = dead.into ? `\`${dead.into}\`` : 'its own base';
  return merged
    ? `#${spec.number} was merged into \`${base}\`, but \`${base}\` had already merged (#${dead.number} into ${where}) before it, ` +
        `so nothing carries its commits onward and the work bead is left open. Put them on ${where} with a new pull request ` +
        '(or retarget a fresh branch), then close the bead by hand.'
    : `#${spec.number} is stacked on \`${base}\`, which already merged (#${dead.number} into ${where}). Merging it now would land ` +
        `its commits in a branch that no longer leads anywhere. Retarget it — \`gh pr edit ${spec.number} --base ${dead.into || '<base>'}\` — ` +
        'and queue it again.';
}

/**
 * How long a pull request may sit open with no merge-bead before a person is told — bc-n3xki.
 *
 * One repo had nine (#1342–#1501), all mergeable, every one judged "land", for five to
 * twenty-five days, and the only trace was this file's log line. A day, because a worker
 * that delivered by hand or a session still writing the pull request is the ordinary
 * reason for a short strand, and neither lasts a day.
 */
export const STRAND_CARD_HOURS = 24;
/** The label a strand card carries, so the next tick finds it instead of filing a second. */
export const STRAND_LABEL = 'strand-card';

/**
 * One card per repo listing its pull requests that have been open with no merge-bead for
 * longer than `STRAND_CARD_HOURS` — bc-n3xki. `null` when nothing is that old, the tracker
 * cannot file, or an open card for this repo already exists (it is that card's to say; the
 * strands it listed are either still there or admitted, and either way a second card would
 * be noise). The card names the one-tap answer, `beadcause-merge <n>`, which files the
 * missing merge-bead and records the approval in one step (`/merge`).
 */
export async function strandCard(bd, ws, repo, strands, { now = Date.now(), hours = STRAND_CARD_HOURS, dir = null, log = () => {} } = {}) {
  if (typeof bd?.create !== 'function' || typeof bd?.listLabel !== 'function') return null;
  const old = (strands || []).filter((pr) => {
    const at = Date.parse(pr?.createdAt || '');
    return Number.isFinite(at) && now - at >= hours * 3600000;
  });
  if (!old.length) return null;
  const open = await bd.listLabel(ws, STRAND_LABEL);
  // ` in <repo> that` exactly: a bare includes() let acme/widgets-api's card stand for acme/widgets.
  if ((open || []).some((b) => String(b?.title || '').includes(` in ${repo} that `))) return null;
  const days = (pr) => Math.floor((now - Date.parse(pr.createdAt)) / 86400000);
  // Each line carries its own admit, with the checkout named: beadcause-merge reads a number
  // (or a URL, reduced to its number) against --dir or the cwd, so a bare one typed in another
  // repo's checkout would approve that repo's pull request of the same number.
  const where = `-w ${ws?.name || ws}${dir ? ` --dir ${dir}` : ''}`;
  const lines = old.map(
    (pr) =>
      `- [#${pr.number}](${pr.url || `https://github.com/${repo}/pull/${pr.number}`}) ${pr.title || ''} — open ${days(pr)} day${days(pr) === 1 ? '' : 's'} — ` +
      `\`beadcause-merge ${pr.number} ${where}\``
  );
  const nums = old.map((pr) => `#${pr.number}`);
  const title = `${old.length} open pull request${old.length === 1 ? '' : 's'} in ${repo} that nothing will merge: ${nums.slice(0, 6).join(', ')}${nums.length > 6 ? ', …' : ''}`;
  const body =
    `These pull requests have been open for more than ${hours} hours, and no merge-bead or delivery card is about any of them, ` +
    `so the merge queue will never pick them up and nothing else will mention them (bc-n3xki).\n\n${lines.join('\n')}\n\n` +
    `For each one: **admit it** with the command on its line (\`/merge\`), which files the merge-bead and approves it in one step — ` +
    `or close it on GitHub if it is not wanted. Close this card when the list is dealt with. If any are still stranded then, the queue files a fresh card on its next tick.`;
  const created = await bd.create(ws, { title, body, type: 'task', priority: 2, labels: ['human', STRAND_LABEL] });
  const id = typeof created === 'string' ? created : created?.id || '';
  log(`filed ${id || 'a card'} for ${old.length} stranded pull request${old.length === 1 ? '' : 's'} in ${repo}`);
  return { id, repo, numbers: old.map((pr) => pr.number) };
}

/**
 * The pull requests an open delivery card is about — bc-n3xki — as `name#n` (the repo's
 * last path segment, lowercase), or a bare `#n` for a block that names no repo. A card
 * whose block will not parse covers nothing: it is a card nobody can act on as a merge.
 */
export function deliveryCover(rows) {
  const out = new Set();
  for (const b of rows || []) {
    if (String(b?.status || '').toLowerCase() === 'closed') continue;
    const spec = parseDelivery([b?.description, b?.design, b?.notes].filter(Boolean).join('\n\n'));
    const n = Number(spec?.number);
    if (!spec || spec.error || !Number.isInteger(n)) continue;
    const name = String(spec.repo || '').toLowerCase().split('/').pop();
    out.add(name ? `${name}#${n}` : `#${n}`);
  }
  return out;
}

/** Is pull request `n` in `repo` named by one of `deliveryCover`'s entries? */
export function coveredByDelivery(cover, repo, n) {
  const name = String(repo || '').toLowerCase().split('/').pop();
  return cover.has(`#${n}`) || (name ? cover.has(`${name}#${n}`) : [...cover].some((k) => k.endsWith(`#${n}`)));
}

export async function sweepMergeQueue(
  bd,
  ws,
  {
    rows = null,
    policy = {},
    resolve,
    prApi,
    openResolver = null,
    resolverOn = null,
    openAnswer = null,
    openReview = null,
    openVeto = null,
    openFix = null,
    raise = null,
    /**
     * The integrity audit — bc-rn07n. `createIntegrityAuditor(...)` from lib/integrityaudit.js, or
     * `null` for a queue without it (every caller that does not pass one).
     */
    integrity = null,
    /**
     * Does a bead this workspace files arrive workable, or held? — `autoEndorseAllowed`
     * in lib/spaces.js, asked by the caller and handed in rather than read here.
     *
     * It is on the queue's options because of bc-9ntye.2: a merge over open review
     * findings files a follow-up bead, and a follow-up born `unendorsed` in a workspace
     * that endorses everything automatically is work nothing will ever open a session on
     * — which is the whole of what the epic asked for, undone by a default. Off unless
     * asked, for `reviewGated`'s reason: a caller that has not answered the question gets
     * the hold rather than a bead let loose on an answer nobody gave.
     */
    autoEndorse = false,
    afterMerge = null,
    markMerged = null,
    /**
     * Who is told that a review follow-up landed — bc-9ntye.3, and `null` is a queue that
     * files the bead and tells nobody, which is every existing caller and every test that
     * does not care. See the callback list above and lib/followupnudge.js for why the
     * silent case is correct rather than a gap: an unclaimed bead under a root is already
     * what `bd ready` and the re-entry sweep are for.
     */
    tellAdvocate = null,
    announceLanding = null,
    holdFor = null,
    /**
     * Is this branch behind its base *in git* — `behindBase` above, and bc-xl7n.121.
     *
     * A parameter rather than a bare call for this module's standing reason: what is under
     * test here is a decision procedure that merges to `main`, and a suite must be able to
     * reach both arms of it — something to bring in, and nothing to — without a checkout.
     * The default is the real reading, so no caller has to know it exists.
     */
    behind = behindBase,
    /**
     * What this process already learned about a red run's suites on the base — bc-ip8t0.69,
     * and `suiteJudgement` below. Keyed by pull request and the checks' `at`, so a branch
     * refused on the same run for three ticks reads its log and runs its suites once. A
     * parameter so a suite can hand each case a fresh one; the default lives as long as
     * the daemon does, which is as long as the answer is worth keeping.
     */
    suiteCache = SUITE_CACHE,
    /**
     * And what lets that reading answer at all — `fetchHeads` above, bc-xl7n.164.
     *
     * Injected for `behind`'s reason and one of its own: it is one of the two calls in this
     * module that reach the network without going through `prApi` — `landedSince`, above,
     * is the other — and a suite that ran the real one would be talking to GitHub to assert
     * a decision procedure. The default is the
     * real one so no caller has to know it exists, and `null` is a queue that never
     * refreshes — which is exactly what every tick did before this.
     */
    refresh = fetchHeads,
    /**
     * Has anything landed on the base since this branch's checks fired — `landedSince`
     * above, and bc-rcrt.4. A parameter for `behind`'s reason: a suite must reach both
     * answers, and "could not tell", without a checkout or a network.
     */
    arrivedSince = landedSince,
    /**
     * The changesets fold — lib/changesets.js, bc-7vt6r. Injected for `behind`'s reason:
     * the real one reads git and pushes. In a repo without `.beadcause/changesets.json`,
     * or a directory that is not a repository, `plan` answers `{ applies: false }` and
     * nothing else here changes.
     */
    changesets = { plan: planFold, fold: foldBranch },
    /**
     * Is management on — `isOn` in lib/management.js, and bc-eqn1.8.2.
     *
     * The claim gate (lib/claimgate.js) applies only while it is, so this is the switch.
     * Injected for `behind`'s reason, and `null` rather than the real reading by default
     * for `reviewGated`'s: management's state lives on this Mac, and a suite that read the
     * real one would pass or fail depending on whether Adam had turned it on. lib/server.js
     * passes the real one. Asked at most once a tick, and only when a bead reaches a
     * verdict with a work bead behind it.
     */
    managementOn = null,
    owner = 'a person',
    limit = MERGES_PER_TICK,
    log = () => {},
  } = {}
) {
  /**
   * The claim gate's question for one merge-bead — lib/claimgate.js, bc-eqn1.8.2.
   *
   * Null whenever the gate does not apply: management off (asked once a tick, and only
   * if some bead gets this far), no work bead behind the merge-bead (a pull request Adam
   * admitted himself has nowhere to carry a claim), or a work bead the tracker would not
   * hand back — which is not silence, so it is not refused.
   */
  let managing;
  const claimFor = async (spec) => {
    if (!managementOn || !spec?.bead) return null;
    if (managing === undefined) managing = await Promise.resolve(managementOn()).then(Boolean, () => false);
    if (!managing) return null;
    const work = await bd.show(ws, spec.bead).catch(() => null);
    return claimRefusal(work, { workspace: ws?.name || '', number: spec.number });
  };

  const out = {
    ok: false,
    reason: '',
    queued: 0,
    merged: [],
    updated: [],
    waiting: [],
    refused: [],
    raised: [],
    stuck: [],
    reclaimed: [],
    restored: [],
    stranded: [],
    /** bc-n3xki: the cards filed this tick for pull requests stranded past `STRAND_CARD_HOURS`. */
    strandCards: [],
    held: [],
    awaiting: [],
    answering: [],
    reviewing: [],
    /** Vetoed, and a worker window opened on the objections this tick — bc-36xx.35. */
    vetoing: [],
    /** Out of attempts on a red check, and sent back to the worker with its log — bc-ip8t0.14. */
    fixing: [],
    /** Held while the integrity audit runs — bc-rn07n. */
    auditing: [],
    /**
     * Waiting their turn on a base another branch holds — bc-lkddg. Numbers, and the
     * holder per base in `turnHolders`, so the line can say who they are waiting on.
     */
    turn: [],
    turnHolders: {},
    /**
     * Held on a verdict about a base that has moved — bc-xl7n.121.
     *
     * Counted apart from `waiting` because it is the one wait on this path that nothing
     * else would ever move: a stale refusal deliberately costs no attempt, so it never
     * ejects to a card, never appears in `givenUp`, and until this list existed the only
     * trace of it was one log line per tick per branch. Twelve pull requests were in it
     * for five days and no surface anywhere said so. Named rather than counted in the
     * card, for `inLine`'s reason: "which ones" was the unanswerable question.
     */
    stale: [],
    /**
     * The ones inside `stale` whose drift could not be read at all — bc-xl7n.164.
     *
     * A subset rather than a rival list: they are held on the same verdict and belong in
     * the same count. What differs is that `stale` is a wait with a remedy and this is a
     * wait with none — nothing can say the branch is behind its base, so no downmerge is
     * even attempted, and until this existed the only trace of that anywhere was one log
     * line per tick per branch. Kept *after* the refresh below, because a head still absent
     * once origin has been brought up to date is a real condition — a fork, a branch
     * deleted under an open pull request, a head force-pushed away — and the tick saying
     * how many there are is the whole of what stops this hiding a second time.
     */
    unmeasured: [],
    /**
     * Red only because GitHub never started their jobs — bc-lca3m.10. Numbers, and the
     * short reason per number in `notStartedWhy` ("CI not started: billing"), so the card
     * names the account problem instead of counting a branch failure.
     */
    notStarted: [],
    notStartedWhy: {},
    // Asked for and not opened — bc-xl7n.129. `openAnswer` and `openReview` both go
    // through `resolveFor`, which queues rather than refusing when the Mac is full, and
    // both used to report that as success: a pull request whose window never opened was
    // counted in `answering` beside one whose did. The two are the same *decision* and a
    // very different *state*, and telling them apart here is the only place the wait is
    // sayable at all — see `describeMergeQueue`.
    inLine: [],
  };

  /**
   * At most one refresh per checkout per tick — bc-xl7n.164, and `fetchHeads` for why one
   * is enough.
   *
   * The stale arm below asks for this when a branch's head is not here, and a tick holding
   * 28 such branches would otherwise make 28 network reads for the same refs. Memoised on
   * the *promise* rather than the result, so a second caller waits on the first rather than
   * starting another, and keyed by directory because a workspace of forty repos has forty
   * origins. It never rejects: a refresh that fails leaves the answer exactly where it
   * already was, which is "could not tell".
   */
  const refreshed = new Map();
  const refreshOnce = (dir) => {
    if (!refreshed.has(dir)) {
      refreshed.set(
        dir,
        Promise.resolve()
          .then(() => refresh(dir))
          .then((v) => Boolean(v))
          .catch(() => false)
      );
    }
    return refreshed.get(dir);
  };

  /**
   * Hand a vetoed pull request's objections to its worker — bc-36xx.35.
   *
   * Shared by the two places a veto is seen: the escalation itself, which tries on the
   * tick it raises the card, and the card pass below, which tries again for any vetoed
   * card the first try could not reach. `true` when the window is accounted for (opened, or
   * in line for one) and recorded, anything else when it is still owed.
   *
   * **Fails soft, as the answer and review doors do**: a throw, a refusal or a busy pull
   * request costs no attempt, refuses nothing and writes nothing that would stop the next
   * try. Only the record is written, and only once the registry has taken the window —
   * which is what makes it once rather than every tick.
   */
  const handVeto = async (entry, dir, why) => {
    const { issue, spec } = entry;
    const review = reviewState(issue);
    const opened = await Promise.resolve()
      .then(() => openVeto(entry, dir, why))
      .catch((err) => log(`${issue.id}: could not open a worker on the veto of #${spec.number} — ${first(err)}`));
    if (opened === 'busy') {
      log(`${issue.id}: #${spec.number} was vetoed and another window is still on it — its worker is opened once that one is gone`);
      return false;
    }
    if (!opened) return false;
    // The entry's own state rather than `issue.notes` re-read: `note` does not write back
    // into `issue`, so a hold this tick already lifted would come back from the notes.
    const state = entry.state || queueState(issue);
    await note(bd, ws, issue, { ...state, at: iso(), vetoedRound: vetoRound(review) });
    if (opened === 'queued') out.inLine.push(spec.number);
    else out.vetoing.push(issue.id);
    log(`${issue.id}: #${spec.number} was vetoed — ${spec.bead || 'its worker'} has the reviewer's objections${opened === 'queued' ? ' as soon as a window frees' : ''}`);
    return true;
  };

  let beads = rows;
  /**
   * **The second read, and without it half this function is unreachable** — bc-uxrix.
   *
   * `bd.listAgent` runs `--exclude-label human`, and `raiseMergeCard` hands a pull request
   * over by putting `human` on. So the moment a merge-bead becomes a card it leaves the
   * only list this sweep ever read, and two things below it went quiet rather than wrong:
   * `cardedFor` could only ever return `[]`, so the take-a-card-back loop of bc-91srt had
   * never run once in the daemon; and `strandedPrs` built its cover set from the same rows,
   * so every card was reported as a pull request nothing was about — 22 of them on
   * 2026-08-26, once per tick each.
   *
   * `bd.listCards` narrows to this queue's *own* cards by assignee, which is what keeps
   * this from being the inbox read twice: a question Adam filed is not assigned to
   * `merge-advocate` and has no business in a queue's row set.
   *
   * **A caller that supplies `rows` supplies all of them.** No second read then — the
   * option means "here is the tracker", and reading half of it from the real one behind
   * the caller's back is worse than either.
   *
   * **And an unreadable card list suppresses the two things that depend on it**, rather
   * than letting them run on a set known to be short. A reclaim skipped costs a tick; a
   * strand report over a half-read tracker names pull requests that are perfectly well
   * looked after, which is precisely the noise this bead is about. `queueFor` is unharmed
   * either way — a card carries no `merge-queue` label, so it was never in that half.
   */
  let cards = [];
  let cardsRead = true;
  if (!beads) {
    try {
      beads = await bd.listAgent(ws);
    } catch (err) {
      out.reason = `bd list failed — ${first(err)}`;
      return out;
    }
    if (typeof bd.listCards === 'function') {
      try {
        cards = (await bd.listCards(ws, MERGE_ASSIGNEE)) || [];
      } catch (err) {
        cardsRead = false;
        log(`could not read this queue's own cards — ${first(err)}`);
      }
    } else {
      cardsRead = false;
    }
  }
  /** The whole tracker as this sweep sees it: what it is holding, plus what it handed over. */
  const withCards = cards.length ? [...beads, ...cards] : beads;

  const { queued, stuck, broken, resolving, fixing = [] } = queueFor(beads);
  out.ok = true;

  /**
   * Give back the branches a resolver has already fixed — bc-91ft.
   *
   * `resolving` is written when a resolver window is *opened* (the conflicted path below)
   * and nothing anywhere writes it back. The only reset in the tree is `admittedState` in
   * lib/mergeadmit.js, which is a human re-approving — so until this ran, a branch the
   * queue handed to a resolver needed Adam to approve it a second time no matter how
   * completely the resolver had done its job. #339 was resolved, pushed, green on its own
   * checks and MERGEABLE for an hour while the queue could not see it at all.
   *
   * **The flag is right and stays.** lib/server.js records it for all three of opened,
   * queued and reused precisely so a branch merely waiting for a resolver slot is not
   * mistaken for one nothing can fix and does not start spending its attempts. What was
   * missing is the other end: it means *in progress*, and nothing ever observed it
   * finishing.
   *
   * **So ask GitHub rather than trust the flag**, which is `recheck`'s argument in
   * lib/resolvers.js one layer up: a claim made when the window opened is worth less than
   * the answer now, because in between a resolver may have pushed, Adam may have merged it
   * from his phone, or `main` may have moved again. A pull request that is no longer
   * CONFLICTING is one whose resolver has nothing left to do — conflict is the only reason
   * this path opens one — so the flag comes off and the bead rejoins the queue *this*
   * tick, judged by every gate below exactly as if it had never conflicted.
   *
   * **Anything unknown leaves it flagged**, which is the direction that costs a tick
   * rather than a merge: no checkout, `gh` refusing to answer, a state that is still dirty
   * — all of them mean the resolver may still be in that tree, and merging a branch
   * somebody is mid-merge in is bc-utyr with the queue holding the knife. Left alone, it
   * is asked again next tick.
   */
  for (const entry of resolving) {
    const { issue, spec, state } = entry;
    let view;
    let unresolved = false;
    try {
      const where = await resolve(spec);
      if (!where?.dir) throw new Error(where?.reason || `no checkout on this Mac is ${spec.repo}`);
      const answer = await prApi.mergeability(where.dir, spec.number, { timeoutMs: 0 });
      view = answer.pr;
      unresolved = !!answer.unresolved;
    } catch (err) {
      log(`${issue.id}: still marked as being resolved, and could not check #${spec.number} — ${first(err)}`);
      continue;
    }
    /**
     * `UNKNOWN` is the absence of GitHub having said anything, and it is not a resolution.
     *
     * Mergeability is computed asynchronously and comes back `UNKNOWN` for every open pull
     * request for a window right after a merge lands — which is precisely when this sweep
     * runs. The old read here tested `!== 'CONFLICTING'`, so a non-answer cleared the flag,
     * the branch rejoined the queue still conflicting, went round the conflicted path and
     * got another resolver, spending nothing each lap. Eight of those laps for #488 in one
     * log. `mergeability` in lib/pr.js is the answer and has been since the first week —
     * lib/prsweep.js has routed every candidate through it all along; this file simply
     * never adopted it. At `timeoutMs: 0` it costs the same one `gh pr view` it always did
     * and adds only the reading, because a tick does not wait: see the top of this file.
     */
    if (unresolved) continue;
    const settled = String(view.mergeable || '').toUpperCase() !== 'CONFLICTING' && String(view.mergeState || '').toUpperCase() !== 'DIRTY';
    if (settled) {
      await note(bd, ws, issue, { ...state, resolving: false, declined: false, refused: null, at: iso() });
      queued.push({ ...entry, state: { ...state, resolving: false, declined: false, refused: null } });
      out.reclaimed.push(issue.id);
      log(`${issue.id}: #${spec.number} no longer conflicts, so it is back on the queue`);
      continue;
    }
    /**
     * And the ending nothing here could see until bc-5mdsw: the resolver is **gone** and
     * the branch still conflicts.
     *
     * `resolverOn` is the daemon's own registry (lib/resolvers.js) — the same one that
     * decides one window per pull request — asked whether it still holds this one, live or
     * in line for a slot. A record it still holds, a record restored across a restart with
     * no handle, or a queued entry all answer *yes*: something is on it, leave it alone.
     * Nothing at all is the honest ending a resolver's brief offers it, where both sides
     * of the conflict are load-bearing and only Adam can say which wins — and it is the
     * one thing `resolving` on its own cannot distinguish from work in progress.
     *
     * So it spends an attempt, which is the whole of the bug: a resolver spends none, the
     * flag came off only when the branch stopped conflicting, and a branch that never
     * stopped conflicting therefore had no route to `MAX_ATTEMPTS` and no route to a card.
     * #488 collected nine windows on byte-identical state and never ejected; it escaped
     * only because its conflict eventually turned into a red check, which is a *different*
     * path and one that does record.
     *
     * `declined` goes on with it so the door does not open again — see `queueState` in
     * lib/mergebead.js. Without a predicate wired up this is skipped entirely and the flag
     * stays, which is the old behaviour and the safe direction: not knowing whether a
     * window is open must never be read as knowing that none is.
     */
    if (!resolverOn) continue;
    let held;
    try {
      held = await resolverOn(entry);
    } catch (err) {
      log(`${issue.id}: could not tell whether a resolver is still on #${spec.number} — ${first(err)}`);
      continue;
    }
    if (held) continue;
    await record(bd, ws, issue, { ...state, declined: true }, declinedRefusal(spec), []);
    out.refused.push(issue.id);
    log(`${issue.id}: #${spec.number} still conflicts and no resolver is on it any more`);
  }
  /**
   * The branches a worker was sent back to fix — bc-ip8t0.14.
   *
   * Left alone while the window is open: `resolverOn` is the same one-window-per-pull-request
   * registry the fix window was opened through. Once it has let go, the branch goes back on
   * the queue with a fresh budget and is judged as it stands now — the worker may have
   * pushed, and a branch that is still red spends its attempts and, having had its fix
   * round, becomes a card. Without a predicate wired, the flag stays, for the resolver
   * loop's reason above: not knowing whether a window is open is never read as knowing
   * that none is.
   */
  for (const entry of fixing) {
    const { issue, spec, state } = entry;
    if (!resolverOn) continue;
    let held;
    try {
      held = await resolverOn(entry);
    } catch (err) {
      log(`${issue.id}: could not tell whether the worker is still fixing #${spec.number} — ${first(err)}`);
      continue;
    }
    if (held) continue;
    const back = { ...state, fixing: false, attempts: 0, refused: null, failure: [], at: iso() };
    await note(bd, ws, issue, back);
    queued.push({ ...entry, state: back });
    out.reclaimed.push(issue.id);
    log(`${issue.id}: the worker fixing #${spec.number} has finished, so it is back on the queue`);
  }
  /**
   * And the cards whose reason has lapsed — bc-91srt.
   *
   * `raiseMergeCard` takes `merge-queue` off the bead, and that removal is the handover:
   * the queue stops acting, and it should. What went unnoticed is that the handover also
   * assumed the *reason* persists, and on this Mac it routinely does not — #475 was carded
   * for a red check that went green on its own; #433 and #438 for conflicts, with their
   * checks passing. None of the three needed a decision from anybody. Each needed the
   * queue to look again, and none of them could be looked at, because a bead without the
   * label appears in no list this file reads.
   *
   * **The test is the gate itself, re-run.** Not a re-reading of the sentence, which is
   * prose in the vocabulary of whatever refused it, and not a rule per refusal, which is
   * the same judgement written twice and drifting apart. If the gate now says *merge*, the
   * card is stale. If it says *conflicted*, the card is stale in the more useful way: a
   * conflict is the one thing this queue fixes by itself, by opening a resolver. Any other
   * answer means the card is still right, and it stays exactly where it is.
   *
   * **Capped, and said out loud when the cap bites.** A check that flaps would otherwise
   * send the same pull request round this lap for ever, and every lap notifies.
   * `MAX_RECLAIMS` is the backstop; past it the card stands and the log says so, because a
   * cap nobody is told about reads as the feature not working.
   *
   * The approval is deliberately **not** written here, and that is the whole line between
   * this and `admittedState`: taking a card back says *the queue can act again*, where an
   * admission says *Adam wants this merged*. Fabricating the second from the first would
   * merge a `requireApproval` pull request nobody ever tapped.
   */
  for (const entry of cardsRead ? cardedFor(withCards) : []) {
    const { issue, spec, state } = entry;
    /**
     * Asked at most once per cooldown, which is what keeps `anyQueued` honest.
     *
     * That gate now answers *yes* while any card exists, so a workspace sitting on ten of
     * them would otherwise spend ten `gh pr view` calls a minute for ever, on beads whose
     * whole point is that nobody is acting on them. A card's reason lapses on the world's
     * schedule — a check finishing, a base moving — and none of that is worth watching at
     * tick resolution.
     */
    const looked = Date.parse(String(state.at || ''));
    if (Number.isFinite(looked) && Date.now() - looked < RECLAIM_COOLDOWN_MS) continue;
    if (state.reclaims >= MAX_RECLAIMS) {
      log(`${issue.id}: #${spec.number} has been taken back ${state.reclaims} times already — leaving it as a card`);
      continue;
    }
    let view;
    let baseline;
    try {
      const where = await resolve(spec);
      if (!where?.dir) throw new Error(where?.reason || `no checkout on this Mac is ${spec.repo}`);
      view = await prApi.view(where.dir, spec.number);
      // The pull request's own base, not the one the delivery block was queued with — a
      // carded PR somebody retargeted is judged against where it now points (bc-xl7n.339,
      // the same stale read step 0 of the sweep fixes).
      baseline = await prApi.baseChecks(where.dir, view.base || spec.base).catch(() => null);
    } catch (err) {
      // Unknown leaves the card alone — the direction that costs a tick rather than a
      // handover taken back on no evidence.
      log(`${issue.id}: carded, and could not check #${spec.number} — ${first(err)}`);
      continue;
    }
    if (String(view.state || 'OPEN').toUpperCase() !== 'OPEN') continue;
    const now = gateVerdict({
      checks: view.checks,
      baseline: baseline ? baseline.failed : null,
      baseHasChecks: baseline ? baseline.state !== 'none' : null,
      mergeable: String(view.mergeable || '').toUpperCase(),
      reviewDecision: view.reviewDecision,
      requireApproval: !!policy.requireApproval,
      approved: !!state.approved,
      checksAt: view.checks?.at || null,
      heldUntil: state.heldUntil || null,
      // A card the claim gate raised lapses when the bead declares, and not before: without
      // this a silent bead's card would be taken back, refused three more times and carded
      // again, once a lap, until `MAX_RECLAIMS` stopped it.
      claim: await claimFor(spec),
      // And a card the integrity audit raised lapses when the head moves or a person admits
      // it, never on green checks: step 1c would raise it again on the next tick, and every
      // lap notifies (bc-xl7n.408.1). Only while the audit is on — without it nothing re-raises.
      integrity: integrity ? integrityHold({ spec, state, block: integrityState(issue), head: view.headSha }) : null,
    });
    if (!now.merge && !now.conflicted) continue;
    try {
      await bd.update(ws, issue.id, {
        notes: withQueueBlock(issue.notes || '', {
          ...state,
          attempts: 0,
          refused: null,
          resolving: false,
          reclaims: (state.reclaims || 0) + 1,
          at: iso(),
        }),
        addLabels: [MERGE_LABEL],
        removeLabels: ['human', DELIVERY_LABEL],
      });
    } catch (err) {
      log(`${issue.id}: could not take #${spec.number} back — ${first(err)}`);
      continue;
    }
    out.restored.push(issue.id);
    log(`${issue.id}: #${spec.number} is back on the queue — it was handed over because ${state.refused}`);
  }

  /**
   * And the vetoed cards whose worker was never told — bc-36xx.35.
   *
   * The escalation opens the window on the tick it raises the card, and that is the
   * ordinary case. This is every other one: the reviewer's own window still holding the
   * pull request when the veto landed, a Mac too full or an iTerm that would not answer,
   * a daemon that restarted in between — and every card vetoed before this existed, which
   * is the backlog this bead was filed over. None of them comes back through the queue,
   * because a card carries no `merge-queue` label; `cardedFor` deliberately will not take
   * a veto back either. So without this they sit on Adam's inbox and nothing else moves.
   *
   * At most once per `RECLAIM_COOLDOWN_MS` per card, off the same `at` stamp, for the
   * reclaim's reason: whatever kept the window from opening clears on the world's schedule,
   * and asking every thirty seconds costs a `gh` call apiece to learn the same thing. The
   * stamp is moved on each try that leaves it owed, so the cooldown runs from the last try.
   * Gone pull requests are skipped: a card over a merged or closed one wants a tap, not a
   * worker.
   */
  for (const issue of cardsRead && openVeto ? cards : []) {
    if (String(issue?.status || '').toLowerCase() === 'closed') continue;
    if ((issue?.labels || []).some((l) => String(l).trim() === MERGE_LABEL)) continue;
    const state = queueState(issue);
    if (!vetoOwed(state, reviewState(issue))) continue;
    const spec = mergeSpec(issue);
    if (!spec || spec.error || !spec.number) continue;
    const looked = Date.parse(String(state.at || ''));
    if (Number.isFinite(looked) && Date.now() - looked < RECLAIM_COOLDOWN_MS) continue;
    let where;
    try {
      where = await resolve(spec);
      if (!where?.dir) throw new Error(where?.reason || `no checkout on this Mac is ${spec.repo}`);
      const view = await prApi.view(where.dir, spec.number);
      if (String(view?.state || 'OPEN').toUpperCase() !== 'OPEN') continue;
    } catch (err) {
      log(`${issue.id}: vetoed, and could not check #${spec.number} — ${first(err)}`);
      continue;
    }
    const why = reviewEscalation(reviewState(issue));
    if (!(await handVeto({ issue, spec, state }, where.dir, why))) await note(bd, ws, issue, { ...state, at: iso() });
  }

  /**
   * And the pull requests **nothing is about** — bc-91srt, `strandedPrs` for the whole of
   * why one can exist.
   *
   * Reported and not acted on. What to do about a strand is a real decision — file a
   * merge-bead for it, raise it, or leave it for the session that is still writing it —
   * and none of them is obviously right for every case, where *saying it* is right for
   * all of them. The failure this closes is not that a stranded pull request goes
   * unmerged; it is that it goes unmentioned, in both of the lists anybody would look at,
   * for as long as it exists.
   *
   * **Only the checkouts this sweep already resolved**, which is the honest limit and
   * worth naming rather than hiding: the pull requests are listed per directory, and a
   * directory is only known here by way of a merge-bead that pointed at it. So a
   * workspace whose merge-beads have *all* gone — the one case where every pull request
   * in it is stranded — is the case this cannot see. Closing that properly needs the
   * workspace's own repo list rather than the queue's, and a sweep over forty Globex
   * checkouts every tick is not a thing to add on the way past.
   *
   * **A carded merge-bead names a directory as well as any other** — bc-uxrix. It is still
   * a merge-bead, still carries the block that says which repo it is about, and the whole
   * reason the queue is not acting on it is that it handed it to Adam. Reading the
   * directory set off the queued half alone meant a workspace whose merge-beads had all
   * been carded reported nothing at all, which is the "unsayable" failure one step further
   * on: not a strand that goes unmentioned, but every strand in a repo going unmentioned
   * together.
   *
   * **And the report says when it hit its own ceiling.** It used to take `prApi.list`'s
   * default of 40, silently, against 75 open pull requests on this repo — so 35 of them
   * could not be reported as stranded whatever state they were in, and `gh` sorts newest
   * first, which puts exactly the oldest and most stuck ones outside the window. That is
   * the failure this function exists to end, reproduced one layer up and harder to see: a
   * partial answer presented as a whole one. `STRAND_SCAN_MAX` is generous enough that no
   * repo here reaches it, and reaching it is said out loud rather than absorbed.
   */
  if (typeof prApi?.list === 'function') {
    /**
     * bc-n3xki: an open delivery card ('Merge #N?', bin/deliver.js — labels `human` and
     * `pr-delivery`, no assignee) is a pull request waiting on a person's tap, which is
     * cover exactly as a merge-bead is, and lib/prsweep.js's `queuedNumbers` already counts
     * it. Neither `listAgent` (it excludes `human`) nor this queue's own cards reach it, so
     * it is read here; and a read that fails suppresses the report like the card read does,
     * or every PR awaiting its tap would go to that same person as one nothing is about.
     */
    let delivered = new Set();
    let deliveredRead = true;
    if (typeof bd.listLabel === 'function') {
      try {
        delivered = deliveryCover(await bd.listLabel(ws, DELIVERY_LABEL));
      } catch (err) {
        deliveredRead = false;
        log(`could not read the open delivery cards — ${first(err)}`);
      }
    }
    const dirs = new Map();
    // Every card, not `cardedFor`'s selection: that one answers "which of these may the
    // queue take back", and a card with no recorded refusal — or one a reviewer vetoed —
    // names its repository just as well as one that is reclaimable.
    const carded = cards.map((issue) => ({ spec: mergeSpec(issue) }));
    for (const entry of [...queued, ...stuck, ...broken, ...resolving, ...fixing, ...carded]) {
      const spec = entry?.spec;
      if (!spec?.repo || spec.error || dirs.has(spec.repo)) continue;
      try {
        const where = await resolve(spec);
        if (where?.dir) dirs.set(spec.repo, where.dir);
      } catch {
        /* A repo with no checkout here cannot be listed; it is not a strand, it is absent. */
      }
    }
    for (const [repo, dir] of dirs) {
      let open;
      try {
        open = await prApi.list(dir, { state: 'open', limit: STRAND_SCAN_MAX });
      } catch (err) {
        log(`could not list the open pull requests in ${repo} — ${first(err)}`);
        continue;
      }
      if ((open?.length || 0) >= STRAND_SCAN_MAX) {
        log(
          `${repo} has at least ${STRAND_SCAN_MAX} open pull requests — that is as many as this looks at, ` +
            `so anything older than the ${STRAND_SCAN_MAX} newest is not in the count below`
        );
      }
      /**
       * Cards count as cover, which is `strandedPrs`'s own docblock and was not true of
       * its input until bc-uxrix: a card is a handover, not a strand, and reporting one
       * buries the real ones. Suppressed entirely when the card read failed — a cover set
       * known to be short cannot tell the two apart, and guessing names pull requests that
       * are perfectly well looked after.
       */
      if (!cardsRead || !deliveredRead) {
        log(`not saying what is stranded in ${repo} — this queue's own cards could not be read, and every one would read as a strand`);
        continue;
      }
      const strands = strandedPrs(open, withCards).filter((pr) => !coveredByDelivery(delivered, repo, pr.number));
      for (const pr of strands) {
        out.stranded.push(pr.number);
        log(
          `#${pr.number} in ${repo} is open and no merge-bead is about it — nothing will merge it, and ` +
            `nothing will open a worker on it either while its bead is held in flight`
        );
      }
      // bc-n3xki: said in the log is not said to anybody. After a day, one card per repo.
      const filed = await strandCard(bd, ws, repo, strands, { now: Date.now(), dir, log }).catch((err) => {
        log(`could not file the card for ${repo}'s stranded pull requests — ${first(err)}`);
        return null;
      });
      if (filed) out.strandCards.push(filed);
    }
  }

  // The branch holding its base's turn first (bc-lkddg — see `DOWNMERGE_ONE_AT_A_TIME`),
  // so it is judged before anything behind it can ask for a downmerge; then by bead id.
  queued.sort(
    (x, y) =>
      Number(!!y.state?.turnAt) - Number(!!x.state?.turnAt) ||
      String(x.issue?.id || '').localeCompare(String(y.issue?.id || ''))
  );

  out.queued = queued.length;
  out.stuck = stuck.map((e) => e.issue.id);

  /**
   * The two populations that never move on their own, dealt with before the queue.
   *
   * A merge-bead out of attempts and one whose block will not parse are both beads the
   * queue is done with, and the worst thing it could do with either is leave it sitting
   * there looking queued. `raise` turns each into a card; without one wired up they are
   * still reported, because a merge-bead nobody is acting on and nobody has said anything
   * about is the failure mode this whole epic replaces.
   */
  for (const entry of [...stuck, ...broken]) {
    /**
     * A red check goes back to the worker before it becomes a card — bc-ip8t0.14.
     *
     * Only for a refusal the queue read a failing log for (`failure`), because that log is
     * what the worker is handed, and only once per branch (`redFix`): a branch that is
     * still red after its fix round has had what a worker can give it, and the card is
     * the right next step. A door that answers falsy falls through to the card.
     */
    if (openFix && entry.spec && entry.state?.failure?.length && !entry.state.redFix) {
      let sent = null;
      try {
        const where = await resolve(entry.spec);
        if (where?.dir) sent = await openFix(entry, where.dir);
      } catch (err) {
        log(`${entry.issue.id}: could not send #${entry.spec.number} back to its worker — ${first(err)}`);
      }
      if (sent) {
        const state = { ...entry.state, fixing: true, redFix: refusalKey(entry.state.refused), at: iso() };
        await note(bd, ws, entry.issue, state);
        await bd
          .comment(
            ws,
            entry.issue.id,
            `The merge queue sent #${entry.spec.number} back to its worker with the failing check's log, instead of ` +
              'handing it over as a card. It will judge the branch again once that window has finished; if it is still red ' +
              `after ${MAX_ATTEMPTS} more attempts, it becomes a card.`
          )
          .catch(() => {});
        out.fixing.push(entry.issue.id);
        log(`${entry.issue.id}: out of attempts on a red check — sent #${entry.spec.number} back to its worker with the log`);
        continue;
      }
    }
    if (!raise) continue;
    const why =
      entry.why ||
      `it has been tried ${entry.state.attempts} times and stopped at the same place each time. ${entry.state.refused || ''}`.trim();
    try {
      const raised = await raise(entry, why);
      if (raised) out.raised.push(entry.issue.id);
    } catch (err) {
      log(`could not hand ${entry.issue.id} over — ${first(err)}`);
    }
  }

  let merges = 0;
  /**
   * The bases this tick has already merged into — `repo` and `base`, joined. See
   * `MERGES_PER_TICK` and the gate just above the merge for what it is for.
   */
  const movedBases = new Set();
  /**
   * Which pull request holds each base's one turn this tick — `repo` and `base`, joined,
   * to its number. See `DOWNMERGE_ONE_AT_A_TIME`: a base with a holder brings itself into
   * nothing else, and every other branch on it waits, untouched and uncounted.
   */
  const baseTurn = new Map();
  /** Whether `entry` must wait for another branch's turn on `key`; says so if it must. */
  const notYourTurn = (key, entry) => {
    const holder = baseTurn.get(key);
    if (holder === undefined || holder === entry.spec.number) return false;
    out.waiting.push(entry.issue.id);
    out.turn.push(entry.spec.number);
    out.turnHolders[key] = holder;
    return true;
  };
  /** `entry` takes its base's turn: it is the one branch CI is now running for. */
  const takeTurn = (key, entry, state) => {
    baseTurn.set(key, entry.spec.number);
    state.turnAt = iso();
  };

  for (const entry of queued) {
    if (merges >= limit) {
      // Said out loud rather than silently truncated: a queue that stops after two and
      // reports nothing reads as a queue with two things in it. See the note on
      // MERGES_PER_TICK for why it stops at all.
      out.waiting.push(...queued.slice(queued.indexOf(entry)).map((e) => e.issue.id));
      log(`${queued.length - merges} more on the queue — ${limit} merges is one tick's worth`);
      break;
    }

    const { issue, state } = entry;
    let { spec } = entry;
    let baseKey = `${spec.repo}\n${spec.base}`;
    let where;
    try {
      where = await resolve(spec);
    } catch (err) {
      await record(bd, ws, issue, state, first(err), []);
      out.refused.push(issue.id);
      continue;
    }
    if (!where?.dir) {
      await record(bd, ws, issue, state, where?.reason || `no checkout on this Mac is ${spec.repo}`, []);
      out.refused.push(issue.id);
      continue;
    }

    let view;
    try {
      view = await prApi.view(where.dir, spec.number);
    } catch (err) {
      // A pull request `gh` will not answer about is not a refusal — it is a network, a
      // rate limit or a token, and none of those is this branch's fault. Left where it is.
      log(`${issue.id}: could not read #${spec.number} — ${first(err)}`);
      out.waiting.push(issue.id);
      continue;
    }

    /* ------------------------------------------------------ 0. retargeted since */
    /**
     * bc-xl7n.321.2. The delivery block names the base the pull request had when it was
     * queued; the pull request names the base it has now. They differ when somebody ran
     * the `gh pr edit N --base …` that the dead-base refusal (1z) asks for and queued the
     * same merge-bead again — and every step below (downmerge, baseline, the base's turn,
     * the closing comment) reads `spec.base`, while `gh pr merge` merges into whatever
     * the pull request says. Left alone, the branch would be judged against the dead
     * branch and merged into the live one. The pull request is the truth, so it wins, for
     * the whole of this pass.
     */
    if (view.base && view.base !== spec.base) {
      log(`${issue.id}: #${spec.number} was queued against \`${spec.base}\` and now targets \`${view.base}\` — judging it against \`${view.base}\``);
      spec = { ...spec, base: view.base };
      entry.spec = spec;
      baseKey = `${spec.repo}\n${spec.base}`;
    }

    /* ------------------------------------------------------------------- 1. gone */
    if (String(view.state || '').toUpperCase() !== 'OPEN') {
      const how = view.mergedAt ? `merged as ${String(view.mergeCommit || '').slice(0, 8) || 'a commit'}` : 'closed';
      // bc-t408a: merged, but into a stacked base that had itself already merged — the
      // commits went nowhere, so this is not a delivery and the work bead must not close.
      // Only the direct base is asked: a base that merged after this PR into a dead base of
      // its own leaves this bead closed, and its own bead open (deadBase, bc-xl7n.321.5).
      const prBase = view.base || spec.base;
      const sunk = view.mergedAt ? await deadBase(prApi, where.dir, prBase, { before: view.mergedAt, landed: view.mergeCommit }).catch(() => null) : null;
      if (sunk) {
        const why = deadBaseRefusal(spec, prBase, sunk, { merged: true });
        log(`${issue.id}: ${why}`);
        // bc-xl7n.321.3: a card of its own. The delivery card's Merge can only re-queue
        // this, and the next sweep would raise it again (lib/mergeraise.js `strandedBody`).
        const stranded = { stranded: true, into: sunk.into || '' };
        const raised = raise ? await raise(entry, why, stranded).catch((err) => log(`${issue.id}: ${first(err)}`)) : null;
        if (raised) out.raised.push(issue.id);
        else {
          if (state.refused !== why) await record(bd, ws, issue, state, why, []);
          out.refused.push(issue.id);
        }
        continue;
      }
      if (view.mergedAt) {
        await finish(bd, ws, issue, spec, {
          landed: view,
          baseline: [],
          how: `#${spec.number} was ${how} outside the queue`,
          markMerged,
          tellAdvocate,
          prApi,
          dir: where.dir,
          state,
          // Whatever a reviewer had already written about it, even though the merge itself
          // happened elsewhere: a pull request Adam merged from his phone still went out
          // over an agent's approval, and the closing comment is where the page says so.
          review: reviewState(issue),
          owner,
          autoEndorse,
        });
        out.merged.push(issue.id);
      } else {
        // Closed unmerged is Adam declining it, and the work bead does **not** close: the
        // whole point of a decline is that the work goes back in the queue.
        await bd
          .close(ws, issue.id, `#${spec.number} was closed without merging, so there is nothing left to merge.`, { overClaim: true })
          .catch((err) => log(`${issue.id}: could not close over a closed pull request — ${first(err)}`));
        out.refused.push(issue.id);
      }
      continue;
    }

    /* ------------------------------------------------- 1z. stacked on a dead base */
    /**
     * bc-t408a. Before anything is judged — a green check on a pull request whose base has
     * already merged is a green check on a merge into nowhere. Handed back rather than
     * retargeted here because choosing the new base is a judgement, not a lookup: a stack
     * may need to land on the dead base's own base or on something else, and a wrong guess
     * merges the branch somewhere nobody chose. Once a person has retargeted it with
     * `gh pr edit`, step 0 above picks the new base up and the rest of this pass reads it.
     */
    {
      const prBase = view.base || spec.base;
      const dead = await deadBase(prApi, where.dir, prBase).catch(() => null);
      if (dead) {
        const why = deadBaseRefusal(spec, prBase, dead);
        log(`${issue.id}: ${why}`);
        const raised = raise ? await raise(entry, why).catch((err) => log(`${issue.id}: ${first(err)}`)) : null;
        if (raised) out.raised.push(issue.id);
        else {
          if (state.refused !== why) await record(bd, ws, issue, state, why, []);
          out.refused.push(issue.id);
        }
        continue;
      }
    }

    /* ------------------------------------------------------- 1a. the base is red */
    /**
     * The hold — bc-arf8, and lib/redbase.js for the whole argument.
     *
     * **After `gone` and before everything else**, and both halves of that position are
     * load-bearing. After, because a pull request somebody merged from the phone still
     * has two beads to close and a hold that swallowed that would strand every merge Adam
     * made while the base was red — including, on the day it matters most, the fix's. And
     * before the downmerge, the resolver and the gate, because every one of those is
     * preparation for a merge that is not going to happen this tick: bringing a red base
     * into a branch re-runs its checks against a base that is about to move again, and
     * handing a conflict to a resolver spends one of this Mac's two windows on a rebase
     * that will need doing again after the fix lands.
     *
     * **It costs no attempt and files nothing.** A hold is a wait, exactly as a pending
     * check is — nothing was refused, because nothing was asked of this branch. It must
     * not become `raise` either, however much a card looks like the right way to say it:
     * `raiseMergeCard` takes `merge-queue` *off* the bead, which is a one-way handover to
     * Adam, so a hold that raised would turn a two-minute red into a queue full of pull
     * requests that never come back on their own. What says it instead is the state block,
     * the log line, and `describeMergeQueue`'s count.
     *
     * The state write is guarded on the sentence having changed, so a base that is red for
     * an hour is one write per bead rather than one every thirty seconds — and the sentence
     * carries the hold bead's id, so it changes when the fix bead does.
     */
    const hold = holdFor ? await holdFor(spec, where).catch(() => null) : null;
    if (hold && !exemptFrom(hold, spec)) {
      const why = holdRefusal(hold);
      if (state.refused !== why) await note(bd, ws, issue, { ...state, held: true, refused: why, at: iso() });
      out.held.push(issue.id);
      log(`${issue.id}: holding #${spec.number} — ${why}`);
      continue;
    }
    /**
     * And the sentence taken back the moment it stops being true.
     *
     * The one refusal here the queue has to *withdraw*: every other one is overwritten by
     * the next verdict on the same branch, but a branch that was only ever held has had no
     * verdict — so `main is red` would sit on the merge-bead reading as this branch's own
     * problem, and draw it as *Resolving issues* on the queues board, for as long as it
     * took the base to come back and this branch to be judged. `state` is then reused
     * below, so the tick that lifts the hold judges the branch on the same pass.
     */
    if (state.held) {
      /**
       * And the moment it lifted is kept — bc-91srt.
       *
       * Taking the sentence back is not the whole of the damage a red base does. GitHub
       * builds `refs/pull/N/merge`, so every check that ran while the base was broken is a
       * verdict on a merge with a broken base, and it stays on the pull request afterwards
       * because nothing re-runs it. Judged against a base that is now green, that stale red
       * reads as a failure this branch introduced — which is how #475 and #488 were
       * condemned on 2026-08-18, neither having ever been broken.
       *
       * `gateVerdict` is what uses the stamp, and it drops it as soon as a verdict measured
       * after it exists. Written here rather than there because this is the only place that
       * knows *when*: by the time the gate runs, the hold is already gone.
       */
      Object.assign(state, { held: false, refused: null, heldUntil: iso() });
      await note(bd, ws, issue, state);
    }

    /* ------------------------------------------------- 1b. has anybody reviewed it */
    /**
     * The review gate — bc-36xx.4, and lib/reviewgate.js for the whole argument.
     *
     * **After the hold and before the downmerge**, and both halves of that are the same
     * argument the hold makes one branch up: everything below this point is preparation
     * for a merge that is not going to happen this tick. Bringing the base into a branch
     * nobody has reviewed re-runs its checks and moves the diff *under the reviewer*;
     * handing its conflict to a resolver spends one of this Mac's two windows on a rebase
     * that will need doing again after the review. So a pull request waiting on a review
     * waits exactly where it is.
     *
     * **It costs no attempt and files nothing**, for the reason `awaitingApproval` does
     * not either: nothing was asked of this branch, so nothing refused it. What says it
     * is the state block, the log line and `describeMergeQueue`'s count — never `raise`,
     * which takes `merge-queue` off the bead and is a one-way handover to Adam. The one
     * exception is the escalation below, which is the loop *ending* rather than waiting.
     *
     * Off unless the workspace asked for it. See `reviewGated`: a gate that holds until a
     * verdict appears, in a workspace where nothing ever writes one, is not a slow queue
     * but a stopped one.
     */
    const gated = reviewGated(spec, state, policy);
    /**
     * Read a reviewer's verdict back onto the block before the gate reads it — bc-36xx.22.
     *
     * The comment a ReviewAdvocate writes and the block this gate reads are two different
     * documents on the same bead (`lib/reviewadvocate.js`'s header), and until now nothing
     * turned the first into the second — a reviewer could approve for ever and the gate
     * would keep opening another one. Folded in *here*, one line above `judgeReview`, so a
     * verdict that lands this tick is judged this tick rather than costing a whole extra
     * pass: `syncReviewVerdict` writes the tracker and hands back the state it wrote, and
     * `judgeReview` below reads that rather than re-parsing `issue.notes` a second time.
     */
    let review = reviewState(issue);
    if (gated) {
      const synced = await syncReviewVerdict(bd, ws, prApi, issue, spec, {
        dir: where.dir,
        headSha: view.headSha,
        owner,
        policy,
      }).catch((err) => {
        log(`${issue.id}: could not fold the reviewer's verdict onto #${spec.number} — ${first(err)}`);
        return null;
      });
      if (synced) {
        issue.notes = synced.notes;
        review = synced.review;
        log(
          `${issue.id}: round ${review.round} of the review is on the block now — ${review.verdict}` +
            (synced.submitted ? ', and the review went out on GitHub' : ', but there was no second account to submit it as')
        );
      }
    }

    const outcome = gated
      ? await judgeReview(prApi, where.dir, { review, head: view.headSha }).catch((err) => {
          // Holding, not merging. Everything inside the gate that cannot establish an
          // answer already holds (see `pushedSince`), and a throw is the same state
          // arriving by another route — the one direction that must never fall through to
          // the merge is the one where the queue does not know what it is merging.
          log(`${issue.id}: could not judge the review of #${spec.number} — ${first(err)}`);
          return { act: 'review', why: `the review on this bead could not be read — ${first(err)}`, stale: false };
        })
      : null;

    if (outcome && outcome.act === 'escalate') {
      /**
       * The one review outcome that becomes a card: a reviewer that will not approve this
       * at all, or two rounds that did not agree (`reviewEscalation`, lib/mergebead.js).
       *
       * `raise` rather than a sentence on the bead, because unlike every other branch here
       * this is not a wait — nothing further is going to happen to it on its own, and a
       * merge-bead nobody is acting on and nobody has said anything about is the failure
       * mode this whole queue replaces. Nothing is written when the raise fails, so the
       * next tick tries again, which is the retry `raiseMergeCard` is built to have.
       */
      const raised = raise
        ? await raise(entry, outcome.why, { review: true }).catch((err) => log(`${issue.id}: ${first(err)}`))
        : null;
      // A raise that did not go through is a wait rather than a review: nothing was
      // written, so the next tick tries again — which is the retry `raiseMergeCard` is
      // built to have, and `awaiting` would count it as a pull request nobody has looked
      // at when the truth is that somebody has and it could not be handed over.
      if (raised) out.raised.push(issue.id);
      else out.waiting.push(issue.id);
      log(`${issue.id}: the review of #${spec.number} has to reach a person — ${outcome.why}`);
      /**
       * And to the worker as well — bc-36xx.35, Adam's answer to bc-i9nz7: "a worker window
       * on the veto". Beside the card, never instead of it, and only once the card exists:
       * a raise that did not go through is retried next tick from here, and opening the
       * window before it would hand the same objections over twice.
       *
       * This is the loop ending, so unlike the two doors below there is no next tick through
       * this branch to retry on. A window that cannot go up now is left owed, and the card
       * pass picks it up from the queue block (`vetoOwed`).
       */
      if (raised && openVeto && vetoOwed(state, review)) await handVeto(entry, where.dir, outcome.why);
      continue;
    }

    if (outcome && outcome.act !== 'merge') {
      /**
       * Waiting — on a reviewer, or on the worker answering what a reviewer said.
       *
       * The window is opened every tick it is owed rather than being flagged, because the
       * durable record of whether it is owed is the review block itself: a comment with no
       * answer on it is the whole of the question, and it stops being true the moment the
       * worker writes one through `bin/answer.js`. One window per pull request is
       * `resolveFor`'s job in lib/server.js, exactly as it is for a resolver, and a tick
       * that cannot open one simply says so and waits.
       */
      if (outcome.act === 'answer' && openAnswer) {
        const opened = await openAnswer(entry, where.dir).catch((err) => log(`${issue.id}: ${first(err)}`));
        // `'queued'` is the door saying it asked and the Mac was full — bc-xl7n.129. Still
        // truthy, so nothing that only tests this for a yes has changed its mind; counted
        // apart, because "a window is on it" and "it is in line behind four others" are
        // different answers to the only question this line is ever read for.
        if (opened === 'queued') out.inLine.push(spec.number);
        // `'busy'` — another kind of window (a resolver, a fix) holds this pull request and
        // nothing was typed at it (bc-xl7n.412). Not counted as answering: nobody is.
        else if (opened === 'busy') log(`${issue.id}: #${spec.number} has review comments for its worker, and another window is still on it — the worker is opened once that one is gone`);
        else if (opened) out.answering.push(issue.id);
      }
      /**
       * And the other half of it — bc-36xx.5. `review` is *nobody has judged this*, which
       * is the state every delivered pull request starts in and the state it returns to
       * every time the worker finishes answering, so this is the door the loop goes round.
       *
       * Opened every tick it is owed, exactly as the answer above is, and for the same
       * reason: the durable record of whether a review is owed is the review block on the
       * bead, and it stops saying so the moment a verdict is written. A flag here would be
       * a second answer to a question the block already answers, and a wrong one after a
       * daemon restart — which is precisely the trap the registry has (`resolveFor`,
       * lib/server.js) and precisely why nothing is written here to paper over it.
       *
       * A tick that cannot open one is not a refusal and files nothing. `out.awaiting`
       * below already says this pull request is waiting on a review, which stays true
       * whether a window went up for it this tick or the next.
       */
      if (outcome.act === 'review' && openReview) {
        const opened = await openReview(entry, where.dir, outcome).catch((err) => log(`${issue.id}: ${first(err)}`));
        // Split exactly as the answer above is, and for its reason.
        if (opened === 'queued') out.inLine.push(spec.number);
        else if (opened) out.reviewing.push(issue.id);
      }
      // Guarded on the sentence having changed, for the hold's reason: a review that takes
      // an hour is one write per bead rather than one every thirty seconds.
      const why = reviewRefusal(outcome);
      if (!state.reviewing || state.refused !== why) {
        await note(bd, ws, issue, { ...state, reviewing: true, refused: why, at: iso() });
      }
      out.awaiting.push(issue.id);
      log(`${issue.id}: #${spec.number} is ${why}`);
      continue;
    }

    /**
     * And the sentence taken back the moment it stops being true — the hold's lesson,
     * applied to the other thing this queue waits on that is not about the branch. `state`
     * is reused below so the tick that sees the approval judges the branch on the same
     * pass, rather than a merge costing one more tick than it needed to.
     */
    if (state.reviewing) {
      Object.assign(state, { reviewing: false, refused: null });
      await note(bd, ws, issue, state);
    }

    /* ------------------------------------------------- 1c. is it what it says it is */
    /**
     * The integrity audit — bc-rn07n, and lib/integrityaudit.js for the whole argument.
     *
     * After the review gate and before the downmerge, for the review gate's reason: the
     * three checks measure the head the worker delivered, and bringing the base in first
     * would move the diff under them. Adam's answer to bc-rkf0q makes them hard gates from
     * the start and independent of `reviewRequired`, so `integrity` is the only switch, and
     * `null` (every suite that does not ask for it) is a queue without the audit.
     *
     * - `wait`: a check is still running — no attempt, nothing filed, the sentence on the
     *   block, exactly as a review wait.
     * - `escalate`: I2 or I4 failed, or a check could not run at all — a card for a person.
     *   A person's `/merge` admits it (`state.approved`), which `integrityGated` honours.
     * - `fix`: the independent re-run is red. Back to the worker with the red suites, once
     *   per head, as a red check goes; a second red on the same head becomes a card.
     *
     * A throw holds, never merges: the one direction a failure here must not fall through
     * to is the merge.
     */
    if (integrity && integrityGated(spec, state)) {
      const audit = await integrity.advance(entry, where.dir, view).catch((err) => {
        log(`${issue.id}: the integrity audit of #${spec.number} could not be advanced — ${first(err)}`);
        return { act: 'wait', why: `waiting on the integrity audit: it could not be read — ${first(err)}` };
      });
      if (audit.act === 'escalate' || (audit.act === 'fix' && (!openFix || state.redFix === `integrity:${view.headSha}`))) {
        const raised = raise ? await raise(entry, audit.why).catch((err) => log(`${issue.id}: ${first(err)}`)) : null;
        if (raised) out.raised.push(issue.id);
        else out.waiting.push(issue.id);
        log(`${issue.id}: the integrity audit stopped #${spec.number} — ${audit.why}`);
        continue;
      }
      if (audit.act === 'fix') {
        const fixState = { ...state, refused: audit.why, failure: (audit.block?.i1?.failed || []).map((s) => `red on the independent re-run: ${s}`) };
        const sent = await Promise.resolve()
          .then(() => openFix({ ...entry, state: fixState }, where.dir))
          .catch((err) => log(`${issue.id}: could not send #${spec.number} back to its worker — ${first(err)}`));
        if (sent) {
          await note(bd, ws, issue, { ...fixState, fixing: true, redFix: `integrity:${view.headSha}`, at: iso() });
          out.fixing.push(issue.id);
          log(`${issue.id}: ${audit.why} — sent #${spec.number} back to its worker`);
        } else {
          out.waiting.push(issue.id);
        }
        continue;
      }
      if (audit.act !== 'merge') {
        if (state.refused !== audit.why) await note(bd, ws, issue, { ...state, refused: audit.why, at: iso() });
        out.auditing.push(issue.id);
        log(`${issue.id}: #${spec.number} is ${audit.why}`);
        continue;
      }
      if (state.refused && /^waiting on the integrity audit/.test(state.refused)) {
        Object.assign(state, { refused: null });
        await note(bd, ws, issue, state);
      }
    }

    const mergeState = String(view.mergeState || '').toUpperCase();
    const mergeable = String(view.mergeable || '').toUpperCase();
    const conflicted = mergeable === 'CONFLICTING' || mergeState === 'DIRTY';

    /**
     * And `declined` taken back the moment it stops being true — the same take-back
     * `held` and `reviewing` above get, for the same reason and with the same shape.
     *
     * It is a sentence about a window that is not here any more, and the thing that makes
     * it false is the branch ceasing to conflict — Adam pushed the resolution himself,
     * `main` moved so that it no longer collides, the branch was rebuilt. Left standing it
     * would refuse a resolver to a branch that has a *new* conflict months later, over a
     * window that stood down from a different one. `state` is reused so this tick judges
     * the branch on the same pass.
     */
    if (state.declined && !conflicted) {
      Object.assign(state, { declined: false });
      await note(bd, ws, issue, state);
    }

    /* ------------------------------------------------------------ 2a. changesets */
    /**
     * The advocate writes the log; the branch writes fragments — bc-7vt6r, and
     * lib/changesets.js for the whole of it.
     *
     * In a repo with `.beadcause/changesets.json`, a branch carrying fragments is
     * downmerged **here**, by the advocate, rather than by GitHub's update-branch: the base
     * is merged in, each fragment is numbered and folded into the log, and the result is
     * pushed to the branch as one merge commit. Then the tick ends, like any downmerge
     * that changed content, and the checks run on the commit that will actually land
     * (bc-ysqd.1). `trustChecksAcrossDownmerge` never applies: the diff did change.
     *
     * **Before the conflicted branch, on purpose.** A folded pull request whose number
     * another one took in the meantime reads as CONFLICTING on GitHub: two blocks at the
     * same insertion point. That is not a conflict for a resolver; it is a refold, which
     * is the advocate's own job, and handing it to a window would be the hand-stacking the
     * feature exists to end. A branch that still conflicts somewhere other than the log
     * falls through to the resolver as before.
     *
     * Not bounded by `MAX_DOWNMERGES`: a pull request must not merge without its entry,
     * so there is no "judge it as it stands" for a branch whose log is unfolded. It does
     * take the base's turn, because it is a push that starts CI like any downmerge.
     */
    {
      let folding = await changesets.plan(where.dir, { head: view.headSha, base: spec.base }).catch(() => ({ applies: false }));
      if (folding.unknown && (await refreshOnce(where.dir))) {
        folding = await changesets.plan(where.dir, { head: view.headSha, base: spec.base }).catch(() => ({ applies: false }));
      }
      if (folding.unknown) {
        out.waiting.push(issue.id);
        log(`${issue.id}: #${spec.number}'s head is not in this checkout, so whether it carries changelog fragments cannot be read yet`);
        continue;
      }
      if (folding.applies) {
        const refusedFold = async (reason) => {
          await record(bd, ws, issue, state, `changesets: ${reason}`, []);
          out.refused.push(issue.id);
        };
        if (folding.error) {
          await refusedFold(folding.error);
          continue;
        }
        if (notYourTurn(baseKey, entry)) continue;
        const env = await gitEnvIn(where.dir).catch(() => undefined);
        const titleOf = async (id) => (await bd.show(ws, id).catch(() => null))?.title || null;
        const f = await changesets
          .fold(where.dir, { head: view.headSha, base: spec.base, branch: spec.branch, titleOf, env })
          .catch((err) => ({ action: 'wait', reason: first(err) }));
        if (f.action === 'pushed') {
          takeTurn(baseKey, entry, state);
          await note(bd, ws, issue, { ...state, downmerges: (state.downmerges || 0) + 1, at: iso() });
          out.updated.push(issue.id);
          for (const t of f.retitles || []) {
            await bd.update(ws, t.id, { title: t.title }).catch((err) => log(`${issue.id}: could not retitle ${t.id} — ${first(err)}`));
          }
          log(
            `${issue.id}: brought ${spec.base} into ${spec.branch} and ${f.refold ? 're' : ''}folded its changesets as ` +
              `Entry ${f.entries.map((e) => e.n).join(', ')} — its checks are re-running`
          );
          continue;
        }
        if (f.action === 'hold') {
          if (f.bug && !state.changesetBug) {
            // The advocate owns that region of the file, so a conflict there is a defect in
            // the advocate. Filed once per pull request, never resolved by hand.
            await bd
              .create(ws, {
                title: `Changesets fold-in conflicted on #${spec.number} (${spec.repo}) — a beadcause bug`,
                body: `${f.reason}\n\nMerge bead ${issue.id}. lib/changesets.js should never produce this; do not hand-resolve the log.`,
                type: 'bug',
              })
              .catch((err) => log(`${issue.id}: could not file the changesets bug — ${first(err)}`));
            state.changesetBug = true;
          }
          await refusedFold(f.reason);
          continue;
        }
        if (f.action === 'wait') {
          out.waiting.push(issue.id);
          log(`${issue.id}: could not fold #${spec.number}'s changesets — ${f.reason}`);
          continue;
        }
        // 'conflicted' (somewhere other than the log) falls through to the resolver;
        // 'none' falls through to the ordinary path.
      }
    }

    /* ------------------------------------------------------------- 3. conflicted */
    // Before `behind`, because a conflicted branch is also behind and asking GitHub to
    // update it would only produce the refusal we already have in hand.
    if (conflicted) {
      // A conflict a resolver has already declined does not get another one — bc-5mdsw.
      // The window that stood down read this exact branch against this exact base; a
      // second one re-derives the same hand-back at the cost of a whole session, which is
      // what nine windows on #488 were. It refuses instead, and three of those carry it to
      // the card the stand-down should have produced in the first place.
      const opened =
        state.declined || !openResolver ? null : await openResolver(entry, where.dir).catch((err) => log(`${issue.id}: ${first(err)}`));
      if (opened) {
        await note(bd, ws, issue, { ...state, resolving: true, at: iso(), refused: 'the branch conflicts with its base' });
        out.raised.push(issue.id);
      } else {
        await record(
          bd,
          ws,
          issue,
          state,
          state.declined
            ? declinedRefusal(spec)
            : `the branch conflicts with \`${spec.base}\` and nothing could be opened to resolve it.`,
          []
        );
        out.refused.push(issue.id);
      }
      continue;
    }

    /* ------------------------------------------------------------------ 2. behind */
    /**
     * The downmerge — and the one place this loop could starve a pull request forever.
     *
     * A branch is `BEHIND` whenever anything has landed since it was last updated, and
     * updating it re-runs its checks. On a busy afternoon `main` can move faster than CI
     * finishes, so a queue that unconditionally downmerged-and-waited would hand each
     * branch a fresh base every tick and never once get as far as judging it. The pull
     * request would look busy and never merge, which is the failure mode hardest to
     * notice: every individual tick is doing something sensible.
     *
     * `MAX_DOWNMERGES` is the bound. Past it the branch is judged as it stands — which is
     * safe, because being behind is not by itself a reason GitHub will refuse a merge
     * (only a repo with "require branches to be up to date" turns it into one, and that
     * refusal comes back through `pr.merge` as a sentence like any other). What the
     * downmerge buys is that the checks ran against something close to what will land,
     * and three attempts at that is as much as it is worth spending.
     *
     * Counted separately from `attempts`, deliberately: a downmerge is not a refusal, and
     * folding the two would mean a branch that was merely unlucky about timing being
     * handed to Adam as one that could not be merged.
     */
    /**
     * Set when the downmerge below went in cleanly and the policy lets this tick carry
     * on to the verdict rather than end here — see `trusted` inside it.
     *
     * Declared out here for one reason, and it is the line below the branch: a fall-
     * through leaves `mergeState` reading `BEHIND`, because it is the reading taken
     * before the downmerge and nothing re-reads it. Without this the "for the third
     * time" line would fire on a branch that was downmerged once, which is a sentence
     * that is not true and would be believed.
     */
    let trustedDownmerge = false;

    if (mergeState === 'BEHIND' && (state.downmerges || 0) < MAX_DOWNMERGES) {
      if (notYourTurn(baseKey, entry)) continue;
      const { updated, reason } = await prApi.updateBranch(where.dir, spec.number);
      if (!updated) {
        // Not an attempt, and not a downmerge either. GitHub refusing an update is very
        // often a race with somebody else's merge landing a second earlier, and the next
        // tick asks again.
        out.waiting.push(issue.id);
        log(`${issue.id}: could not bring ${spec.base} in — ${reason}`);
        continue;
      }
      takeTurn(baseKey, entry, state);
      await note(bd, ws, issue, { ...state, downmerges: (state.downmerges || 0) + 1, at: iso() });
      out.updated.push(issue.id);

      /**
       * Whether this tick may go on and judge the branch on the checks it already had —
       * bc-kbvhg, and `trustChecksAcrossDownmerge` in lib/spaces.js for the argument.
       *
       * Two conditions, and both are load-bearing.
       *
       * **The repo asked for it.** Off everywhere by default, because the reason
       * `.github/workflows/test.yml` exists is bc-rcrt's: two branches that each pass
       * alone can still break the base together, and the downmerge is where that gets
       * caught. Skipping the re-run moves that catch from before the merge to after it —
       * the `test` job runs on `push` to the base as well, and lib/redbase.js holds the
       * whole queue on a red base and files the fix. That is a good trade in a repo whose
       * CI runs on its base and a bad one in a repo whose does not, which is exactly the
       * kind of answer a policy is for.
       *
       * **`updated` means there was no conflict.** `pr.updateBranch` refuses on conflict
       * and says so — that refusal is the `continue` above — so reaching here at all is
       * GitHub reporting that the base went in cleanly. Nothing here trusts a resolution:
       * a conflicted branch never gets this far, having been handed to a resolver by the
       * branch above, whose brief still runs the repo's own gate.
       *
       * **And `passing` rather than "not failing".** `rollup` in lib/pr.js reports four
       * states and only one of them is evidence: `pending` and `none` are both *nothing
       * ran*, and `none` is the shape that condemned #480 (bc-ysqd.1). A branch that is
       * anything but green goes down the old path and waits for the re-run, which is the
       * behaviour it would have had anyway — so this can only ever shorten the life of a
       * pull request that was already passing.
       */
      const trusted = !!policy.trustChecksAcrossDownmerge && String(view.checks?.state || '') === 'passing';
      trustedDownmerge = trusted;
      log(
        trusted
          ? `${issue.id}: brought ${spec.base} into ${spec.branch} with no conflict — judging it on the ` +
              `${view.checks?.total || 0} checks it already passed rather than waiting for them to run again`
          : `${issue.id}: brought ${spec.base} into ${spec.branch} — its checks are re-running`
      );
      if (!trusted) continue;
    }
    if (mergeState === 'BEHIND' && !trustedDownmerge) {
      log(`${issue.id}: behind ${spec.base} for the ${MAX_DOWNMERGES}th time — judging it as it stands rather than chasing a base that keeps moving`);
    }

    /* ----------------------------------------------------------------- 4 and 5 */
    const baseline = await prApi.baseChecks(where.dir, spec.base).catch(() => null);
    // Whether the work bead declares anything — bc-eqn1.8.2, and `claimFor` at the top.
    const claim = await claimFor(spec);
    const gateArgs = {
      checks: view.checks,
      baseline: baseline ? baseline.failed : null,
      baseHasChecks: baseline ? baseline.state !== 'none' : null,
      mergeable,
      timedOut: false,
      reviewDecision: view.reviewDecision,
      requireApproval: !!policy.requireApproval,
      // Adam's own approval, given to the queue rather than to GitHub — see the branch in
      // `gateVerdict` and lib/mergeadmit.js. It rides on the bead, so it survives the tick
      // that raised the card asking for it.
      approved: !!state.approved,
      // What the branch's checks were measured against — see the stale branch in
      // `gateVerdict`. Both are ordinary nulls on the overwhelming majority of ticks: a
      // bead that was never held has no stamp, and the gate then cannot ask the question
      // at all, which is the direction that stops merges rather than letting them through.
      checksAt: view.checks?.at || null,
      heldUntil: state.heldUntil || null,
      claim,
    };
    let verdict = gateVerdict(gateArgs);

    /**
     * A red check whose suites may be the base's — bc-ip8t0.69, `suiteJudgement` above.
     *
     * Only for a refusal about a check (`broke`), on a finished run, and **not while the
     * drift arm below may still bring the base in**: a run against an old base is re-run
     * rather than judged, and that is the cheaper and better answer. Past that budget, or
     * on a branch that is current, the branch's red suites are run on the base's tip, and
     * the verdict is taken again with what they said — it merges only if every suite the
     * check named is red there too, and otherwise refuses in the words of the suites that
     * are not.
     */
    if (
      verdict.broke?.length &&
      String(view.checks?.state || '') !== 'pending' &&
      typeof prApi.failedSuites === 'function' &&
      typeof prApi.suitesOnBaseTip === 'function'
    ) {
      const key = `${spec.repo || ''}#${spec.number}@${view.checks?.at || view.headSha || ''}`;
      let judged = suiteCache.get(key);
      const fresh = judged === undefined;
      if (fresh) {
        const budget = (state.downmerges || 0) + (state.downmergeRefusals || 0) < MAX_DOWNMERGES;
        const drift = budget ? await behind(where.dir, view.headSha, spec.base).catch(() => null) : null;
        if (!(typeof drift === 'number' && drift > 0)) {
          judged = await suiteJudgement(prApi, where.dir, spec.base, view, verdict.broke).catch(() => null);
          suiteCache.set(key, judged);
          if (suiteCache.size > SUITE_CACHE_MAX) suiteCache.delete(suiteCache.keys().next().value);
        }
      }
      if (judged) {
        verdict = gateVerdict({ ...gateArgs, suites: judged });
        const theirs = judged.base.filter((r) => r.red).map((r) => r.suite);
        if (fresh) log(
          `${issue.id}: judged #${spec.number}'s red suites on ${judged.at} — ` +
            (verdict.broke?.length
              ? `${(verdict.suites || []).join(', ') || 'some'} not red there, so still refused`
              : `${theirs.join(', ')} red there too, so not counted against it`)
        );
      }
    }

    /**
     * The stamp has done its job the moment a verdict measured after it exists.
     *
     * Dropped rather than left, for `held`'s own reason one branch up: a field the queue
     * writes about a condition that has ended is a field that reads as current for as long
     * as it sits there. Once the checks have run since the base came back, they are simply
     * this branch's checks again, and nothing should be asking what they were measured
     * against.
     */
    if (state.heldUntil && !verdict.stale) {
      Object.assign(state, { heldUntil: null });
      await note(bd, ws, issue, state);
    }

    // A turn ends when its checks have: from here this branch merges, is refused, or is
    // judged stale, and none of those is CI running for it. Released now, so the next
    // branch on the base can take the turn later in this same tick.
    const checksRunning = String(view.checks?.state || '') === 'pending';
    if (state.turnAt && !checksRunning && baseTurn.get(baseKey) !== spec.number) {
      Object.assign(state, { turnAt: null });
      await note(bd, ws, issue, state);
    }

    if (!verdict.merge && !verdict.refused && verdict.awaitingApproval) {
      // A wait, not a refusal — nothing was asked, so nothing was refused. It costs no
      // attempt and it is raised once rather than every tick: `raise` is what puts the
      // card in the inbox where the approval is one tap, and the `resolving` flag is
      // reused to mean "somebody has been asked about this one".
      if (!state.resolving && raise) {
        const raised = await raise(entry, '', { approval: true, baseline: verdict.baseline }).catch((err) =>
          log(`${issue.id}: ${first(err)}`)
        );
        if (raised) await note(bd, ws, issue, { ...state, resolving: true, at: iso() });
      }
      out.waiting.push(issue.id);
      continue;
    }

    if (!verdict.merge) {
      /**
       * Pending is `gateVerdict`'s refusal and this tick's wait, and the disagreement is
       * deliberate rather than an oversight.
       *
       * That sentence — "N of M checks were still running after five minutes" — was
       * written for `bin/deliver.js`, a process whose whole job was one pull request and
       * which really had waited. Nothing here waits, so nothing here has run out of
       * patience: the next tick is a minute away. Spending an attempt on it would mean a
       * pull request with slow CI reaching Adam as a card three ticks after it was filed,
       * with nothing wrong with it.
       */
      if (checksRunning) {
        /**
         * Checks that are only *cancelled* are not running, and nothing will ever finish
         * them — bc-axipn. `rollup` in lib/pr.js counts a cancelled run as pending rather
         * than failing, because a cancelled run is not a verdict: a force-cancel to free a
         * runner on 2026-09-30 read as "4 checks failing … came in with this branch" on
         * ~50 pull requests at once, and three ticks of that ejects every one of them. But
         * a wait on a run nobody will re-run is a wait for ever, so the queue re-runs it —
         * which starts CI for this branch, and so takes the base's turn like a downmerge.
         */
        const stalled = (view.checks?.cancelled || 0) > 0 && view.checks.cancelled >= (view.checks.pending || 0);
        if (stalled && typeof prApi.rerunCancelled === 'function') {
          if (notYourTurn(baseKey, entry)) continue;
          const { rerun, reason } = await prApi.rerunCancelled(where.dir, view.headSha).catch((err) => ({
            rerun: 0,
            reason: first(err),
          }));
          if (rerun > 0) {
            takeTurn(baseKey, entry, state);
            await note(bd, ws, issue, { ...state, at: iso() });
            out.updated.push(issue.id);
            log(`${issue.id}: its checks were cancelled, not failed — re-ran ${rerun} run${rerun === 1 ? '' : 's'}`);
          } else {
            log(`${issue.id}: its checks were cancelled and could not be re-run — ${reason || 'no cancelled run found'}`);
          }
          out.waiting.push(issue.id);
          continue;
        }
        // CI is running for this branch, so it holds its base's turn: nothing else on the
        // base is brought in behind it until these finish. First come, since the holder
        // of last tick's turn is sorted first.
        // Stamped once, not every tick: the stamp is what sorts it first next time, and a
        // bd write per tick per waiting branch is a cost with nothing new in it.
        if (!baseTurn.has(baseKey)) {
          const stamped = !!state.turnAt;
          baseTurn.set(baseKey, spec.number);
          if (!stamped) {
            state.turnAt = iso();
            await note(bd, ws, issue, { ...state, at: iso() });
          }
        }
        out.waiting.push(issue.id);
        continue;
      }
      /**
       * And a verdict measured against a base that is gone is a wait for the same reason
       * — bc-91srt, and `gateVerdict`'s stale branch for the whole of why.
       *
       * It must not reach `record`. Nothing was asked of this branch since the base came
       * back, so nothing refused it, and spending an attempt here is precisely how a pull
       * request that was never broken becomes a card: three ticks inside one outage and
       * #475 was gone. The sentence is still written, because a wait nobody can read is
       * how the last one hid — but written only when it changed, for the hold's reason
       * one branch up.
       */
      if (verdict.stale) {
        /**
         * And the wait given the producer its own sentence promises — bc-xl7n.121.
         *
         * "Nothing is counted against it until they have run again" is only a wait if
         * something runs them again. The docblock in `gateVerdict` names the downmerge as
         * that something and stakes the safety claim on it — *"which is what makes this a
         * wait rather than a deadlock: a branch whose checks predate the repair is behind
         * the repaired base by construction"* — and the git relationship is exactly as it
         * says. The **field** the `BEHIND` arm above tests is not: `mergeStateStatus` only
         * reaches `BEHIND` under a branch-protection rule this repo does not have, so on
         * `NeanderthalMan/beadcause` that arm has never fired and the promised remedy was
         * unreachable. Twelve pull requests sat here for five days, four of them green.
         *
         * So the reading is taken in the checkout instead (`behindBase`), and only here —
         * a branch whose checks are current is judged exactly as it was, because making
         * every queued branch downmerge on an unprotected repo is the failure
         * `MAX_DOWNMERGES` was written about rather than a fix for this one.
         *
         * **Bounded by the ask, counted by what the ask did** — bc-johbj. The `BEHIND` arm
         * above deliberately does not count a refused update, because there a refusal is
         * usually a race with somebody else's merge landing a second earlier and the next
         * tick asks again. Here the *bound* must count it: this path is reached only when
         * git has already said there is something to bring in, so an update GitHub will
         * not perform is a standing condition rather than a race, and not bounding it
         * would spend a GitHub write every thirty seconds for ever.
         *
         * But it must not be counted as a **downmerge**, and the first tick on the shipped
         * fix is the proof. `pr.updateBranch` was running as the ambient `gh` account,
         * which has no `push` here, and GitHub masks that as a 404 — so all twelve held
         * pull requests were refused and all twelve had `downmerges: 1` written against
         * them for a merge that never happened. Two more ticks and the sentence below
         * would have told Adam *"Its base has been brought in 3 times already"* about a
         * base that was never once brought in: an invisible indefinite wait replaced by a
         * visible permanent dead end carrying a false explanation. So the refusals are
         * their own counter and the last reason is kept, which is what lets the exhausted
         * sentence say what actually happened — and, when it is a standing condition of
         * the *environment* rather than of the branch, say that out loud instead of
         * blaming the branch. `downmerges` now means the same thing in both arms: the
         * number of times the base actually went in, which is what `mergeReport` has always
         * claimed of it in prose.
         *
         * Still no attempt, and that is unchanged: nothing has been asked of this branch's
         * *diff*, so nothing has refused it, and this must not reach `record`.
         */
        const broughtIn = state.downmerges || 0;
        const refusals = state.downmergeRefusals || 0;
        const spent = broughtIn + refusals;
        const exhausted = spent >= MAX_DOWNMERGES;
        /**
         * The route back — bc-xl7n.144. Exhausted no longer means "never asked again": it
         * means "asked at most once per `REPROBE_INTERVAL_MS`", read off a clock of its
         * own so it cannot be reset by an unrelated write to this same state (`at` is
         * stamped by half a dozen call sites in this module that have nothing to do with
         * this budget).
         */
        const probedAt = Date.parse(String(state.staleProbedAt || ''));
        const dueForReprobe = exhausted && (!Number.isFinite(probedAt) || Date.now() - probedAt >= REPROBE_INTERVAL_MS);
        const asked = !exhausted || dueForReprobe;
        let drift = asked ? await behind(where.dir, view.headSha, spec.base).catch(() => null) : null;
        /**
         * And the one answer that was never an answer — bc-xl7n.164.
         *
         * `null` is "could not tell", and much the commonest cause of it here is also the
         * cheapest to fix: this checkout has simply never seen the branch's head. Nothing
         * on the queue's path brings origin up to date, so that null was permanent — the
         * downmerge was skipped, the checks stayed older than the base, and the next tick
         * asked the same unanswerable question. Twenty-eight pull requests were in exactly
         * that state on 2026-09-20, four of them this epic's own, none of them spending an
         * attempt and therefore none of them ever reaching a card.
         *
         * So refresh origin once and ask again. Only on the null — a branch that answered a
         * number needs nothing — and only when the budget allowed the ask in the first
         * place, because a network read for a reading that is not going to be taken buys
         * nothing. If it still cannot be read afterwards, the head genuinely is not on
         * origin, and `out.unmeasured` is what says so out loud.
         */
        let refetched = false;
        if (asked && drift === null && refresh) {
          refetched = await refreshOnce(where.dir);
          if (refetched) drift = await behind(where.dir, view.headSha, spec.base).catch(() => null);
        }
        if (typeof drift === 'number' && drift > 0) {
          // The arm that brought main into ~50 branches in one tick when the hold lifted on
          // 2026-09-30 — bc-lkddg. One per base, like every other downmerge.
          if (notYourTurn(baseKey, entry)) continue;
          const { updated, reason } = await prApi.updateBranch(where.dir, spec.number);
          if (updated) takeTurn(baseKey, entry, state);
          await note(
            bd,
            ws,
            issue,
            updated
              ? // The condition cleared. Whatever exhausted it no longer applies, so the
                // clock that rate-limited the ask has nothing left to rate-limit.
                { ...state, downmerges: broughtIn + 1, refused: verdict.refused, staleProbedAt: null, at: iso() }
              : {
                  ...state,
                  downmergeRefusals: refusals + 1,
                  downmergeRefusal: String(reason || '').slice(0, 200),
                  refused: verdict.refused,
                  staleProbedAt: exhausted ? iso() : state.staleProbedAt,
                  at: iso(),
                }
          );
          if (updated) {
            out.updated.push(issue.id);
            log(
              `${issue.id}: brought ${spec.base} into ${spec.branch} — it was ${drift} commit${drift === 1 ? '' : 's'} behind ` +
                `and its checks predated the base coming back, so they are re-running`
            );
          } else {
            out.waiting.push(issue.id);
            log(`${issue.id}: could not bring ${spec.base} in — ${reason}`);
          }
          continue;
        }
        // No ask went out this tick — either the budget was already spent and this was
        // not the interval's reprobe, or it was and there was nothing to bring in. A
        // reprobe that ran is spent either way, so the next one waits a full interval
        // rather than the next tick.
        const refusedChanged = state.refused !== verdict.refused;
        if (dueForReprobe || refusedChanged) {
          await note(bd, ws, issue, {
            ...state,
            ...(refusedChanged ? { refused: verdict.refused } : {}),
            ...(dueForReprobe ? { staleProbedAt: iso() } : {}),
            at: iso(),
          });
        }
        // Counted here rather than in `waiting`, so the tick can say this out loud — see
        // `out.stale`. A branch that has had its base brought in `MAX_DOWNMERGES` times and
        // is *still* stale is not waiting on the queue any more, and neither is one whose
        // head this checkout cannot see; either way the list is the only thing that says so.
        out.stale.push(spec.number);
        // Named as well as counted, for `stale`'s own reason one field up: this is the half
        // of the hold with no remedy at all, and a list of numbers is the only thing that
        // answers "which ones" — a log line per tick per branch never has. Only when the
        // reading was actually taken: a budget that refused the ask has not failed to
        // measure anything, it has declined to look.
        if (asked && drift === null) out.unmeasured.push(spec.number);
        log(
          `${issue.id}: #${spec.number} — ${verdict.refused}` +
            (exhausted
              ? broughtIn > 0
                ? ` Its base has been brought in ${broughtIn} time${broughtIn === 1 ? '' : 's'} already.`
                : // Never once brought in, and saying otherwise is the sentence bc-johbj
                  // exists to stop. GitHub refused every ask, so the reason it gave is the
                  // only thing here that points at the actual problem.
                  ` Its base could not be brought in at all — GitHub refused ${refusals} time${refusals === 1 ? '' : 's'}` +
                  `${state.downmergeRefusal ? `, last saying: ${state.downmergeRefusal}` : ''}.`
              : drift === null
                ? // Which of the two nulls this is, because they want different acts: one is
                  // a checkout that needed refreshing and now has been, the other is a head
                  // that is not on origin at all. Before bc-xl7n.164 both read as the first
                  // and neither was ever acted on.
                  refetched
                  ? ` Its head ${String(view.headSha || '').slice(0, 9)} is not in this checkout even after origin was ` +
                    'refreshed, so nothing could be brought in.'
                  : ' This checkout cannot say whether it is behind its base and could not refresh origin, ' +
                    'so nothing was brought in.'
                : '')
        );
        continue;
      }
      /**
       * Red because GitHub never started the job — bc-lca3m.10.
       *
       * A billing block or a spending limit fails every job before a runner is allocated:
       * conclusion `failure`, no steps, no log, and an annotation that says why. That is a
       * verdict about the account, not the branch, so it must not reach `record` — three
       * ticks of it eject every open pull request to a card — and it must not downmerge
       * either, because the re-run it buys is refused the same way and spends the budget.
       * It waits, says so on the queue's card, and is re-judged the moment a run happens.
       *
       * Asked once per set of runs: the answer is kept against the checks' `at`, so a
       * branch sitting through an outage costs one `gh` call, not one a tick.
       */
      if (verdict.broke?.length && typeof prApi.notStarted === 'function') {
        const at = view.checks?.at || '';
        let refusedBy = at && state.notStartedAt === at ? state.notStarted || '' : null;
        if (refusedBy === null) {
          const found = await prApi.notStarted(where.dir, view.checks?.failedUrls || []).catch(() => null);
          refusedBy = found ? `CI not started: ${found.reason}${found.message ? ` — ${found.message}` : ''}` : '';
          Object.assign(state, { notStarted: refusedBy, notStartedAt: at || null });
          await note(bd, ws, issue, { ...state, at: iso() });
        }
        if (refusedBy) {
          out.notStarted.push(spec.number);
          out.notStartedWhy[spec.number] = refusedBy.split(' — ')[0];
          log(`${issue.id}: #${spec.number} is red only because ${refusedBy} — waiting, no attempt spent`);
          continue;
        }
      }
      /**
       * Red, but measured against a base that has since moved — bc-pe3fr.
       *
       * A check run is a verdict on the branch merged with the base *as it stood when the
       * run fired*. When the base has moved on since, a red result there says nothing
       * certain about what would land now: on 2026-09-30 seven re-admitted pull requests
       * were refused within five minutes on runs from hours earlier — runs GitHub never
       * started (billing), runs a session cancelled, and afternoon load flakes — on bases
       * 35+ commits old. Adam: "can they sit in queue until their turn and THEN rebuild?"
       *
       * So a red branch that the checkout says is behind its base is brought up to date and
       * re-tested **on its turn** (`DOWNMERGE_ONE_AT_A_TIME`) instead of refused, and waits
       * untouched until then. Only a red run against the current base is a refusal.
       * Bounded by `MAX_DOWNMERGES`, like every downmerge here, so a branch that is really
       * broken is refused on its fresh run rather than re-tested for ever — and so is one
       * whose base keeps moving under it, which is the `BEHIND` arm's argument again.
       */
      if (verdict.broke?.length && (state.downmerges || 0) + (state.downmergeRefusals || 0) < MAX_DOWNMERGES) {
        const drift = await behind(where.dir, view.headSha, spec.base).catch(() => null);
        if (typeof drift === 'number' && drift > 0) {
          if (notYourTurn(baseKey, entry)) continue;
          const { updated, reason } = await prApi.updateBranch(where.dir, spec.number);
          if (updated) {
            takeTurn(baseKey, entry, state);
            await note(bd, ws, issue, { ...state, downmerges: (state.downmerges || 0) + 1, at: iso() });
            out.updated.push(issue.id);
            log(
              `${issue.id}: red on ${verdict.broke.join(', ')}, but those ran against a base ${drift} commit` +
                `${drift === 1 ? '' : 's'} behind — brought ${spec.base} in to test it again rather than refuse it`
            );
            continue;
          }
          // An update GitHub will not do is usually a conflict with the moved base; the
          // next tick's `mergeable` says so and hands it to a resolver. Not a refusal of
          // the branch's diff, so no attempt — but counted, so a standing refusal is bounded.
          await note(bd, ws, issue, {
            ...state,
            downmergeRefusals: (state.downmergeRefusals || 0) + 1,
            downmergeRefusal: String(reason || '').slice(0, 200),
            at: iso(),
          });
          out.waiting.push(issue.id);
          log(`${issue.id}: red on checks that predate its base, and ${spec.base} could not be brought in — ${reason}`);
          continue;
        }
      }
      /**
       * What the red check actually said — bc-xl7n.116.
       *
       * The refusal above names the check and nothing else, and on a repo with one check
       * called `test` that is the same sentence for every red pull request there has ever
       * been. The fact that decides whether this is a two-line fix or a flake is inside
       * the log, and reading it has cost an advocate or a human a trip to GitHub every
       * time — #543 on 2026-08-21, where the answer was a bare `fs.rmSync` in the suite
       * the branch itself adds and accepting the flake reading would have turned `main`
       * red for everybody.
       *
       * **Only on a refusal about a check**, which is what `broke` is: `gateVerdict` fills
       * it with the names the branch is red on and the base is not, and leaves it empty on
       * every other refusal. GitHub said no, no checkout, a timeout — none of those has a
       * check log to read.
       *
       * **And only once per distinct refusal.** The download is the failing job's whole
       * log, which on this repo is about two megabytes, and a refusal the queue is going to
       * repeat verbatim for three ticks has nothing new in it. A refusal that *changed* is
       * a different failure and gets a fresh read; one that could not be read leaves the
       * refusal exactly the sentence it would have been.
       */
      let failure = [];
      if (verdict.broke?.length) {
        const unchanged = refusalKey(state.refused) === refusalKey(verdict.refused);
        failure = unchanged && state.failure?.length ? state.failure : [];
        if (!failure.length && prApi.checkFailure) {
          failure = await prApi.checkFailure(where.dir, view.checks?.failedUrls || []).catch(() => []);
        }
      }
      /**
       * The claim gate's half on the work bead — lib/capa.js's refusal record, its label,
       * and only when the refusal is new.
       *
       * The merge-bead carries the queue's own account as it does for every refusal, and
       * `record` below counts it toward `MAX_ATTEMPTS` and the card exactly as it would a
       * red check. What the work bead gets is the evidence the control ran, which is the
       * whole of what bc-eqn1.8 asks a refusal to be — written once per distinct refusal
       * rather than once a tick, compared through `refusalKey` the way `record` compares,
       * so a bead that stays silent for three ticks carries one record and not three. A
       * tracker that will not take the write does not stop the refusal.
       */
      if (verdict.unclaimed && verdict.record && refusalKey(state.refused) !== refusalKey(verdict.refused)) {
        try {
          await bd.comment(ws, spec.bead, refusalComment(verdict.record));
          await bd.addLabel(ws, spec.bead, REFUSAL_LABEL);
        } catch (err) {
          log(`${issue.id}: could not record the claim gate's refusal on ${spec.bead} — ${first(err)}`);
        }
      }
      /**
       * A red check about files this branch does not touch — bc-dgx7.210.
       *
       * The drift block above is bounded by `MAX_DOWNMERGES`, and on a busy base a branch
       * can spend that bound on downmerges that predate the fix and then be refused as the
       * author of a failure in a file it never changed (#454, three attempts). When the
       * log names only files outside `git diff <base>...<branch>` and the branch is behind,
       * bring the base in and re-test on its turn, no attempt spent, on its own bound
       * (`foreignDownmerges`) so a branch whose base stays red is still judged eventually.
       */
      if (verdict.broke?.length && failure.length && prApi.filesTouched && (state.foreignDownmerges || 0) < MAX_DOWNMERGES) {
        const touched = await prApi.filesTouched(where.dir, spec.number).catch(() => []);
        if (failureOutsideDiff(failure, touched)) {
          const drift = await behind(where.dir, view.headSha, spec.base).catch(() => null);
          if (typeof drift === 'number' && drift > 0) {
            if (notYourTurn(baseKey, entry)) continue;
            const { updated, reason } = await prApi.updateBranch(where.dir, spec.number);
            if (updated) {
              takeTurn(baseKey, entry, state);
              await note(bd, ws, issue, {
                ...state,
                downmerges: (state.downmerges || 0) + 1,
                foreignDownmerges: (state.foreignDownmerges || 0) + 1,
                at: iso(),
              });
              out.updated.push(issue.id);
              log(
                `${issue.id}: red on files outside its diff, ${drift} commit${drift === 1 ? '' : 's'} behind ` +
                  `${spec.base} — brought it in to test again rather than blame the branch`
              );
              continue;
            }
            await note(bd, ws, issue, {
              ...state,
              foreignDownmerges: (state.foreignDownmerges || 0) + 1,
              downmergeRefusal: String(reason || '').slice(0, 200),
              at: iso(),
            });
            out.waiting.push(issue.id);
            log(`${issue.id}: red on files outside its diff, and ${spec.base} could not be brought in — ${reason}`);
            continue;
          }
        }
      }
      /**
       * bc-5mbtq: the same failed run, read again, is not another attempt. #8 went from 0
       * to 3 attempts and became a card on one CI run nobody restarted. So a refusal on
       * exactly what the last one was measured on (`testedKey`) asks GitHub to re-run the
       * failed jobs, once, and waits; the re-run comes back with new job links, which is a
       * new key, and only that counts. Where no re-run can be had (no Actions run behind
       * the checks, GitHub refused, or one was already asked for this key and nothing
       * changed) it counts as before, so a branch that cannot be re-tested still reaches
       * the card instead of waiting for ever.
       */
      const tested = testedKey(view);
      const sameRun = tested && state.tested === tested && refusalKey(state.refused) === refusalKey(verdict.refused);
      if (sameRun && state.reranFor !== tested && typeof prApi.rerunFailed === 'function') {
        const { rerun, reason } = await prApi
          .rerunFailed(where.dir, view.checks?.failedUrls || [])
          .catch((err) => ({ rerun: 0, reason: first(err) }));
        state.reranFor = tested;
        await note(bd, ws, issue, { ...state, at: iso() });
        if (rerun > 0) {
          out.waiting.push(issue.id);
          log(`${issue.id}: the same failed run as last time — asked GitHub to re-run its failed jobs once rather than count it again`);
          continue;
        }
        log(`${issue.id}: the same failed run as last time, and it could not be re-run (${reason}) — counting it`);
      } else if (sameRun && state.reranFor === tested && Date.now() - Date.parse(state.at || 0) < RERUN_PATIENCE_MS) {
        // Asked already, and GitHub has not swapped the old jobs out of the rollup yet.
        // `at` is when the re-run was asked: nothing writes the block while this waits.
        out.waiting.push(issue.id);
        log(`${issue.id}: waiting on the re-run asked for its failed jobs`);
        continue;
      }
      await record(bd, ws, issue, { ...state, tested }, verdict.refused, verdict.baseline, failure);
      out.refused.push(issue.id);
      continue;
    }

    /* ---------------------------------------------- the base since the checks fired */
    /**
     * A green branch whose base has moved since its checks fired — bc-rcrt.3, bc-rcrt.4,
     * and one gate for both since bc-rcrt.5.
     *
     * The verdict above is true of a combination that is no longer the one about to land:
     * merging now would put on `main` something nothing tested, which is bc-rcrt's whole
     * failure, inside the mechanism built to stop it. On a repo that requires branches to
     * be current GitHub says so as `BEHIND` and the arm further up brings the base in; on
     * this one it never does (see `behindBase`), so the queue asks for itself, and there
     * are two ways it can know.
     *
     * - **This tick merged into the same base** (`movedBases`). The checks it read ran
     *   before that merge by construction, and this checkout's `origin/<base>` has not
     *   been fetched since, so measuring would answer from before the merge. The tick
     *   knows without asking — and it is also the answer when the measurement below
     *   fails, which is why it is kept rather than folded into it.
     * - **Something landed after the run began** (`landedSince`, measured against
     *   `fired`, lib/pr.js). Not "is it behind": every queued branch is behind a `main`
     *   that moves forty times a day, and a run that fired after the base moved has
     *   already tested the new base through GitHub's merge ref. **Only on `passing`** —
     *   `none` has nothing to re-run — and **"could not tell" merges as before**, and
     *   says so: holding every branch with no start time on its checks would stall the
     *   queue on a reading that was never available.
     *
     * **One gate, so one rule for the downmerge it ends in** — and above all the base's
     * turn (`DOWNMERGE_ONE_AT_A_TIME`, bc-lkddg). The two halves were written as two
     * blocks on two branches that never saw each other, and the cross-tick one called
     * `updateBranch` with no turn check: the tick after any merge brought the base into
     * every green branch whose checks predated it, which is the "57 downmerged" storm
     * bc-lkddg was filed to stop, on the path most green branches take.
     *
     * **Counted as a downmerge and bounded by `MAX_DOWNMERGES`**: on a busy base a branch
     * whose CI takes longer than the gap between merges would be downmerged every tick and
     * never judged. Past the bound it merges as it stands — the valve the `BEHIND` arm
     * already argues for, not a new hole. **A refused update is a wait**, never a merge on
     * the old checks: the usual reason is a conflict with what just landed, and the next
     * tick's `mergeable` hands that to a resolver.
     *
     * **Not in a repo that trusts checks across a downmerge** (`trustChecksAcrossDownmerge`,
     * bc-kbvhg): that repo has chosen to catch a bad combination on its base's own CI after
     * the merge, which is exactly this case.
     */
    const passing = String(view.checks?.state || '') === 'passing';
    const movedThisTick = movedBases.has(baseKey) && !(policy.trustChecksAcrossDownmerge && passing);
    const since = view.checks?.fired || null;
    let arrived;
    if (!movedThisTick && !policy.trustChecksAcrossDownmerge && !trustedDownmerge && passing) {
      arrived = since
        ? await arrivedSince(where.dir, { head: view.headSha, base: spec.base, number: spec.number, since }).catch(() => null)
        : null;
    }
    const moved = movedThisTick || (typeof arrived === 'number' && arrived > 0);
    if (moved) {
      const why = movedThisTick
        ? `${spec.base} moved under it this tick`
        : `${arrived} commit${arrived === 1 ? '' : 's'} landed on ${spec.base} after its checks fired (${since})`;
      if ((state.downmerges || 0) < MAX_DOWNMERGES) {
        if (notYourTurn(baseKey, entry)) continue;
        const { updated, reason } = await prApi.updateBranch(where.dir, spec.number);
        if (updated) {
          takeTurn(baseKey, entry, state);
          await note(bd, ws, issue, { ...state, downmerges: (state.downmerges || 0) + 1, at: iso() });
          out.updated.push(issue.id);
          log(`${issue.id}: green, but ${why} — brought ${spec.base} in rather than merging on a combination nothing tested`);
        } else {
          out.waiting.push(issue.id);
          log(`${issue.id}: green, but ${why}, and it could not be brought in — ${reason}`);
        }
        continue;
      }
      log(`${issue.id}: green, but ${why}; its base has been brought in ${MAX_DOWNMERGES} times already — merging it as it stands`);
    } else if (arrived === null) {
      log(`${issue.id}: could not tell whether ${spec.base} moved since its checks fired — merging on the checks it has`);
    }

    /* --------------------------------------------------------------- the merge */
    let landed;
    try {
      // `deleteBranch: false` for lib/tidy.js's reason, which is unchanged by the merge
      // moving here: the worktree sweep finds out a pull request landed by asking about
      // its branch, so the branch outliving the merge is load-bearing.
      landed = await prApi.merge(where.dir, spec.number, { method: spec.method, deleteBranch: false });
    } catch (err) {
      await record(bd, ws, issue, state, first(err).replace(/[.!?]?$/, '.'), verdict.baseline);
      out.refused.push(issue.id);
      continue;
    }

    merges += 1;
    movedBases.add(baseKey);
    if (afterMerge) {
      try {
        await afterMerge(entry, landed, where);
      } catch (err) {
        // The merge has happened. Nothing this throws can un-happen it, and a sweep that
        // failed is a red chip on a board rather than a lost merge — lib/mergesweep.js
        // makes the same argument about its own record.
        log(`${issue.id}: merged #${spec.number}, but the sweep behind it did not run — ${first(err)}`);
      }
    }
    await finish(bd, ws, issue, spec, {
      landed,
      baseline: verdict.baseline,
      how: '',
      markMerged,
      tellAdvocate,
      announceLanding,
      prApi,
      dir: where.dir,
      state,
      // The block as this tick left it — `syncReviewVerdict` may have written the approval
      // moments ago, and the closing comment has to name the approval that released *this*
      // merge rather than whatever the bead said when the tick began.
      review,
      owner,
      autoEndorse,
    });
    out.merged.push(issue.id);
  }

  return out;
}

/**
 * Write the queue's state back, and nothing else.
 *
 * A read-modify-write of the whole `notes` field, because bd has no way to edit part of
 * one — `withQueueBlock` cuts the block out by its markers so anything else in there
 * survives.
 */
async function note(bd, ws, issue, state) {
  const notes = withQueueBlock(issue.notes || '', state);
  await bd.update(ws, issue.id, { notes }).catch(() => {});
}

/**
 * Fold a fresh verdict off the merge-bead's comments onto its review block, and submit the
 * real review on GitHub — bc-36xx.22, and lib/reviewsync.js for the pure translation this
 * wraps in the writes it needs. `null` when there is nothing fresh: the ordinary tick, since
 * a review is minutes of somebody reading a diff and most ticks land in between.
 *
 * The one call this always costs when the gate applies at all is `bd.comments` — the
 * durable record of whether a verdict is waiting is the comments themselves, in the same
 * shape `holdFor` and the gate itself already cost a call apiece to answer their own
 * questions.
 *
 * Runs under `reviewerFor`'s identity, resolved once and reused for the body's provenance
 * line and the submission itself. A second GitHub account nobody promised is the ordinary
 * case here (`reviewerFor`, lib/pr.js) and every path below already handles a `null` one:
 * the block is written either way, `submitted` says whether GitHub actually has a copy of
 * it, and `approvedReview` is what makes an unsubmitted approval read as *recorded* rather
 * than refused.
 *
 * `approve()` for a bare approval; `submitReview()` — general since #533 — for anything
 * that carries inline comments, approving or not, because `approve()` has no way to attach
 * one. The disclaimer comment (`approvalComment`, "that approval is an agent's, not
 * yours") only ever follows an approval that actually went out: nothing on a
 * `REQUEST_CHANGES` review could be mistaken for a person's tick, and a bare approval
 * already carries its own disclaimer as `approve()`'s trailing `note`.
 */
async function syncReviewVerdict(bd, ws, prApi, issue, spec, { dir, headSha = '', owner = 'a person', policy = {} } = {}) {
  const state = reviewState(issue);
  const comments = await bd.comments(ws, issue.id);
  const verdict = freshVerdict(comments, state);
  if (!verdict) return null;

  let identity = null;
  try {
    identity = prApi.reviewerFor ? await prApi.reviewerFor(dir) : null;
  } catch {
    identity = null;
  }
  const reviewer = identity?.login || '';
  const body = approvalNote(verdict, { owner, reviewer, bead: issue.id, round: verdict.round });
  const inline = inlineComments(verdict);
  const disclaimer = () => approvalComment({ owner, reviewer, bead: issue.id, agent: REVIEW_ADVOCATE, human: !!policy.requireApproval });

  let submission;
  if (verdict.approved && !inline.length) {
    submission = await prApi.approve(dir, spec.number, { body, note: disclaimer() });
  } else {
    const event = verdict.approved ? 'APPROVE' : 'REQUEST_CHANGES';
    submission = await prApi.submitReview(dir, spec.number, { event, body, comments: inline });
    if (verdict.approved && submission?.submitted) {
      await prApi.comment(dir, spec.number, disclaimer()).catch(() => {});
    }
  }

  // bc-36xx.31: anchor each fresh inline comment to the GitHub thread `submitReview` just
  // created for it, so a later round can settle it there rather than only in this bead's
  // own notes. Read straight back rather than trusted from the submission response,
  // because the reviews endpoint hands back the review it made, not the per-comment ids
  // inside it — `reviewThreads` is the one place those exist. `prApi.reviewThreads` is
  // optional the same way `reviewerFor` is above: a fake that predates this carries none
  // and every comment simply goes unanchored, exactly as it did before this existed.
  let threadIds = null;
  if (inline.length && submission?.submitted && typeof prApi.reviewThreads === 'function') {
    const threads = await prApi.reviewThreads(dir, spec.number).catch(() => null);
    threadIds = threadIdsFor(verdict, threads);
  }

  // Comments the PRIOR round anchored and the worker answered, that this fresh verdict
  // does not carry forward — the reviewer read the answer and dropped the objection,
  // which is "answered and accepted" (bc-36xx.31: nothing called `resolveThread` at all
  // before this). Resolved on GitHub under the reviewer identity before the block below
  // replaces `state.comments` wholesale, since after that fold they are gone from the
  // bead for good and there is no second tick to catch it on.
  // The answer is read (bc-36xx.33). A thread GitHub would not close because it never
  // answered (`transient`) is remembered in `unresolvedThreads` — outside `comments`, so a
  // comment the reviewer dropped is not handed back to a worker as an objection — and is
  // tried again on the next verdict. A genuine refusal (no such thread, no permission)
  // will not change on a retry, so it is dropped and reported in `unresolved` instead.
  let unresolvedThreads = [];
  const refused = [];
  if (typeof prApi.resolveThread === 'function') {
    const freshIds = new Set((verdict.comments || []).map((c) => String(c.id)));
    const settled = (state.comments || []).filter((c) => c.threadId && c.answer && !freshIds.has(String(c.id)));
    const owed = [...new Set([...(state.unresolvedThreads || []), ...settled.map((c) => c.threadId)])];
    for (const threadId of owed) {
      const answer = await prApi.resolveThread(dir, threadId).catch(() => ({ resolved: false, reason: 'resolveThread threw', transient: true }));
      if (answer?.resolved) continue;
      if (answer?.transient) unresolvedThreads.push(threadId);
      else refused.push({ threadId, reason: String(answer?.reason || '') });
    }
  } else {
    unresolvedThreads = [...(state.unresolvedThreads || [])];
  }

  const folded = { ...state, ...reviewFromVerdict(verdict, { headSha, reviewer, threadIds }), unresolvedThreads };
  const next = verdict.approved
    ? {
        ...folded,
        ...approvedReview(folded, {
          reviewer,
          at: submission?.at || iso(),
          url: submission?.url || '',
          submitted: !!submission?.submitted,
          round: verdict.round,
        }),
      }
    : folded;

  const notes = withReviewBlock(issue.notes || '', next);
  await bd.update(ws, issue.id, { notes });
  return { notes, review: reviewState({ notes }), submitted: !!submission?.submitted, unresolvedThreads, refusedThreads: refused };
}

/**
 * The sentence a stand-down refuses with — bc-5mdsw, and it is deliberately factual.
 *
 * `record` counts *the same* refusal, comparing the sentences, so this has to read the
 * same every tick or the three attempts would restart on each one and never reach the
 * card. That rules out quoting the resolver: its own `RESOLVER_SAYS` comment is a
 * different sentence each round, and a new window would leave a new one.
 *
 * It also says only what is known. Nothing here watched a session decide anything — what
 * was observed is a registry that no longer holds this pull request and a branch GitHub
 * still calls conflicting, so that is what it says, rather than claiming an intent the
 * queue is in no position to have.
 */
const declinedRefusal = (spec) =>
  `the branch still conflicts with \`${spec.base}\` and no resolver is on it any more — the window that was ` +
  `opened on it ended without making it mergeable, so this one is yours to settle.`;

/**
 * A refusal: one more attempt, the sentence, and what it was measured against.
 *
 * ## Attempts count the *same* refusal, not any three — bc-91srt
 *
 * `MAX_ATTEMPTS` exists to stop a queue re-running one refusal for ever, and its own
 * argument names the failures worth retrying: "a check that was still pending, a flake, a
 * base that moved under the merge". Every one of those is a *different* sentence from the
 * one before it. Counting any three refusals treats a branch that was unlucky three
 * different ways exactly like one that is definitively broken, and the second is the only
 * thing the eject was ever meant to catch — a pull request stuck at the same place, where
 * trying again is the thing that cannot help.
 *
 * So a refusal that differs from the recorded one starts the count again. What that
 * preserves is the guarantee people actually rely on: **a branch stuck at one place still
 * ejects after three**, which is the case `raiseMergeCard` is for. What it stops is the
 * queue giving up on a branch nothing has said the same thing about twice.
 *
 * Compared on the sentence because the sentence is the queue's own vocabulary for what
 * refused it — the names of the checks when they are red, GitHub's words when GitHub said
 * no. Two ticks refusing for the same reason produce the same string; two different
 * reasons cannot. Compared through `refusalKey`, which is exactly what `queueBlock` puts
 * the stored one through — whitespace collapsed, so a sentence that only re-wrapped is not
 * read as a new one, and cut at 400, so a refusal long enough to be truncated on the way in
 * still matches itself on the way out. Comparing the raw sentence against a stored one that
 * had been cut is a comparison that can never match, and a merge-bead that never matches
 * never reaches `MAX_ATTEMPTS` and never becomes a card.
 */
/**
 * What a red verdict was measured on — bc-5mbtq: the head commit and the links of the red
 * checks, sorted. A job's link changes when it runs again, so two ticks reading one failed
 * run give the same key and a re-run gives a new one. Empty when there is nothing to key
 * on, which leaves the count exactly as it was before this existed.
 */
/**
 * How long a re-run asked for by the queue is waited on before the same failed run counts
 * after all. GitHub takes a moment to swap the old jobs out of the rollup, and a re-run it
 * accepted but never started must not hold a pull request out of the card for ever.
 */
export const RERUN_PATIENCE_MS = 45 * 60 * 1000;

export function testedKey(view) {
  const urls = [...(view?.checks?.failedUrls || [])].map(String).sort();
  if (!view?.headSha && !urls.length) return '';
  return [String(view?.headSha || ''), ...urls].join(' ').trim();
}

async function record(bd, ws, issue, state, refused, baseline, failure = []) {
  // Through `refusalKey` on both sides, because the stored one has been through it: the
  // block collapses whitespace and cuts at 400, and a comparison against the uncut
  // sentence is one that can never match on a refusal long enough to be cut — which is a
  // merge-bead pinned at one attempt for ever. See `refusalKey` in lib/mergebead.js.
  const same = (a, b) => refusalKey(a) === refusalKey(b);
  const attempts = same(state.refused, refused) ? (state.attempts || 0) + 1 : 1;
  // The excerpt is about *this* refusal, so a different refusal drops it rather than
  // carrying the last one's log under the new sentence. Empty means the queue could not
  // read one, and the previous one is no more current for that.
  await note(bd, ws, issue, { ...state, attempts, refused, failure, baseline, at: iso(), resolving: false });
  const left = MAX_ATTEMPTS - attempts;
  const said = failureNote(failure);
  await bd
    .comment(
      ws,
      issue.id,
      `The merge queue did not merge this: ${refused}` +
        (left > 0
          ? ` It will try again — ${left} attempt${left === 1 ? '' : 's'} left.`
          : ' That was its last attempt, so this is now a decision rather than a retry.') +
        (said ? `\n\n${said}` : '')
    )
    .catch(() => {});
}

/**
 * What the merge looked like from the queue's seat, as one comment (bc-kan5f).
 *
 * **The hard part of this is not what to include, it is what the queue is entitled to
 * say.** A merge has two witnesses and they saw different things. The MergeAdvocate knows
 * the conflicts, which side it kept and why, the suites it ran and against which tree —
 * and it already writes that down, on the merge bead, because the brief's last
 * instruction makes it. The queue knows none of that. What the queue knows is the shape
 * of the passage: how many windows were opened on it, how many times the base had to be
 * brought in underneath it, what the base was already failing when it went in, who
 * approved it and when — and whether that was a person or an agent, which is the one thing
 * here a reader cannot infer from a login — and how long the whole thing took.
 *
 * So this reports the second of those and *points at* the first. The alternative — a
 * report that reads the advocate's comments and summarises them — was rejected: a summary
 * of somebody else's account, written by a process that did not watch the merge, is the
 * exact shape of a confident falsehood, and the queue would be the last thing anybody
 * thought to doubt. Every number below is one this function is holding in its own hand.
 *
 * `downmerges` is the one worth naming out loud in prose rather than leaving as a count.
 * It is how many times `main` moved under the branch while it waited, which is the single
 * most useful fact about a busy day and the one nothing else records — a branch merged at
 * the fourth attempt with three downmerges was not a bad branch, it was an unlucky one,
 * and a month later that distinction is unrecoverable from anywhere else.
 *
 * Returns markdown. Pure, so test/mergequeue.mjs can assert on it without a merge.
 */
export function mergeReport(
  spec,
  { landed = null, state = {}, review = null, baseline = [], queuedAt = null, now = Date.now(), how = '', owner = 'a person', findings = '' } = {}
) {
  const sha = String(landed?.mergeCommit || '').slice(0, 8);
  const attempts = Number(state.attempts) || 0;
  const downmerges = Number(state.downmerges) || 0;
  const downmergeRefusals = Number(state.downmergeRefusals) || 0;
  /**
   * Two ways a queued pull request ends up merged, and the report must not claim the
   * wrong one. `how` is set only on the path where the queue found it *already* merged —
   * Adam's thumb on the phone, or github.com — and saying "merged by the beadcause merge
   * queue" there would be the queue taking credit for a tap. Everything below `how` is
   * still true either way: the attempts and downmerges happened, whoever finished it.
   */
  const lines = [
    how
      ? `**${how.replace(/^./, (c) => c.toUpperCase())}.** The queue was holding it and has done the bookkeeping the merge would have done.`
      : `**Merged into \`${spec.base}\`${sha ? ` as \`${sha}\`` : ''}** by the beadcause merge queue.`,
    '',
  ];

  const passage = [];
  /* One window is the ordinary case and says nothing; two or more is the story. */
  if (attempts > 1) {
    passage.push(
      `- **${attempts} attempts.** A MergeAdvocate window was opened on this branch ${attempts} times — ` +
        'each one a tick where the gates refused it and it went back for work.'
    );
  } else if (attempts === 1) {
    passage.push('- **One attempt.** It was refused once, resolved, and taken on the next tick.');
  }
  if (downmerges > 0) {
    passage.push(
      `- **The base moved under it ${downmerges} time${downmerges === 1 ? '' : 's'}.** ` +
        `\`${spec.base}\` was brought into the branch ${downmerges === 1 ? 'once' : `${downmerges} times`} ` +
        'while it waited, so what merged was tested against a base that kept arriving.'
    );
  }
  /**
   * And the asks that were refused — bc-johbj. Without this a branch GitHub would not
   * update three times reads as "straight through", which is the most misleading line in
   * the whole report: nothing moved *because* the queue could not move it. Named
   * separately from `downmerges` above because the two are different facts, and the
   * useful half is that this one is almost never about the branch.
   */
  if (downmergeRefusals > 0) {
    passage.push(
      `- **The base could not be brought in.** GitHub refused to update the branch ` +
        `${downmergeRefusals === 1 ? 'once' : `${downmergeRefusals} times`}` +
        `${state.downmergeRefusal ? `, last saying: \`${state.downmergeRefusal}\`` : ''}.`
    );
  }
  if (!passage.length) passage.push('- **Straight through.** No refusal, no downmerge: it was mergeable when the queue first read it.');

  const over = baselineNote(baseline);
  if (over) passage.push(`- **${over.replace(/^\s*/, '').replace(/^./, (c) => c.toUpperCase())}**`);
  if (state.approvedBy) {
    passage.push(`- **Approved by ${state.approvedBy}**${state.approvedAt ? ` at ${state.approvedAt}` : ''}.`);
  }
  /**
   * And who *reviewed* it, said as plainly as it can be said — bc-36xx.9, and it is Adam's
   * standing rider on bc-0cop: *the last comment on the PR should describe who is actually
   * approving (ie an agent, not me)*.
   *
   * `approvalComment` (lib/reviewadvocate.js) already says this, and it is not enough on
   * its own: it is posted at the moment the review goes out, which on a busy pull request
   * is a dozen comments above the bottom of the thread, and it is posted *only* when a
   * review actually reached GitHub. A one-login Mac approves with `submitted: false` — a
   * recorded approval with no GitHub review behind it and therefore no disclaimer — and
   * then the whole page says nothing at all about who released the merge. This line is on
   * the closing comment, which is the last thing on the thread and is posted either way.
   *
   * The two lines above and below each other are the two gates, and the pair is the point:
   * `state.approvedBy` is a person's tap through `/merge` and this is an agent's reading of
   * the diff. In a `requireApproval` space both appear, which is exactly what "necessary
   * and not sufficient" looks like written down.
   */
  if (review?.verdict === 'approved') {
    const who = String(review.approvedBy || REVIEW_ADVOCATE);
    const login = who !== REVIEW_ADVOCATE ? who : '';
    const round = Number(review.round) > 0 ? Number(review.round) : 0;
    passage.push(
      `- **Approved by an agent, not ${owner}.** beadcause's **${REVIEW_ADVOCATE}** read this diff and ` +
        `approved it${round ? ` at round ${round}` : ''}` +
        (login
          ? `, submitted as \`${login}\` — which is an identity beadcause reviews as and not somebody at a keyboard.`
          : ', and there was no second GitHub account to submit it under, so the approval is recorded on the bead rather than on this page.') +
        (review.approvalUrl ? ` [The review itself](${review.approvalUrl}).` : '')
    );
  }
  /**
   * And that it went in over findings nobody had settled — bc-9ntye.2, and it is the line
   * on this page most likely to be the only notice anybody gets.
   *
   * It goes here rather than into the closing paragraph because this is the passage a
   * reader scans, and "approved by an agent" two bullets above would otherwise be the last
   * word on the review. The heading says *open review findings* rather than "the review
   * did not hold it", because a `blocking` one still does — what reaches this line then is
   * a pull request Adam admitted himself, and the queue must not describe his tap as the
   * reviewer having been overruled by a rule. `findings` already names the bead the work
   * went to (`followUpSentence`, lib/reviewfollowup.js), and it is carried whole: the
   * queue's rule about not paraphrasing somebody else's account holds here too.
   */
  if (findings) passage.push(`- **Open review findings.** ${findings}`);
  const took = elapsed(queuedAt, now);
  if (took) passage.push(`- **${took}** from reaching the queue to merging.`);

  lines.push(...passage);
  lines.push(
    '',
    `The queue reports its own half only: how this branch got through, not what was in it. ` +
      `What the advocate actually did — the conflicts, which side it kept, the suites it ran and against ` +
      `which tree — is on **${spec.bead ? `${spec.bead}` : 'the work bead'}**'s merge bead, written by the ` +
      'window that did it. Nothing here is a summary of that; a process that did not watch the merge has no ' +
      'business paraphrasing one.'
  );
  return lines.join('\n');
}

/** How long, in the words a one-line report can use. Empty when it cannot be known. */
function elapsed(from, now) {
  const start = from ? Date.parse(from) : NaN;
  if (!Number.isFinite(start) || start <= 0 || now <= start) return '';
  const mins = Math.round((now - start) / 60000);
  if (mins < 1) return 'Under a minute';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'}`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/**
 * Where a merge's open review findings go, and the one lookup filing them costs — bc-9ntye.2.
 *
 * Everything expensive is behind the `owed` guard, and it has to be: this runs on **every**
 * merge, and a follow-up is owed only on the few that went over an unresolved comment. A
 * cleanly approved pull request — which is most of them — costs one array filter and stops,
 * with no tracker call of any kind.
 *
 * The home is lib/homing.js's ordinary answer over a `from` lib/reviewfollowup.js chooses:
 * `graph` is cached for a minute and the sweep has already read it this tick, so the
 * lookup is free in the steady state and the `catch` covers the workspace that will not
 * export at all. See `followUpFrom` for why the work bead itself is usually the wrong
 * thing to climb from — it is closing in the next few lines.
 */
async function followUpFor(bd, ws, issue, spec, review, { landedAs = '', autoEndorse = false } = {}) {
  if (!followUpOwed(review).length) return null;
  const log = (msg) => console.error(`[merge-queue] ${issue.id}: ${msg}`);
  let home = { parent: '' };
  try {
    const index = typeof bd?.graph === 'function' ? await bd.graph(ws).catch(() => null) : null;
    home = await homeIn(bd, ws, { from: followUpFrom(index, spec.bead), onWarn: log });
  } catch (err) {
    // `homeIn` does not throw, and a bead filed parentless is a bead filed rather than a
    // merge sequence stopped — the same direction everything else on this path takes.
    log(`could not work out where a review follow-up belongs — ${first(err)}`);
  }
  return fileReviewFollowUp(bd, ws, { issue, spec, review, parent: home.parent, landedAs, endorsed: autoEndorse, log });
}

/**
 * And the effort advocate that now has a bead under it, told so — bc-9ntye.3.
 *
 * **Behind two guards, in this order, and both of them are about cost.** `tellAdvocate`
 * unwired is every caller that predates this and every test that does not care; a
 * `followUp` that is not `filed` is the three cases lib/reviewfollowup.js collapses to
 * `null`-ish — nothing owed, already filed by an earlier tick, or the tracker refused. A
 * follow-up an earlier tick filed was announced by that tick, and saying it twice would
 * type the same paragraph into a window that has already acted on it.
 *
 * So the graph read below happens only on a merge that has just filed a follow-up, which
 * is the rare one: `bd.graph` is cached for a minute and `followUpFor` read it moments
 * ago, so in the steady state this is the same object again and costs nothing at all.
 *
 * The climb starts from `followUpFrom(index, spec.bead)` rather than from the work bead,
 * because that is the value `homeIn` was handed — so the root this finds is by
 * construction the root the follow-up was actually parented onto, and the message can say
 * "filed under" and be right. `advocatedRootOver` answers `''` for a root nothing advocates
 * and for no root at all, which is the bead's own "then do nothing": an open unassigned
 * bead under a root is already what `bd ready` means.
 *
 * Best-effort throughout, like everything else `finish` calls. `tellEffortAdvocate` does not
 * throw and the `catch` is for a wired callback that is not it.
 */
async function askAdvocate(bd, ws, issue, spec, followUp, { tellAdvocate = null } = {}) {
  if (!tellAdvocate || !followUp?.filed || !followUp?.id) return null;
  const log = (msg) => console.error(`[merge-queue] ${issue.id}: ${msg}`);
  let root = '';
  // The root's own title, off the index that just answered which root it is — free, and it
  // is what makes the message name the epic rather than only its id. An advocate window is
  // on exactly one epic and knows its id perfectly well; the title is what makes the line
  // readable to a person scrolling that window back afterwards.
  let title = '';
  try {
    const index = typeof bd?.graph === 'function' ? await bd.graph(ws).catch(() => null) : null;
    root = advocatedRootOver(index, followUpFrom(index, spec.bead));
    title = root ? String(index?.beads?.get?.(root)?.title || '') : '';
  } catch (err) {
    log(`could not work out whether ${followUp.id} landed under an advocated epic — ${first(err)}`);
    return null;
  }
  if (!root) return null;
  try {
    return await tellAdvocate({ root, title, followUp, spec, issue });
  } catch (err) {
    // A window that could not be told is a bead that waits for the re-entry sweep, which
    // is where it would have waited anyway. Never allowed near the closes below it.
    log(`${followUp.id} is under ${root} and its advocate was not told — ${first(err)}`);
    return null;
  }
}

/**
 * The one exception to "an epic work bead stays open" — bc-eqn1.5.2.
 *
 * An epic whose commission carries `ANSWERED_CLOSE_LABEL` (lib/answeredclose.js) is one
 * Adam already answered "close it" on, even though the answer also ordered work and so
 * had to go through `commission()` rather than an ordinary close. Once that work's pull
 * request lands, this is what tells the ordinary "an epic closes when its theme is done"
 * carve-out below not to apply here: the theme *is* done, and re-asking would be the
 * third time (the answer, the commission, and then the finished-epic sweep) for a
 * question Adam already settled.
 *
 * `gateFor` is asked first and does the whole job of "is this actually closable" —
 * blocked, an approval hold, still-open children, an unapplied `Adopts:` line — so a
 * marker written before a re-parent or a late child lands does not close over either.
 * Passed a reason up front rather than the eventual one: none of `gateFor`'s branches
 * here read the reason except the merge-reason check, and this reason is deliberately
 * never one (see `isMergeReason`), so any string that is not a merge sentence gates the
 * same way — building the quoted version first would spend a `bd comments` on an epic
 * this is about to refuse anyway.
 *
 * Returns `true` only once the bead is actually closed — `false` leaves the epic exactly
 * where the ordinary carve-out below would, with nothing written.
 */
async function closeAnsweredEpic(bd, ws, work, row) {
  const genericReason = 'Closed — Adam already answered close, and this epic has no open children.';
  let gate;
  try {
    gate = await bd.gateFor(ws, row, { reason: genericReason });
  } catch {
    return false;
  }
  if (gate) return false;

  // Best-effort quoting: the epic's own decision block (still in its description/
  // design/notes — `commission()` never strips it) plus the thread it was answered on
  // together say what Adam actually chose. A reason with no quote in it still closes
  // the bead correctly; this only makes the close_reason worth reading months later.
  let reason = genericReason;
  try {
    const comments = await bd.comments(ws, work);
    const { decision } = toQuestion(ws.name, row);
    const found = decision ? answerFromComments(decision, comments) : null;
    const text = found?.comment ? String(found.comment.text ?? found.comment.body ?? found.comment.comment ?? '').trim() : '';
    if (text) reason = `Closed — Adam already answered close: "${text.slice(0, 300)}"`;
  } catch {
    /* The generic reason above is still a correct close. */
  }

  try {
    await bd.close(ws, work, reason, { overClaim: true });
    return true;
  } catch (err) {
    console.error(`[merge-queue] ${work}: carries the answered-close marker but did not close — ${first(err)}`);
    return false;
  }
}

/**
 * Both beads, closed together, in the order the close gate allows.
 *
 * The merge-bead first, and it has to be: the work bead depends on it, and the gate
 * refuses a close over an open blocker. That dependency is the entire mechanism by which
 * a worker cannot close its own work, so it is also the thing that dictates the order
 * here — which is worth saying, because "close the work, then tidy up the queue entry" is
 * the order it reads like it should be.
 *
 * **An epic work bead stays open — unless Adam already said close it.** `landHere` in
 * bin/deliver.js carved the ordinary case out and the carve-out travels with the close:
 * an umbrella epic is finished when its theme is, and a branch that shared its name
 * merging is no evidence about that. `closeAnsweredEpic` above is the one door around
 * it, and it is a marker Adam's own answer wrote, not evidence a merge invented.
 *
 * Every close is best-effort and says so on failure rather than throwing. The merge has
 * already happened by the time any of this runs; a tracker that will not take the close
 * is a bead to fix, not a merge to undo.
 */
async function finish(
  bd,
  ws,
  issue,
  spec,
  {
    landed,
    baseline,
    how,
    markMerged = null,
    tellAdvocate = null,
    announceLanding = null,
    prApi = null,
    dir = '',
    state = {},
    review = null,
    owner = 'a person',
    autoEndorse = false,
  }
) {
  const sha = String(landed?.mergeCommit || '').slice(0, 8);
  const where = `#${spec.number}${sha ? ` as ${sha}` : ''}`;
  const over = baselineNote(baseline);

  /**
   * What the reviewer raised that this merge went over, as work — bc-9ntye.2.
   *
   * **First of everything below**, because every sentence after it wants to name the bead:
   * the report on the pull request, the merge-bead's close reason and the comment on the
   * work bead all say "it merged with findings open, and they are *there*", which is the
   * epic's own acceptance criterion and is the whole difference between this and dropping
   * a review on the floor. Filing after them would mean either three writes that cannot
   * name it or a second pass that says the same thing twice.
   *
   * It answers `null` on every one of *nothing owed*, *already filed by a previous tick*
   * and *the tracker refused* — lib/reviewfollowup.js never throws, for the reason the
   * report below is wrapped: the merge has happened and nothing here can un-happen it.
   */
  const followUp = await followUpFor(bd, ws, issue, spec, review, { landedAs: sha, autoEndorse });
  const findings = followUpSentence(followUp);

  /**
   * And the advocate of the root it landed under, told about it — bc-9ntye.3.
   *
   * **Here rather than in `afterMerge`, and the bead that asked for it said `afterMerge`.**
   * That callback fires several lines above, *before* this function runs, so at the moment
   * it is called the follow-up does not exist and there is no bead id to hand anybody. It
   * is the same ordering bc-9ntye.5 is filed about, hit from the other side. The nudge
   * needs the bead, so it goes where the bead is minted.
   *
   * Immediately after `followUpFor` and before every write below it, for that function's
   * own reason inverted: those writes are the merge's account of itself and none of them
   * depends on this, but a window told twenty seconds sooner is a window told while it is
   * still deciding what to do next. Nothing here can stand between the merge and the two
   * closes — `askAdvocate` returns `null` for every failure there is.
   */
  await askAdvocate(bd, ws, issue, spec, followUp, { tellAdvocate });

  /**
   * The phone's landed card, now that `findings` can name the follow-up — bc-9ntye.5.
   *
   * `afterMerge` in lib/server.js already built and emitted this card once, before this
   * function ran, and at that point the follow-up above did not exist yet: `afterMerge`
   * fires straight after the merge and `finish` — where `followUpFor` mints the bead — is
   * still ahead of it. Moving the card here rather than reordering the two calls keeps
   * `afterMerge`'s own ordering, whose comment argues for it on grounds unrelated to this
   * (the sweep and the local `main` are meant to happen while the merge is still fresh).
   *
   * Best-effort like everything below it: the merge and both closes must never wait on a
   * push notification, and a card that failed to send is not a reason to leave two beads
   * open.
   */
  if (announceLanding) {
    try {
      await announceLanding(spec, issue, { landed, findings });
    } catch (err) {
      console.error(`[merge-queue] ${issue.id}: merged ${where} but the landed card was not sent — ${first(err)}`);
    }
  }

  /**
   * The report, on the pull request and on the bead (bc-kan5f), before either close.
   *
   * Before, for `markMerged`'s reason and one of its own: the closes are what the reaper
   * watches, and a report posted after them races a window that may already be gone. The
   * pull request gets it because that is where somebody lands from a link six months
   * later; the bead gets it because that is where the next session on this work looks,
   * and the two readers never meet.
   *
   * **Wrapped so it cannot reach the merge.** It is the same rule `afterMerge` above is
   * written to and for the same reason: the merge has happened, and nothing this throws
   * can un-happen it. A report that failed is a comment nobody got, which is a small loss;
   * a report that threw into the close path would strand a merged pull request with two
   * open beads, which is the failure the whole close sequence exists to avoid. `prApi` is
   * optional so every existing caller and every test that does not care keeps working.
   */
  const report = mergeReport(spec, { landed, state, review, baseline, how, owner, findings, queuedAt: issue?.created || issue?.createdAt || null });
  if (prApi?.comment && dir) {
    try {
      await prApi.comment(dir, spec.number, report);
    } catch (err) {
      console.error(`[merge-queue] ${issue.id}: merged ${where} but the report did not reach #${spec.number} — ${first(err)}`);
    }
  }
  await bd.comment(ws, issue.id, report).catch((err) => console.error(`[merge-queue] ${issue.id}: merged ${where} but the report did not reach the bead — ${first(err)}`));

  /**
   * The window that delivered this, told that it landed — before either close, because
   * this is the only moment anything knows both the bead and the fact of the merge, and
   * because the reaper is about to close the window on the strength of those closes.
   *
   * It is a claim about the *window*, not about the bead's lifecycle, which is why it
   * happens above the epic carve-out below: an umbrella epic stays open over a merged
   * branch, but the session that wrote the branch is just as finished either way, and a
   * window left saying `QUEUED-` forever reads as still waiting on a queue that is done
   * with it. Best-effort, and never allowed to stand between a merge and its close.
   */
  if (markMerged && spec.bead) {
    try {
      await markMerged(spec.bead);
    } catch (err) {
      console.error(`[merge-queue] ${spec.bead}: merged ${where} but its window kept its old name — ${first(err)}`);
    }
  }

  await bd
    .close(ws, issue.id, `${how || `Merged ${where}`}.${over ? ` ${over}` : ''}${findings ? ` ${findings}` : ''}`, { overClaim: true })
    .catch((err) => console.error(`[merge-queue] ${issue.id}: merged ${where} but the merge-bead did not close — ${first(err)}`));

  const work = spec.bead;
  if (!work) return;

  let row = null;
  try {
    row = await bd.show(ws, work);
  } catch {
    /* Gone, renamed, or a tracker that will not answer. Said below rather than guessed at. */
  }
  if (row && String(row.issue_type || '').toLowerCase() === 'epic') {
    if (carriesAnsweredClose(row) && (await closeAnsweredEpic(bd, ws, work, row))) return;
    await bd
      .comment(
        ws,
        work,
        `This epic stays **open** over ${where}: an epic closes when its theme is done, not when a branch sharing its name merges.` +
          (findings ? ` ${findings}` : '')
      )
      .catch(() => {});
    return;
  }
  /**
   * The one law, and this is the door it is most likely to arrive at: a worker delivers,
   * the queue merges, and the queue closes what the worker was opened for. **No agent
   * closes a bead carrying a label the workspace's approval pipeline names human-only** —
   * a gate, a bead waiting to be approved — lib/approval.js
   * for the whole argument, and for why the rule keys on the merge sentence rather than
   * holding the bead out of every queue.
   *
   * Written out here rather than asked of `Bd.gateFor` for the same reason the epic branch
   * above is: this path does not ask the gate at all. It closes and handles the refusal,
   * which is right for a blocker that clears on its own and wrong for a rule that never
   * will — an owed close for a gate bead would be retried every thirty seconds for the
   * life of the machine, and lib/owed.js drops it precisely so that cannot happen. Asking
   * first is one `bd show` this path has already paid for.
   *
   * The claim is left on it, deliberately, exactly as `epicStaysOpen` leaves an epic's:
   * a gate bead that goes back to `bd ready` unclaimed is one the next advocate tick opens
   * another unattended window on, to be refused again. Assigned and open is what keeps it
   * out of the queue until somebody deals with it on purpose.
   */
  // The pipeline off `bd`, which holds `cfg.approval` for exactly this: `Bd.gateFor` asks
  // the same method, so the two doors cannot disagree about which labels hold.
  const pipeline = typeof bd.approvalFor === 'function' ? bd.approvalFor(ws) : null;
  const held = approvalHold(row, pipeline);
  if (row && held) {
    console.error(`[merge-queue] ${work}: merged ${where} and left it open — ${approvalRefusal(held, pipeline)}`);
    await bd
      .comment(ws, work, `Merged ${where} by the merge queue, and this bead stays **open**: ${approvalRefusal(held, pipeline)}.${findings ? ` ${findings}` : ''}`)
      .catch(() => {});
    return;
  }

  await bd
    .comment(ws, work, `Merged ${where} by the merge queue.${over ? ` ${over}` : ''}${findings ? ` ${findings}` : ''}`)
    .catch(() => {});

  const reason = `Merged ${where}.${over ? ` ${over}` : ''}${findings ? ` ${findings}` : ''}`;

  /**
   * bc-ip8t0.18 — an incident closes with its post-incident review filed, or a waiver. Not a
   * terminal refusal like the approval above: the daemon's incident sweep files the review
   * for exactly this state (an owed close waiting on one), and lib/owed.js's retry asks
   * `gateFor` and closes it once it exists. So the close is owed, not dropped.
   */
  const incidentHeld = row && typeof bd.incidentStop === 'function' ? await bd.incidentStop(ws, row).catch(() => null) : null;
  if (incidentHeld) {
    console.error(`[merge-queue] ${work}: merged ${where} and left it open — ${incidentHeld}`);
    await bd
      .comment(ws, work, `This incident stays **open** until its review is filed: ${incidentHeld}. The close is owed and goes through on its own once it is.`)
      .catch(() => {});
    try {
      oweClose({ workspace: ws?.name || String(ws), id: work, reason, why: incidentHeld });
    } catch {
      /* The log line above is the record of last resort. */
    }
    return;
  }

  // bc-tnd4y.31: a child of the lead that `deliver --also` named has no blocks edge (bd refuses
  // a dependency on a parent), so nothing else ties its close to this merge. Close it first,
  // best-effort, so the lead's close is never refused over an open child.
  if (typeof bd.children === 'function') {
    try {
      for (const kid of await bd.children(ws, work)) {
        if (String(kid.status || '').toLowerCase() === 'closed') continue;
        const kidRow = await bd.show(ws, kid.id).catch(() => null);
        if (kidRow && String(supersededBy(kidRow) || '').toLowerCase() === String(work).toLowerCase()) {
          await bd
            .close(ws, kid.id, `Delivered with ${work}: ${reason}`, { overClaim: true })
            .catch((err) => console.error(`[merge-queue] ${kid.id}: ${work} merged but its --also child did not close — ${first(err)}`));
        }
      }
    } catch {
      /* Best-effort: the close card the sweep raises is still there for a child left open. */
    }
  }

  try {
    await bd.close(ws, work, reason, { overClaim: true });
  } catch (err) {
    /**
     * A refused close is a state, not a rumour — lib/owed.js, and the same handling
     * `landHere` in bin/deliver.js gave it before the merge moved here.
     *
     * The ordinary cause is another blocker on the work bead that has nothing to do with
     * this pull request, and it clears on its own. What must not happen is the one thing
     * the tap on the phone used to do: report it as closed. bc-ec6 stayed open over a
     * merged pull request with two separate comments claiming otherwise, and the whole
     * reason it was hard to see is that everything upstream said it had worked.
     */
    const why = first(err);
    console.error(`[merge-queue] ${work}: merged ${where} but the work bead did not close — ${why}`);
    try {
      oweClose({ workspace: ws?.name || String(ws), id: work, reason, why });
    } catch {
      /* The log line above is the record of last resort. */
    }
    await bd
      .comment(ws, work, `This is merged and this bead did **not** close: ${why}. beadcause retries the close once that clears.`)
      .catch(() => {});
  }
}

/**
 * The pull requests in line for a window, as a card can print them — bc-xl7n.129.
 *
 * Three and a tally rather than all of them: this goes inside one bullet of a one-line
 * card, and the day the bead was filed the line was twenty-five long. Three is enough to
 * recognise which branches are stuck, and the number behind them is what says how bad it
 * is; a card that wrapped to four lines would be read by nobody, which is the state the
 * count was already in.
 */
function namesInLine(numbers, show = 3) {
  const named = numbers.slice(0, show).map((n) => `#${n}`).join(', ');
  const rest = numbers.length - show;
  return rest > 0 ? `${named} and ${rest} more` : named;
}

/** One line for the advocate's card, or `''` when the queue had nothing to say. */
export function describeMergeQueue(out) {
  if (!out?.ok) return out?.reason ? `merge queue: ${out.reason}` : '';
  const bits = [];
  if (out.merged.length) bits.push(`merged ${out.merged.length}`);
  // Said out loud because being unsayable is exactly what was wrong with it (bc-91ft): a
  // branch whose resolver had finished left every list this line counts, so the queue's
  // own report of a tick that should have merged it read `''`. Optional because callers
  // predating the field hand this a plain object.
  if (out.reclaimed?.length) bits.push(`${out.reclaimed.length} back from a resolver`);
  // Said as plainly as the resolver's own reclaim, and for the identical reason (bc-91srt):
  // a pull request the queue took back off a card left no trace anybody could read, so the
  // tick that fixed the leak reported nothing at all.
  if (out.restored?.length) bits.push(`${out.restored.length} taken back off a card`);
  // Counted rather than only logged, because a strand is the one thing here that no other
  // number would ever move: it is a pull request outside every list this tick reasons about.
  if (out.stranded?.length) bits.push(`${out.stranded.length} open with no merge-bead`);
  if (out.strandCards?.length) bits.push(`${out.strandCards.length} strand card${out.strandCards.length === 1 ? '' : 's'} filed`);
  if (out.updated.length) bits.push(`${out.updated.length} downmerged`);
  // bc-lkddg: one downmerge per base at a time, and the rest are said to be in line
  // behind it by name — "12 waiting" alone reads as twelve branches with a problem.
  if (out.turn?.length) {
    const holders = [...new Set(Object.values(out.turnHolders || {}))].map((n) => `#${n}`);
    bits.push(`${out.turn.length} waiting their turn behind ${holders.join(', ')}`);
  }
  // First among the things that did not move, because it is the only one of them that is
  // about the *base* rather than about a branch: "3 refused" reads as three bad pull
  // requests, and "3 held — main is red" is one broken repo. Optional for the reason
  // `reclaimed` is: callers predating the field hand this a plain object.
  if (out.held?.length) bits.push(`${out.held.length} held — the base is red`);
  // Beside the hold and for its reason: neither is a branch with a problem, and a queue
  // that reported "4 waiting" over four pull requests nobody has looked at says nothing
  // about the one thing that would move them. Optional for `held`'s reason — a caller
  // predating the field hands this a plain object.
  if (out.awaiting?.length) bits.push(`${out.awaiting.length} awaiting review`);
  if (out.auditing?.length) bits.push(`${out.auditing.length} in the integrity audit`);
  // Beside the hold and the review for their reason, and it is the one of the three that
  // had no sentence at all — bc-xl7n.121. A stale refusal costs no attempt by design, so
  // it never ejects to a card and never reaches `givenUp`: for five days the only trace of
  // twelve held pull requests was a log line per tick, and the queue's own card said
  // nothing. Named rather than counted, for `inLine`'s reason — "which ones" was exactly
  // what nobody could answer. Optional for `held`'s reason: a caller predating the field
  // hands this a plain object.
  if (out.stale?.length) bits.push(`${out.stale.length} held on checks older than the base (${namesInLine(out.stale)})`);
  // And which of those nothing can move — bc-xl7n.164. `stale` is a wait the downmerge
  // ends; these are the ones whose drift could not be read even once origin had been
  // refreshed, so no downmerge was attempted for them and nothing on this path ever will.
  // Said apart from `stale` because the two want different acts: one is patience, the
  // other is somebody finding out why the head is not on origin. Optional for `held`'s
  // reason — a caller predating the field hands this a plain object.
  // Before every branch-shaped word, like `held`: it is one account problem, not N bad
  // branches — bc-lca3m.10. Grouped by reason, so a billing block reads as exactly that.
  if (out.notStarted?.length) {
    const by = new Map();
    for (const n of out.notStarted) {
      const why = out.notStartedWhy?.[n] || 'CI not started';
      by.set(why, [...(by.get(why) || []), n]);
    }
    for (const [why, numbers] of by) bits.push(`${numbers.length} red only because ${why} (${namesInLine(numbers)})`);
  }
  if (out.unmeasured?.length)
    bits.push(`${out.unmeasured.length} whose head this checkout cannot see (${namesInLine(out.unmeasured)})`);
  // The three windows this queue opens for itself, and the one it could not — bc-xl7n.129.
  // A reviewer and a worker answering one are progress and were sayable nowhere: `awaiting`
  // is true of a pull request whose reviewer is reading it right now and of one nothing has
  // ever looked at, so the line could not tell a review that is happening from a review that
  // is owed. And the wait is the reason this bead exists — 25 pull requests were in line for
  // a window for three hours and the only thing that said so was a count in the resolver's
  // own log naming nothing. Named rather than counted, because the answer to "which ones"
  // was otherwise a read of an in-memory registry in a running daemon.
  if (out.reviewing?.length) bits.push(`${out.reviewing.length} being reviewed`);
  if (out.answering?.length) bits.push(`${out.answering.length} being answered`);
  if (out.vetoing?.length) bits.push(`${out.vetoing.length} vetoed and handed to the worker`);
  if (out.inLine?.length) bits.push(`${out.inLine.length} in line for a window (${namesInLine(out.inLine)})`);
  if (out.refused.length) bits.push(`${out.refused.length} refused`);
  if (out.raised.length) bits.push(`${out.raised.length} handed over`);
  if (out.waiting.length) bits.push(`${out.waiting.length} waiting`);
  if (!bits.length) return '';
  return `merge queue: ${bits.join(' · ')}`;
}
