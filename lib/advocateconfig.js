/**
 * The advocates' settings: the worker and EffortAdvocate ceilings, `DEFAULTS`, `options(cfg)`
 * (the one reader of `cfg.advocates`), the per-repo and global limits and the writes that
 * save them, and which workspaces have an advocate at all.
 *
 * Moved out of lib/advocate.js unchanged (bc-xhswd), so that file is smaller and fewer
 * branches edit the same one. lib/advocate.js imports these back and re-exports the ones
 * it exported, so `import { workerLimit } from './advocate.js'` still works. A new setting
 * goes here, in `DEFAULTS`, with the comment that says what it is for.
 */
import fs from 'node:fs';
import * as agentrepo from './agentrepo.js';
import { saveConfig } from './config.js';
import {
  LAPSE_DAYS,
  MAX_PER_SWEEP,
  SUPERSEDE_DAYS,
} from './lapse.js';
import { LEASE_DEFAULTS } from './lease.js';
import { MAINTENANCE_DEFAULTS } from './maintenance.js';
import { IDLE_DAYS as ORPHAN_IDLE_DAYS } from './orphanwork.js';
import { REAP_DEFAULTS } from './reap.js';
import { REENTER_DEFAULTS } from './reenter.js';
import { spaceFor } from './spaces.js';
import { findWorkspace, remoteWorkspaces } from './remotews.js';
import { DEFAULT_STALL_HOURS } from './stalled.js';
import { DEFAULT_REPORT_FLOOR, DEFAULT_REPORT_HOURS } from './withheld.js';
import { UNDECLARED_HOLD_MINUTES } from './surfacehold.js';

/**
 * Hard ceiling on the configurable ceiling. Three windows is already a lot of Mac.
 *
 * Exported because it is also the range of the stepper on the advocate card, and the
 * card and the server have to agree about it: a button that offers a number the
 * server will clamp away is a button that lies about what it did.
 */
export const MAX_WORKERS_CEILING = 9;

/**
 * And the hard ceiling on the *total*, which bounds a different thing: the per-repo
 * one bounds how many windows may argue about a single codebase, and this bounds the
 * Mac they all run on.
 *
 * Four repos at their own ceiling. Exported for the same reason as the number above —
 * the global stepper on the console offers exactly this range, and a button that
 * offers a number the daemon will clamp away is a button that lies about what it did.
 */
export const GLOBAL_WORKERS_CEILING = MAX_WORKERS_CEILING * 4;

/**
 * How many EffortAdvocate windows one workspace may have open — its own ceiling, and
 * deliberately not `MAX_WORKERS_CEILING`.
 *
 * The two numbers ration different things. `maxWorkers` rations *coding* windows, each
 * of which holds a branch and a worktree and can conflict with its neighbours;
 * `maxEffortAdvocates` rations *planning* windows, which write a document on an epic and
 * touch no code. Adam's decision, 2026-08-13: the worker limit must not affect how many
 * EffortAdvocates there are. Sharing a ceiling would reintroduce that coupling by the back
 * door the first time anyone raised one of them.
 */
export const MAX_EFFORT_ADVOCATES_CEILING = 9;

export const DEFAULTS = {
  enabled: true,
  workspaces: [],
  maxWorkers: 1,
  maxWorkersLimit: 3,
  // The EffortAdvocate budget, and the whole of its relationship to the numbers above it:
  // there isn't one. A planner is not rationed against `maxWorkers`, and it is not
  // rationed against `globalMaxWorkers` either — an advocate for an epic is the cheap
  // half of this system and the half that decides what the expensive half does, so
  // starving it to open one more coding window is the wrong trade in both directions.
  //
  // Three rather than unbounded, which is what "the worker limit does not affect the
  // number of EffortAdvocates" would mean read literally: twenty open epics on this repo
  // alone on the day this was written, and twenty iTerm windows is not a plan. Every
  // assigned epic still gets its card on the console; three of them have a window at
  // a time and the rest say they are waiting for a slot, which is a queue you can see
  // rather than a cap you cannot.
  maxEffortAdvocates: 3,
  // Which strategy decides what runs next and how many at once — lib/schedule.js names
  // them. `per-bead` is the behaviour from before bc-w3lpq; per workspace under
  // `perWorkspace.<name>.scheduler`. Read at boot, like `maxEffortAdvocates`.
  scheduler: 'per-bead',
  // Twenty rather than ten. Ten was picked when this cap was the only thing standing
  // between an unattended daemon and a Mac full of windows nobody had asked for; with
  // check-ins, reaping and the reclaim button all landed since, the number that
  // actually binds on an ordinary day should not be the one you cannot change without
  // an editor. `moveGlobalWorkersDefault` in lib/config.js is the half of this that
  // reaches a machine which already stored the old ten.
  globalMaxWorkers: 20,
  perWorkspace: {},
  minPriority: 3,
  settleSeconds: 60,
  launchCooldownSeconds: 120,
  lapseMinutes: 10,
  workerTimeoutMinutes: 120,
  checkinMinutes: 10,
  /**
   * How many hours an advocate may be free to launch, with work waiting, and launch
   * nothing, before that becomes a P0 in its own tracker. Nought switches it off.
   *
   * Six, and the number is a trade between two ways of being useless. Shorter and it
   * fires on an ordinary slow morning, which is how a detector gets ignored; much longer
   * and it stops being a warning at all — the state this exists for went unnoticed for
   * 27 days, and anything that only speaks up in week two is not measuring the thing.
   * Hours rather than minutes because every other clock this advocate keeps is minutes,
   * and a reader asked to set this one should not have to work out that 360 is a
   * fortnight's worth of ticks. See lib/stalled.js.
   */
  stallHours: DEFAULT_STALL_HOURS,
  /**
   * How long a window has to be missing before "we cannot see it" becomes "it is gone".
   *
   * **Three minutes, and the number is entirely about not being wrong.** The evidence is
   * the absence of a row in Claude Code's live-session list, which is the weakest kind of
   * evidence in this file: it is an absence, it is read off files another process writes,
   * and a reader that hiccups for one tick would otherwise declare a working agent dead,
   * free its slot, force its claim off and hand its bead to a second window — which is
   * bc-vq78, the worst failure here. One tick's absence is an observation. Six consecutive
   * ticks of it, over three minutes, with the reader demonstrably working because it can
   * still see *other* sessions, is a fact.
   *
   * It is deliberately much shorter than `workerTimeoutMinutes`, and that gap is the point
   * of the whole clock. Before this existed a window closed by hand kept its slot for two
   * hours and was then charged an attempt, so the conversation was thrown away, the bead
   * was punished for it, and the Mac ran one window short the whole time. Three minutes
   * turns all three of those around.
   *
   * `0` or `false` switches the detection off, and the endings below it — silent, timeout,
   * lapsed — go back to being the only ones, exactly as before.
   */
  goneMinutes: 3,
  // How long a window is given to get past line 3 of its command before the daemon
  // reads the temp files and concludes it never started. Seconds and not minutes,
  // because the whole value of the probe is that it answers before the two hours above
  // it — but not milliseconds either: what is being waited out is `~/.zshrc`, and on the
  // Mac this was measured on that is nvm and pnpm and a minute's worth of nothing in
  // particular. 45 leaves a lot of room over the ~6s an ordinary shell here takes, and
  // being wrong the *early* way costs a live window its slot, which is much worse than
  // waiting another tick. `0` or `false` switches the probe off; see `reconcile`.
  neverStartedSeconds: 45,
  maxAttemptsPerBead: 2,
  // bc-apt0c / bc-pl2w0: once a bead's runs carry verdicts (lib/runverdict.js), an
  // execution-broken bead gets this many runs in all before a `human` bead, and
  // infrastructure endings (api-error, window-gone …) their own cap, apart from it.
  maxExecutionBrokenRuns: 3,
  maxInfraEndings: 3,
  // Hand an epic's ready children to one worker as a batch, instead of holding the epic
  // back and letting each child take its own window on its own tick. See `batchesFor`.
  // Off switches the whole thing back to `heldByChildren`'s suppression, which is what
  // this did before and is still the safe answer if a batch ever briefs badly.
  batchEpicChildren: true,
  // How many of an epic's ready children one worker is briefed on. Five rather than
  // unbounded: an epic with twenty children would otherwise produce a brief no session
  // can hold, and the whole point of batching is a worker that understands what it was
  // given. The children that do not fit are not launched separately either — see
  // `batchesFor` on why the overflow waits rather than racing its own siblings.
  maxBatchBeads: 5,
  // And the floor, which is what keeps this feature to the problem it was filed for. With
  // one ready child there is no round-robin to fix: the old suppression already spends one
  // window on that child, briefed on exactly the bead it is doing. Batching it instead
  // claims the epic, hands over a brief about choosing phases when there are none to
  // choose, and leaves an epic that has to be handed back — all to do the same single
  // bead. Two is where siblings start being split across windows that cannot see each
  // other, so two is where this starts. Set to 1 to batch a lone child as well.
  minBatchBeads: 2,
  // Open an effort worker on an epic that has no plan, rather than a batch head on it — a
  // window that plans the epic into groups for N child-workers and does none of the work
  // itself. See lib/plan.js, and see `batchesFor`, which is the same candidate test: an
  // epic that would have been batched is exactly an epic that gets planned instead, so
  // the two can never disagree about which subtree they are in. Off falls all the way
  // back to bc-bhp9's mechanical batching, which is what this did before plans existed
  // and is still the right answer if a plan ever briefs badly.
  planEpics: true,
  // Whether a written plan waits for a person before its groups dispatch — the default for
  // every space that does not say. Read through `planGateFor` (lib/spaces.js), not `o`.
  planGate: true,
  // File a promotion bead when every bead a plan named has closed — the unit a release
  // agent carries through UAT and production, and deliberately not the per-merge `ship`
  // bead lib/release.js files. See lib/promote.js for why two things called a release
  // bead, settling on different evidence, is a board that lies.
  filePromotions: true,
  respectQuietHours: true,
  propose: true,
  proposeCooldownHours: 12,
  maxProposals: 5,
  proposeTimeoutMs: 600000,
  tidyWorktrees: true,
  tidyIntervalMinutes: 15,
  // Delete local branches whose work is already in `origin/main` — see
  // lib/branchprune.js. Nothing has ever deleted a branch here, and a checkout that has
  // run for a few months carries hundreds: 604 of 687 on the one this was written
  // against. Off is a legitimate thing to want in a repo where a local branch name is
  // an index of something.
  pruneBranches: true,
  // Daily, not per tick. A finished worktree is in the way immediately; a merged branch
  // is in the way slowly, and the answer moves by a handful a day. Clamped to a day's
  // worth of minutes at each end by the same `clampInt` every other interval uses.
  pruneBranchesIntervalMinutes: 1440,
  // How many branches one run may delete. The first run on a checkout that has never
  // been pruned has hundreds of candidates and no hurry about any of them; the rest go
  // tomorrow. 0 is no cap.
  pruneBranchesMax: 200,
  // How long a retired worktree stays in `.claude/worktrees-retired/` before the
  // same sweep removes it for good. 0 keeps the attic forever, which is what
  // beadcause did before this existed and is still a legitimate thing to want.
  tidyAtticDays: 2,
  // Close beads whose pull request merged on github.com rather than from a card — see
  // lib/landed.js. On by default, because the failure it fixes is one this cannot see:
  // a bead nothing closed looks exactly like a bead nobody has done yet, and the
  // advocate answers that by opening a session on it.
  reconcileLanded: true,
  // One `gh pr list` per repo, this far apart. The tick is every 30 seconds and the
  // answer changes when somebody merges something, so a sweep per tick would be six
  // repos' worth of traffic for a number that moves a few times a day. The cost of
  // being late is one session opened on landed work — which is what this is for — so
  // it is also asked *unconditionally before a launch*, whatever the interval says.
  landedIntervalMinutes: 10,
  // Ask about beads a worker marked `superseded-by:` another, once that other one closes
  // — see lib/superseded.js. On by default for the same reason as the sweep above: the
  // failure it fixes is a session opened on work that is already somebody else's, and
  // the alternative to asking is a bead held out of every queue with nothing to let it
  // out again.
  askSuperseded: true,
  // One `bd ready --json` per repo, this far apart. The event it is watching for — the
  // original closing — happens a few times a day at most, and unlike `readyHeld` there
  // is no label to narrow the query with, so a sweep per 30-second tick would be a busy
  // workspace's whole issue list every half minute for an answer that rarely moves.
  supersededIntervalMinutes: 10,
  // Clear a bead marked `blocked-by:` a bead in another tracker, once that far bead
  // closes — see lib/farblock.js. On by default for the same reason as the sweep above,
  // and the fix is stronger here: unlike a `superseded-by:` marker there is no question
  // to ask, so leaving this off would mean a cross-tracker block never comes off on its
  // own once the thing it was waiting on has actually landed.
  clearFarBlocked: true,
  // Close a bead a worker marked `verified-done` with its evidence — see lib/verifieddone.js.
  // On by default: it is the only route to a close for a bead whose fix was already true, since
  // `bd close` from a worker window is refused by the permission classifier (bc-xl7n.193).
  closeVerifiedDone: true,
  // One `bd ready --json` per repo, this far apart, for `supersededIntervalMinutes`'s
  // exact reason: the event this is watching for — a far bead closing — happens rarely,
  // and there is no label to narrow the query with.
  farBlockedIntervalMinutes: 10,
  // Clear a `worked-by:<pid>` marker once the session that wrote it has exited — see
  // lib/handsession.js, bc-xl7n.156. On by default: the marker keeps a bead out of every
  // queue, and this sweep is the only thing that lets it back in.
  clearHandSessions: true,
  // A `bd list --label-pattern` per repo, this far apart. Cheaper than the two sweeps
  // above (bd narrows it), and the event — Adam closing a window — is one he expects the
  // queue to notice within minutes, not a quarter of an hour.
  handSessionIntervalMinutes: 2,
  // Close a hold nobody has answered for a month — see lib/lapse.js. On by default
  // because the failure it fixes is one the other two sweeps cause rather than cure: an
  // endorsement queue and an inbox both fill faster than they are read, and a screen
  // carrying eighty beads nobody has looked at in a month is one nobody looks at at all.
  // Every lapse is a `bd close` with the reason and a re-file note on the bead, and
  // reopening puts it back untouched.
  lapseBacklog: true,
  // The superseded half of that sweep, as its own switch. It is the more arguable one —
  // lib/superseded.js argues at length that a duplicate's close is Adam's — so somebody
  // who wants the endorsement backlog drained and the duplicates left alone can have
  // exactly that. It fires only on a bead whose card was raised and went unanswered.
  lapseSuperseded: true,
  // One `bd list --json` per workspace this far apart, plus a close gate and two writes
  // for each bead the cap lets through. Hourly rather than ten-minutely because nothing
  // this watches for can change faster than a day — the thresholds below are in weeks,
  // and a bead crossing one an hour late costs nothing anybody can see — and because it
  // is the only sweep here whose per-tick cost is a function of how much it does.
  lapseIntervalMinutes: 60,
  // bc-ip8t0.74. `acceptanceHold` holds a bead created after the hold began in its
  // workspace that has no acceptance criteria (epics, ship beads, handoffs and merge beads
  // exempt); `acceptanceDrafts` files at most one card a day drafting acceptance for up to
  // five beads that lack it. Both on by default, which is Adam's ruling on bc-ip8t0.4.
  acceptanceHold: true,
  acceptanceDrafts: true,
  // bc-ip8t0.89. How many hours outside quiet hours an advocate may launch nothing, with an
  // empty queue and at least `withheldReportFloor` beads held back by its rules, before
  // one card a day says so (lib/withheld.js). Nought switches it off.
  withheldReportHours: DEFAULT_REPORT_HOURS,
  withheldReportFloor: DEFAULT_REPORT_FLOOR,
  // How long an `unendorsed` bead may go untouched before its silence counts as an
  // answer (default 30). Measured from the bead's last write, not its filing, so any
  // attention at all pushes the deadline out.
  lapseDays: LAPSE_DAYS,
  // How long a superseded duplicate's card may sit in the inbox unanswered before the
  // same applies (default 14). Shorter because it is a narrower question that has
  // already been put, with two buttons on it.
  supersedeLapseDays: SUPERSEDE_DAYS,
  // How many beads one sweep may close (default 20). Not a tracker limit — it is what
  // makes a backlog drain over an hour of announced batches rather than vanish in one
  // tick nobody was watching.
  lapseMaxPerSweep: MAX_PER_SWEEP,
  // Ask about an effort that is finished — see lib/finishedeffort.js. On by default for
  // bc-xl7n.74's reason: the failure it fixes is a worker window opened on an epic with no
  // diff left to deliver, whose only honest ending is a hand-written card — this offers
  // the same card for free, before the window ever opens.
  //
  // **One switch over two questions**, and deliberately: "every child closed" and "worked
  // as one job, and that work is in main" (bc-jvt0.5) are two ways of establishing the same
  // finding about the same kind of bead, and they emit the same card. A second flag would
  // be a way to turn half of it off with no reason anybody could give for wanting to.
  flagFinishedEfforts: true,
  // One `bd ready --json` per repo plus one `bd list --parent` per epic it finds, and one
  // `bd list --label whole-job` for the second question, this far apart. An epic finishing
  // is not an event anything else here watches for, so the same ten minutes as the sweep
  // above is cheap relative to how rarely the answer changes.
  finishedEffortIntervalMinutes: 10,
  // Ask about open beads naming a worktree branch that is already an ancestor of main —
  // see lib/inmain.js. The third member of the family above and the weakest evidence of
  // the three, which is exactly why it asks rather than closes: a merged branch is a
  // fact, "so the bead is done" is a judgement.
  flagInMain: true,
  // One `bd list --json` per repo plus a short git walk per branch named, this far
  // apart. The answer moves when somebody merges something, and the cost of being late
  // is one session opened on landed work — the same trade the two sweeps above make,
  // and the same ten minutes.
  inMainIntervalMinutes: 10,
  // And the same question upside down: a *closed* bead whose own branch never reached
  // main — see lib/notinmain.js. The one sweep in the family where the cost of missing
  // one is the work itself rather than a wasted window, which is why it is on by default
  // and why the only thing it may do is file a card.
  flagNotInMain: true,
  // One `bd list --status=closed --json` per repo — half a megabyte on a busy tracker,
  // where every other sweep here reads only live beads — plus a `gh pr list` for each
  // branch git says never landed. An hour rather than ten minutes because nothing about
  // the answer is urgent: a bead closed over an unlanded branch has been that way for
  // hours already, and it will still be true after lunch.
  notInMainIntervalMinutes: 60,
  // Name the worktrees that hold uncommitted work nobody committed — see
  // lib/orphanwork.js. lib/tidy.js leaves a dirty worktree alone for ever, which is
  // right, and nothing else says so: 26 of one checkout's 105 were a dead session's whole
  // diff. One card per workspace, never a deletion, and off is a legitimate thing to want
  // in a repo whose worktrees are scratch.
  flagOrphanWork: true,
  // One status read per candidate worktree plus a `bd human list`, this far apart. The
  // answer moves when a session dies or somebody commits, and the cost of being late is a
  // diff sitting for another few hours in a place it has already sat for weeks.
  orphanWorkIntervalMinutes: 360,
  // How long the newest uncommitted file must have sat untouched before its worktree is
  // named. Measured on the files, not the tree; the liveness checks (a session in it, a
  // live lock) run first and are what protect a worktree somebody is working in.
  orphanWorkIdleDays: ORPHAN_IDLE_DAYS,
  // Hold a bead out of the queue while an open pull request already carries its work —
  // see lib/inflight.js. On by default, because the failure it fixes is the one the two
  // sweeps above cannot see: not work that already *landed*, but work that is sitting on
  // a branch waiting for a merge or a conflict resolution, whose bead reads as ready and
  // whose second session is briefed to merge a pull request somebody is still reviewing.
  holdOpenPrs: true,
  // One `gh pr list --state open` per repo, this far apart. Shorter than the sweeps above
  // because it is the only one of the four whose answer moves the moment *this daemon*
  // does something — a delivery opening a pull request is the event, and the bead it was
  // for goes back into `bd ready` in the same minute. Asked *unconditionally before a
  // launch* too, whatever the interval says, for the same reason `landedIntervalMinutes`
  // is: being late here costs a whole session, and one `gh` call does not.
  inflightIntervalMinutes: 5,
  // Hold a bead out of the queue while a live Claude Code session already names it —
  // see `withoutLiveSessions`. On by default, because the failure it fixes is the worst
  // of the family: not a wasted window, but two of them editing the same uncommitted
  // worktree at the same time (bc-vq78). No interval, because the records are files on
  // this laptop and the read is free.
  holdLiveSessions: true,
  // Hold a bead out of the queue while another session is already editing the files it
  // would touch — see lib/beadfiles.js and `withoutClaimedFiles`. The sixth of the
  // family above and the only one whose evidence is about *files* rather than about the
  // bead: lib/claims.js has answered "is anyone on this?" since bc-q5c2, and until this
  // it was only ever asked at `PreToolUse`, after a whole session had been spent
  // arriving at the file. On by default, because the read is a map in this process and,
  // until `holdGuessedFiles` below says otherwise, the hold it produces only ever fires
  // on a surface the bead itself declared.
  holdClaimedFiles: true,
  // And whether a surface this daemon *guessed* — paths read out of the bead's own prose
  // — may hold as well, or may only say so. Off, and bc-hrno is the decision: a guess
  // that withholds work is the expensive direction, the same way `withoutTwins` errs
  // toward doing the work twice rather than not at all. Turn it on for a workspace whose
  // beads are written with their files named, and leave it off everywhere else until
  // bc-42ow makes the surface a declared field.
  holdGuessedFiles: false,
  // Defer a bead to the next tick when another bead *this same tick is about to open* has
  // declared an intersecting surface — see `withoutCollidingSiblings` and bc-42ow.4. On by
  // default, and separable from `holdClaimedFiles` above because it is a different question
  // with different evidence: that one is bead-versus-live-claim and this one is
  // bead-versus-bead, which is the only file collision no register can see, because at the
  // moment it is decided neither window exists. Declared surfaces only, whatever
  // `holdGuessedFiles` says — a hold with a guess at *both* ends has no evidence at either.
  holdCollidingSurfaces: true,
  // Hold an owned epic's children whose files nobody has declared, while the epic has two
  // or more open children — see `withoutUndeclaredSiblings` and lib/surfacehold.js
  // (bc-ip8t0.25). Not a guess holding work, so not a reversal of bc-hrno: it reads the
  // *absence* of a declaration, holds for at most `undeclaredHoldMinutes` while somebody
  // declares one, and then works the bead alone rather than withholding it. Off restores
  // the old behaviour, in which an effort filed by hand had no collision protection at all.
  holdUndeclaredSiblings: true,
  undeclaredHoldMinutes: UNDECLARED_HOLD_MINUTES,
  // Hold a bead out of the queue while *another Mac* has claimed it, and stand down when
  // one claims it underneath us — see lib/lease.js, which owns the numbers because it
  // owns the argument for them. The fifth of the family above and the only one whose
  // evidence lives in the shared graph rather than on this laptop: the other four can
  // each see one machine's worth of the world, which is the whole of the problem once a
  // tracker is federated.
  ...LEASE_DEFAULTS,
  sessionLog: true,
  sessionTranscripts: false,
  // Tier 3 (bc-goo.6, lib/agentrepo.js): whether an agent is given a private repo of its
  // own, and which arm of the experiment each run is. `alternate` flips between `blind`
  // and `index` per workspace and agent, which is the only setting that produces a
  // comparison — and the comparison is the finding, not the repo. `off` withdraws the
  // whole affordance, including the write grant; `blind` and `index` pin an arm, which is
  // for reproducing something the log showed rather than for running it.
  //
  // It sits under `advocates` because the advocate was the first agent to have one, and
  // it stays there because a config key that moves breaks every install that set it. The
  // Effort Advocate and the worker read the same key through `agentrepo.armSetting` — the
  // value lives in lib/agentrepo.js now, because lib/session.js cannot import this module.
  agentRepo: agentrepo.ARM_SETTING,
  // Re-opening the Effort Advocate when something moves under an epic it has already been on —
  // see lib/reenter.js, which owns the numbers because the argument for each of them is
  // in its header. The half of bc-rfnr.3 that was filed as delivered and was not.
  ...REENTER_DEFAULTS,
  // Closing the window of a session whose bead is closed — see lib/reap.js, which
  // owns the numbers because it owns every decision they feed.
  ...REAP_DEFAULTS,
  // The nightly maintenance window — see lib/maintenance.js, which owns the numbers for
  // the same reason. Off by default, and that is the one default here worth pausing on:
  // every other sweep in this file reads something, and this one closes windows.
  ...MAINTENANCE_DEFAULTS,
};

/** Read-only: the survey agent argues for work, it does not do any. */
// What the survey agent may do lives in lib/foundation.js, with the other three
// agent kinds — see the header there for why one object beats four scattered
// constants. What it is asked stays in `surveyPrompt` below.

/**
 * Config keys under their names from before bc-gjuje.6, which renamed them to say effort
 * where they meant it. A config file written before the rename still says the old name,
 * and must keep meaning what it meant: the old key is read as the new one unless the new
 * one is also set, in which case the new one wins. (`maxEpicAdvocates` is the same idea,
 * from bc-5ki8n, read in `effortAdvocateLimit` below.)
 */
export const LEGACY_KEYS = Object.freeze({
  flagFinishedEpics: 'flagFinishedEfforts',
  finishedEpicIntervalMinutes: 'finishedEffortIntervalMinutes',
});

export const options = (cfg) => {
  const set = { ...(cfg.advocates || {}) };
  for (const [old, now] of Object.entries(LEGACY_KEYS)) {
    if (Object.hasOwn(set, old) && !Object.hasOwn(set, now)) set[now] = set[old];
  }
  return { ...DEFAULTS, ...set };
};

export const clampInt = (v, lo, hi, dflt) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
};

/**
 * The attic expiry in days — the one interval here that is deliberately fractional.
 *
 * Every other number in this file is minutes and whole, but this one is the age of a
 * directory that is about to stop existing, and the way you convince yourself of a
 * removal rule is by running it at `0.01` on a real attic first. Nonsense and negative
 * values fall back to the default rather than to zero, because a typo in a config
 * should not silently switch a safety sweep off; an explicit `0` still does, since
 * that is somebody saying they want to keep everything.
 */
export const atticDays = (o) => {
  if (o.tidyAtticDays === 0) return 0;
  const n = Number(o.tidyAtticDays);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 365) : DEFAULTS.tidyAtticDays;
};

/**
 * How many sessions this advocate may have open at once.
 *
 * Two numbers, because they answer different questions: `maxWorkers` is what you
 * want, `maxWorkersLimit` is how far you are willing to let any one repo go. The
 * request is clamped to the ceiling rather than refused — a config asking for six
 * should give you the most it will allow, and say so once, not fail to start.
 *
 * ## Per workspace, and deliberately not per repo
 *
 * A workspace used to be a repo, so the question never came up. Globex is the shape
 * that raises it — forty checkouts behind one `cl-` graph — and the answer is that
 * every cap here stays **per workspace**: `maxWorkers` and `launchCooldownSeconds`
 * count one advocate's windows however many repos those windows are spread across, and
 * `globalMaxWorkers` counts every advocate on this Mac at once.
 *
 * It is the right answer because of what these numbers are actually rationing. Not
 * checkouts — this laptop's attention: iTerm windows on one screen, `claude` processes
 * on one CPU, and one person who has to be able to look at the lot. A per-repo cap
 * would make "globex, 1 session at a time" mean *forty* sessions the moment forty
 * repos were approved, and it would mean it without anybody having typed a bigger
 * number anywhere. The cost of the decision is real and is the price: work in two
 * Globex repos is *concurrent* only up to `maxWorkers`, so a workspace that wants
 * two repos moving at once says so by stepping its limit to 2 — one deliberate press,
 * on the card, rather than a cap that quietly scales with the length of a list.
 */
export function workerLimit(cfg, name) {
  const o = options(cfg);
  const ceiling = clampInt(o.maxWorkersLimit, 1, MAX_WORKERS_CEILING, DEFAULTS.maxWorkersLimit);
  const want = o.perWorkspace?.[name]?.maxWorkers ?? o.maxWorkers;
  return { limit: clampInt(want, 1, ceiling, 1), ceiling, requested: Math.floor(Number(want)) || 1 };
}

/**
 * How many EffortAdvocate windows this repo may have open — the twin of `workerLimit`,
 * and the point is that it is a twin rather than a share.
 *
 * Same per-workspace scoping and the same override key, so a repo that plans a lot can
 * say so without touching how many coding windows it opens. Nothing here reads
 * `maxWorkers`, `maxWorkersLimit` or `globalMaxWorkers`, and that absence is the
 * feature: a stepper on the worker limit must leave this number exactly where it was.
 */
export function effortAdvocateLimit(cfg, name) {
  const o = options(cfg);
  // `maxEpicAdvocates` is the key's name from before the Effort Advocate was renamed; a
  // config written then still means what it said.
  const ws = o.perWorkspace?.[name];
  const set = cfg?.advocates || {};
  const want = ws?.maxEffortAdvocates ?? ws?.maxEpicAdvocates ?? set.maxEffortAdvocates ?? set.maxEpicAdvocates ?? o.maxEffortAdvocates;
  return {
    limit: clampInt(want, 0, MAX_EFFORT_ADVOCATES_CEILING, DEFAULTS.maxEffortAdvocates),
    ceiling: MAX_EFFORT_ADVOCATES_CEILING,
  };
}

/**
 * Write one repo's chosen limit to config.json, so a restart still honours it.
 *
 * Per-workspace and never the global `maxWorkers`: one repo's stepper must not move
 * another repo's cap, and `perWorkspace.<repo>.maxWorkers` is the key `workerLimit`
 * already prefers when it recomputes the number at boot.
 *
 * The interesting half is `maxWorkersLimit`. It defaults to 3, so a stepper clamped
 * to it could never take a repo past today's cap and the whole control would do
 * nothing. Pressing the button *is* the statement that this repo may go that far —
 * so the ceiling is raised to meet the number rather than quietly eating it on the
 * next boot, which would be the one failure you could not see from the card. It only
 * ever moves up: stepping back down leaves the permission you already gave in place.
 * The startup warning still fires for a config edited by hand.
 */
export function saveWorkerLimit(cfg, name, limit) {
  const adv = cfg.advocates && typeof cfg.advocates === 'object' ? cfg.advocates : (cfg.advocates = {});
  const per = adv.perWorkspace && typeof adv.perWorkspace === 'object' ? adv.perWorkspace : (adv.perWorkspace = {});
  const entry = per[name] && typeof per[name] === 'object' ? per[name] : (per[name] = {});
  entry.maxWorkers = limit;
  const ceiling = clampInt(adv.maxWorkersLimit, 1, MAX_WORKERS_CEILING, DEFAULTS.maxWorkersLimit);
  if (limit > ceiling) adv.maxWorkersLimit = limit;
  saveConfig(cfg);
  return { maxWorkers: limit, maxWorkersLimit: adv.maxWorkersLimit ?? ceiling };
}

/**
 * The cap across every advocate at once, clamped — the one number that most often
 * actually binds.
 *
 * A function, and exported, because three callers outside the daemon want it and each
 * of them used to write `?? 10` instead: the startup line in bin/beadcause.js, the
 * summary in scripts/configure.js, and the console. A magic number copied into three
 * files is a default that changes in one of them.
 */
export function globalWorkerCap(cfg) {
  const o = options(cfg);
  return clampInt(o.globalMaxWorkers, 1, GLOBAL_WORKERS_CEILING, DEFAULTS.globalMaxWorkers);
}

/**
 * Write the total across every advocate to config.json, so a restart still honours it.
 *
 * The global twin of `saveWorkerLimit`, and simpler for one reason: there is no second
 * key to keep honest. A per-repo limit has a ceiling that has to be raised to meet it
 * or the number silently drops back at boot; this *is* the ceiling, bounded only by
 * `GLOBAL_WORKERS_CEILING`, which is not configurable and so cannot drift.
 */
export function saveGlobalWorkerLimit(cfg, limit) {
  const adv = cfg.advocates && typeof cfg.advocates === 'object' ? cfg.advocates : (cfg.advocates = {});
  adv.globalMaxWorkers = limit;
  saveConfig(cfg);
  return { globalMaxWorkers: limit };
}

/** The opt-in list as a list, whatever shape it was written in. `"*"` is a list of one. */
const wanted = (o) => (o.workspaces === '*' ? ['*'] : Array.isArray(o.workspaces) ? o.workspaces : []);

/**
 * Why this workspace may not be switched on or off from the console — or `''`.
 *
 * Three settings can make the switch a lie, and each of them lives somewhere the
 * console cannot see, which is exactly why the reason travels rather than the button
 * being drawn and then refusing. `advocates.enabled` is the master off, so a repo added
 * to the list under it would sit there advocated-on-paper and never tick. `"*"` is the
 * opposite problem: every configured workspace is already in, and there is no list to
 * take one out of — expanding the star into a frozen list to make one Off button work
 * would silently stop every repo added afterwards from getting an advocate, which is
 * the one thing the star was chosen to say. And a space's `advocate: false` is a veto
 * over a group, deliberately above the per-repo switch: `advocatedWorkspaces` filters
 * on it last, so a workspace written into the list under one would still get nothing.
 */
export function switchBlocked(cfg, name) {
  const o = options(cfg);
  if (!o.enabled) return 'advocates.enabled is false in config.json — every advocate is off, whatever this list says';
  if (wanted(o).includes('*'))
    return 'advocates.workspaces is "*" — every configured workspace has one, and there is no list to take this out of';
  if (spaceFor(cfg, name)?.advocate === false)
    return `the ${spaceFor(cfg, name).name || 'space'} space has advocate: false, which vetoes every workspace in it`;
  return '';
}

/**
 * Add or remove one workspace from `advocates.workspaces`, so a restart still honours it.
 *
 * The third of the family with `saveWorkerLimit` and `saveGlobalWorkerLimit`, and the
 * only one that can refuse: the two limits are numbers with a clamp, and this is a
 * membership whose meaning depends on two other settings — see `switchBlocked`, which
 * is checked here rather than only at the call site so that no path can write a setting
 * that would not take effect.
 *
 * Always a fresh array, never a push. `options()` spreads the defaults, so a config with
 * no `workspaces` key at all hands back `DEFAULTS.workspaces` — the module-level array —
 * and pushing onto that would give every later reader in the process a workspace nobody
 * asked for, including one reading a different config object.
 */
export function saveAdvocated(cfg, name, on) {
  const blocked = switchBlocked(cfg, name);
  if (blocked) throw Object.assign(new Error(blocked), { status: 409 });
  const adv = cfg.advocates && typeof cfg.advocates === 'object' ? cfg.advocates : (cfg.advocates = {});
  const list = wanted(options(cfg)).filter((w) => w !== name);
  const next = on ? [...list, name] : list;
  adv.workspaces = next;
  saveConfig(cfg);
  return next;
}

/** Which workspaces have an advocate at all. `["*"]` means every configured one. */
export function advocatedWorkspaces(cfg) {
  const o = options(cfg);
  if (!o.enabled) return [];
  const want = wanted(o);
  const all = cfg.workspaces || [];
  const picked = want.includes('*') ? all : all.filter((w) => want.includes(w.name));
  // A space can veto its workspaces the same way it vetoes auto-dispatch: one
  // setting on the group keeps applying as you add repos to it, which is exactly
  // the drift a per-workspace list gets wrong.
  return picked.filter((w) => spaceFor(cfg, w.name)?.advocate !== false);
}

/**
 * The workspaces this daemon advocates **only for beads bound to this machine** — bc-ue0c3.
 *
 * Every `remoteWorkspaces` entry, which discovery leaves out because another daemon is that
 * workspace's primary (lib/remotews.js). Studio steps aside from a `host:mac` bead
 * (lib/hostbound.js) and nothing else ever picked it up, so a Mac now runs an advocate on
 * each of them that queues nothing but the beads whose `host:` label names it, and runs
 * none of the sweeps that act on the tracker as a whole (`a.hostOnly` in lib/advocate.js).
 *
 * Off with `advocates.enabled: false` like every other advocate; off for one workspace with
 * `"hostBound": false` on its `remoteWorkspaces` entry. Left out where its local `.beads`
 * pointer does not exist — a Mac that cannot reach the graph has nothing to survey — and
 * where discovery found the name after all, which is a primary advocate's to run.
 */
export function hostOnlyWorkspaces(cfg) {
  if (!options(cfg).enabled) return [];
  const local = new Set((cfg?.workspaces || []).map((w) => w.name));
  return Object.entries(remoteWorkspaces(cfg).remote)
    .filter(([name, r]) => r.hostBound !== false && !local.has(name))
    .map(([name]) => findWorkspace(cfg, name))
    .filter((w) => w && fs.existsSync(w.dir));
}
