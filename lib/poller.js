/**
 * The daemon's clock: `startPoller(cfg, app)` and the poll cycle every sweep hangs off.
 *
 * Moved out of lib/server.js unchanged (bc-xhswd), so that file is smaller and fewer
 * branches edit the same one. lib/server.js re-exports `startPoller`, so
 * `import { startPoller } from './server.js'` still works.
 *
 * The same editing rules as lib/server.js apply here. Import statements are sorted by
 * path (node: built-ins first) with one name per line, and a new self-clocked sweep goes
 * in lib/detachedsweeps.js, not here. `app` is what createApp returns: anything
 * createApp holds is reached as `app.<name>`, never as a bare name (bc-gdub,
 * lib/noundef.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  activeAccount,
  describeAccount,
} from './accounts.js';
import { pruneActivity } from './activity.js';
import {
  addressedElsewhere,
  describeAddressees,
} from './addressee.js';
import {
  describeRefusal,
  sweepAdoptions,
} from './adoptsweep.js';
// The half of bc-eqn1.7 that has to run on a clock: an archive with a retention period and
// nothing enforcing it is a policy document. See `sweepAgentLogs`.
import { dispose as disposeAgentLogs } from './agentarchive.js';
import {
  answeredAgo,
  hasSettledAnswer,
} from './answered.js';
import { REPLIED_LABEL } from './approvallabels.js';
import { writtenByDaemon } from './byline.js';
import {
  CANDIDATE_DIR,
  RETIRED_BECAUSE,
  sweepCandidates,
} from './candidate.js';
import {
  checkoutRefreshEveryMs,
  freshenAllCheckouts,
} from './checkoutfresh.js';
import {
  DEFAULT_STALE_HOURS,
  sweepStaleClaims,
} from './claimsweep.js';
import {
  loadState,
  OBSERVING,
  OBSERVING_NOTE,
  saveState,
} from './config.js';
import { pruneConsoles } from './console.js';
import { reportSweepFailure } from './crash.js';
import { askRouter } from './demomode.js';
import {
  beginDeploy,
  keyOf,
  listDeploys,
  markAnnounced,
  ownWorkspace,
  runningFor,
  sweepDeploys,
  unannounced,
  whereOf,
} from './deploy.js';
import {
  clearWrongBranchCards,
  raiseWrongBranchCard,
} from './deploywrongbranch.js';
import { kickDetachedSweeps } from './detachedsweeps.js';
import {
  createChangeDetector,
  detectIntervalMs,
} from './detect.js';
import { sweepDuplicates } from './dupesweep.js';
import { forget as forgetQueue } from './endorsequeue.js';
// Questions held back so a workspace rings once for a batch of them (bc-obhx3).
import {
  due as dueToRing,
  hold as holdQuestion,
  recentlyRang,
  release as releaseHeld,
  retainHeld,
  ringsAgainInMinutes,
  settleMs,
} from './held.js';
import {
  describeHotspots,
  fileHotspots,
} from './hotspots.js';
import {
  quietArrival,
  retainQuiet,
} from './hushed.js';
import { liveResults } from './jiracancel.js';
import { refFor as jiraRefFor } from './jiraepic.js';
import { jiraEveryMs } from './jirapoll.js';
import {
  describeSweepOutcome,
  sweepMerged,
} from './mergesweep.js';
import { createMergeQueueClock } from './mqclock.js';
import {
  deployClearEvent,
  deployEvent,
  epicDoneEvent,
  mutedNews,
  syncClearEvent,
  syncFlappingEvent,
  syncStuckEvent,
} from './news.js';
import {
  pushFoundationReply,
  pushFoundationRequest,
  pushQuestion,
  pushQuestions,
  pushReply,
} from './notify.js';
import {
  describeCensus,
  describeOrphan,
} from './orphancensus.js';
import { sweepOwed } from './owed.js';
import { ownerName } from './owner.js';
import {
  collectBoard,
  offBoardRows,
} from './prboard.js';
import { createPromotionSweep } from './promotesweep.js';
import { describePublication } from './publishsweep.js';
import {
  anyArmed,
  loadLedger,
  ownDeployCfg,
  shipReason,
  sweepReleases,
  sweepVoice,
} from './release.js';
import { allUnits } from './repos.js';
import {
  drop,
  rangFor,
  retain as retainRinging,
} from './ringing.js';
import { resolveSessionDir } from './session.js';
import {
  postQuestion as postToSlack,
  settleQuestion as settleSlack,
} from './slack.js';
import {
  describeFilter,
  quietReasonFor,
  reconcileFilter,
  summarise,
} from './spaces.js';
import {
  describeStrays,
  mayReap,
  reapStrays,
  sweepMs as strayMs,
} from './strays.js';
import {
  describeSweepCard,
  followSweepCards,
  RECOVER_EVERY_MS,
  recoverSweepCards,
} from './sweepcard.js';
import {
  describeSync,
  syncCardVerdict,
  syncCeilingMs,
  syncEnabled,
  syncEveryMs,
} from './sync.js';
import { localBaseUrl } from './tls.js';
import { deployEffects } from './update.js';

/**
 * Watch for newly-flagged questions and push them once each, and for agent
 * replies to questions you've commented on.
 */
export function startPoller(cfg, app) {
  const state = loadState();
  let notified = new Set(state.notified || []);
  let counts = state.commentCounts || {};
  let first = true;

  // Conversations nobody came back to. Once at startup: a console is cheap to keep
  // and there is no hurry, but a year of them is a directory nobody wants to read.
  pruneConsoles();

  /**
   * A sweep in this cycle failed, has been logged, and the cycle carries on — as it must,
   * because none of these may be allowed to stop the others. This is what turns the ones
   * that were *bugs* into a bead as well; see lib/crash.js, where the bar sits.
   *
   * Fire-and-forget on purpose, in two senses. Not awaited, because a `bd create` in the
   * middle of a poll tick would delay the next sweep by seconds over a failure already
   * handled; and the promise is dropped rather than caught, because `reportSweepFailure` is
   * documented never to reject. That second one matters more than it looks — a dropped
   * promise that *could* reject would be an `unhandledRejection`, which lands in the crash
   * handler, about the crash handler.
   */
  const sweepFailed = (label, err) => {
    reportSweepFailure(label, err);
  };

  app.hooks.rebaseline = (key, count) => {
    counts[key] = count;
    saveState({ notified: [...notified], commentCounts: counts });
  };

  /**
   * "We wrote one comment and could not read the new total."
   *
   * The fallback for a baseline that failed on the Dolt lock. A key with no baseline
   * yet is left alone on purpose: `checkReplies` skips a thread it has never counted,
   * so inventing a number here would be the only way to *cause* the notification this
   * is preventing.
   */
  app.hooks.countedOne = (key) => {
    if (counts[key] === undefined) return;
    counts[key] += 1;
    saveState({ notified: [...notified], commentCounts: counts });
  };

  // Mark a question as already-pushed without ever pushing it. Used by /api/ask:
  // a question you filed from your own phone is already on your screen.
  app.hooks.suppressPush = (key) => {
    notified.add(key);
    saveState({ notified: [...notified], commentCounts: counts });
  };

  /**
   * A comment from anyone other than the phone is an agent talking back.
   *
   * Only questions you've replied to are watched. `bd human list` carries no
   * comment count, and a comment doesn't move `updated_at`, so detecting this
   * costs one `bd comments` call per watched question per tick — bounded to the
   * handful you're actually waiting on rather than the whole inbox.
   */
  async function checkReplies(questions, filter, rang, account = null) {
    for (const q of questions.filter((x) => x.awaitingAgent)) {
      const ws = cfg.workspaces.find((w) => w.name === q.workspace);
      let comments = [];
      try {
        comments = await app.bd.comments(ws, q.id);
      } catch {
        continue;
      }
      const seen = counts[q.key];
      counts[q.key] = comments.length;
      if (seen === undefined || comments.length <= seen) continue;

      // Not `c.author !== cfg.actor`, which is what this was and what it can no longer
      // be: a daemon that knows who it is writes as `beadcause (carol@example.com)`, so
      // a string comparison would read its own relayed comments as an agent talking
      // back and buzz the phone about them. `writtenByDaemon` compares the *base* — and
      // recognises the other five machines' bylines too, which the old test could not
      // have, so another engineer's tap on a shared thread stays bookkeeping rather
      // than arriving here as an answer. See lib/byline.js.
      const incoming = comments.slice(seen).filter((c) => c.author && !writtenByDaemon(c.author, cfg));
      if (!incoming.length) continue;

      const latest = incoming[incoming.length - 1];
      // Emit before pushing: the app's own notification should not be gated on
      // ntfy.sh being reachable.
      //
      // A reply is as quiet as the bead it is on — the account it belongs to as much as
      // the filter, which is why both are handed in rather than re-read here.
      // Answering the filter separately
      // here would be the one way a filtered-out bead could still reach the phone:
      // you narrow the inbox to one workspace, hear nothing about a question in
      // another — and then get buzzed the moment an agent says something on it.
      //
      // Which is also why a reply on a foundation request is *not* quietened by the
      // filter: the bead it is on isn't, so `quietReasonFor` says so from the same
      // `q.foundation` the card carries, and this call site needs no branch of its own.
      const reason = quietReasonFor(cfg, filter, q, new Date(), account);
      const replyQuiet = Boolean(reason);
      app.bus.emit({
        // Its own type, all the way down. A client keeping the two channels apart
        // has to be able to file this reply against the right pane without going
        // back to the server to ask which one the bead was in.
        type: q.foundation ? 'foundation-reply' : 'reply',
        key: q.key,
        workspace: q.workspace,
        id: q.id,
        title: q.question || q.title,
        author: latest.author,
        text: latest.text || '',
        space: q.space || null,
        quiet: replyQuiet,
        // Which of the two kinds of quiet, for a client that wants to draw them
        // apart. Additive and null when it made a noise, so anything that only
        // knows about `quiet` behaves exactly as it did.
        quietReason: reason,
      });
      if (replyQuiet) {
        console.log(
          reason === 'filtered'
            ? `[beadcause] reply on ${q.key} from ${latest.author} arrived quietly (outside the inbox filter: ${describeFilter(filter)})`
            : `[beadcause] reply on ${q.key} from ${latest.author} arrived quietly (${q.space} is muted right now)`
        );
      } else {
        // A reply is a row in the same tray, under the same bead key, so it is a
        // notification the filter can later offer to clear. Recorded off the *event*
        // rather than off the push below, because the shell's notification comes from
        // the event and does not wait on ntfy being reachable.
        rang[q.key] = rangFor(q);
        try {
          // pushReply reports `{skipped:true}` when ntfy is off, and it usually is —
          // nothing subscribes to the relay; the phone long-polls /api/poll instead.
          // Logging "pushed" regardless claimed a notification had left the machine
          // when none had, which is the worst kind of log line to debug against.
          const sent = q.foundation
            ? await pushFoundationReply(cfg, q, latest)
            : await pushReply(cfg, q, latest);
          if (sent?.skipped) console.log(`[beadcause] reply on ${q.key} from ${latest.author} (ntfy off — clients poll for it)`);
          else console.log(`[beadcause] pushed reply on ${q.key} from ${latest.author}`);
        } catch (err) {
          console.error(`[beadcause] reply push failed for ${q.key}: ${err.message}`);
          // Inside the per-question loop, so this is the one swallowed failure in the poll
          // that the outer report cannot see. Almost always ntfy being unreachable, which
          // `reportSweepFailure` filters out; a TypeError in here would otherwise be
          // swallowed once per reply, forever.
          sweepFailed('the reply push', err);
        }
      }
      // An agent has answered you, so you're no longer the one waiting.
      try {
        await app.bd.removeLabel(ws, q.id, REPLIED_LABEL);
      } catch {
        /* label may already be gone */
      }
    }
  }

  const tick = async () => {
    let questions;
    try {
      // Forced (bc-1kwl.7): this is the sweep bc-1kwl.5's change detector triggered
      // because something on disk actually moved, and it decides what to push-notify
      // by diffing against `notified` — a cached, pre-change answer here would mean a
      // beat that skips its own reason for running. `refresh: true` is also what keeps
      // `questions:<workspace>` warm for every request between beats, at no extra cost:
      // this call was happening every cycle already.
      questions = await app.allQuestions({ refresh: true });
    } catch (err) {
      console.error('[beadcause] poll failed:', err.message);
      // And, if it was a bug rather than a locked tracker, a bead about it. Every catch
      // in this cycle is right to carry on — none of these sweeps may stop the others —
      // but "logged every thirty seconds for a week with nobody reading it" is how a
      // TypeError in a background sweep survives. See lib/crash.js for where the bar is.
      sweepFailed('the poll', err);
      return;
    }
    const live = new Set(questions.map((q) => q.key));
    /**
     * A question that arrived here quietly because it was somebody else's, and is not
     * any more.
     *
     * The other end of `POST /api/bead/addressee`. Handing a question to Carol takes it
     * off the sender's phone in one write; putting it on *hers* is this, and it is not
     * automatic, because `notified` is every live key at the end of every sweep — her
     * daemon swept this bead the day it was filed, kept quiet about it because it was
     * addressed to somebody else, and would never look at it again. Without this the
     * hand-off is half a feature: the card is in her inbox, silent, under a note saying
     * it was asked of the person who has just stopped being asked.
     *
     * Narrow on purpose, and every clause is load-bearing. Only a bead this daemon
     * recorded as quiet *for the addressee reason* — a muted space and a narrow filter
     * are the other two and neither of them is undone by a label — and only when the
     * bead is no longer addressed elsewhere, which on an install with no `cfg.me` is a
     * branch that cannot be entered at all. It fires once: ringing puts the key in
     * `rang`, and `rang` is dropped out of the quiet map at the foot of this sweep.
     */
    const quietForSomebodyElse = loadState().quiet || {};
    const handedToMe = (q) => quietForSomebodyElse[q.key]?.reason === 'addressed' && !addressedElsewhere(cfg, q);
    const fresh = questions.filter((q) => !notified.has(q.key) || handedToMe(q));

    if (first) {
      // Don't fire a burst of pushes for the backlog on startup.
      first = false;
      notified = live;
      // Baseline the watched conversations so a restart doesn't re-push old replies.
      for (const q of questions.filter((x) => x.awaitingAgent)) {
        const ws = cfg.workspaces.find((w) => w.name === q.workspace);
        try {
          counts[q.key] = (await app.bd.comments(ws, q.id)).length;
        } catch {
          /* leave unset; next tick baselines it */
        }
      }
      saveState({ notified: [...notified], commentCounts: counts });
      const waitingAsks = fresh.filter((q) => q.foundation).length;
      // `localBaseUrl`, not `cfg.baseUrl` — bc-c7nj3. This line is read in a terminal on
      // this Mac and nowhere else, and the tailnet name is the one address that can fail
      // *here*: it is MagicDNS, so with Tailscale stopped it resolves for nobody and the
      // link errors on the machine the daemon is demonstrably running on. See lib/tls.js.
      if (fresh.length - waitingAsks) {
        console.log(`[beadcause] ${fresh.length - waitingAsks} question(s) already waiting — see ${localBaseUrl(cfg)}`);
      }
      // Counted apart even here. A restart is the one moment the whole backlog is
      // read out at once, and "12 questions waiting" hiding a request to change what
      // an agent is would be the log line agreeing with the mistake this bead exists
      // to stop.
      if (waitingAsks) {
        console.log(`[beadcause] ${waitingAsks} foundation request(s) waiting on you — see ${localBaseUrl(cfg)}`);
      }
      return;
    }

    // What the inbox is narrowed to, which is an input to whether the phone rings
    // rather than only to what the list draws. Read off disk on every sweep that can
    // push, because the phone writes it the moment a chip is pressed — and reconciled
    // on the way in for the reason spelled out in reconcileFilter: there is no client
    // in this loop to correct a stale value, and here a stale value is silence rather
    // than a chip drawn wrong.
    const saved = loadState();
    const filter = reconcileFilter(
      summarise(cfg, questions),
      cfg.workspaces.map((w) => w.name),
      saved.filter
    );
    // The level above the filter, read off the same disk read and for the same reason:
    // which of your lives the app is currently about (lib/accounts.js). Null on every
    // install that has configured no accounts, and null is the value every predicate
    // over it answers "in scope" to — so a daemon that has never heard of accounts runs
    // this loop exactly as it did before they existed.
    const account = activeAccount(cfg, saved);

    // What rang *on this sweep*, and only that. Deliberately not a copy of the stored
    // set: a sweep takes seconds of `bd`, and in that window a tap on the phone can
    // clear a row or answer a bead. Collecting the additions and merging them over
    // whatever is on disk at save time makes those two writers agree — a removal
    // during the sweep stays removed, rather than being resurrected by a snapshot
    // taken before it happened.
    const rang = {};
    // And the other outcome, collected the same way and for the same reason: what
    // arrived on this sweep *without* making a noise, and which of the two reasons it
    // was. The card is the only surface that could ever say so — see lib/hushed.js.
    const hushed = {};
    /**
     * And the third outcome, bc-obhx3: arrived, not quiet, and *held* — waiting for its
     * workspace's next ring rather than making one of its own. lib/held.js has the rule;
     * what is kept here is the hold map and when each workspace last rang, both read off
     * the same disk read as the filter so a batch that was two minutes from ringing when
     * the daemon restarted rings two minutes into the new one. `settle` of zero is the
     * old behaviour: every question rings as it arrives.
     */
    const now = new Date();
    const settle = settleMs(cfg);
    let held = saved.held || {};
    const rangAt = { ...(saved.rangAt || {}) };
    /**
     * The event a question's arrival puts on the bus — one shape, whoever emits it.
     * Everything downstream — the phone's pane, the terminal monitor's pane, the Android
     * shell's notification channel — branches on `type` rather than on a label it would
     * have to re-read. `extra` is what the emitter knows that the question does not:
     * whether it is quiet and why, or (from the flush) that it is one of a batch and
     * whether it is the one that makes the sound.
     */
    const arrivalEvent = (q, extra = {}) => ({
      type: q.foundation ? 'foundation-request' : 'question',
      key: q.key, workspace: q.workspace, id: q.id,
      title: q.question || q.title, space: q.space || null,
      quiet: false,
      // Which of the kinds of quiet. A card the filter hid and a card a mute quietened
      // are different facts about why the phone stayed dark, and a client that wants to
      // say so needs to be told which. Null when it made a noise.
      quietReason: null,
      // Only a foundation request has one, and it is what the pane draws its headline
      // from: which agent, and how narrow the ask is.
      ...(q.foundation ? { agent: q.amendment?.agent || null, scope: q.amendment?.scope || null } : {}),
      // A bead that has been round this loop before. Carried on the event as well as on
      // the card, because the notification is the surface where the mistake is actually
      // made: a row in the shade saying *asked again* is what stops the answer being
      // retyped from the lock screen. Null for everything else.
      answeredBefore: q.answeredBefore || null,
      ...extra,
    });
    /** The log line for a ring, said the same way whichever path rang. */
    const sayRang = (q, sent) => {
      // Reconstructing this from the log afterwards is what took an afternoon on
      // bc-goo.2: three identical "arrived" lines, with nothing saying that two of them
      // were the same question coming back.
      const settledBefore = hasSettledAnswer(q.answeredBefore);
      const ago = settledBefore ? answeredAgo(q.answeredBefore.at) : '';
      const again = settledBefore ? ` — asked again${ago ? `, you answered it ${ago}` : ', you have answered it before'}` : '';
      const what = q.foundation ? `foundation request ${q.key}` : q.key;
      if (sent?.skipped) console.log(`[beadcause] ${what} arrived${again} (ntfy off — clients poll for it)`);
      else console.log(`[beadcause] pushed ${what}${again}`);
    };

    for (const q of fresh) {
      // A quiet space still emits the event — the phone must file the card and
      // show the badge — it just carries `quiet`, which tells every client not to
      // make a noise. Suppressing the event instead would hide the question
      // outright, which is a much worse failure than an unwanted buzz.
      //
      // A foundation request is quiet on the same terms as everything else in its
      // workspace. It is tempting to argue that a constitutional decision should
      // ignore a muted space because it is rare and important — but "important
      // enough to override the mute" is exactly the reasoning that makes a mute
      // untrustworthy, and an agent asking to be different has been waiting for a
      // session anyway. It can wait for the evening to end.
      //
      // **The one exception is opt-in, per space, and P0 only** (bc-ip8t0.6):
      // `p0BreaksQuiet` lets a P0 ring through quiet hours and quiet days. Never through
      // a mute, and never by default — see `p0BreaksQuiet` in lib/spaces.js for why that
      // is the owner of the evening deciding ahead of time rather than the reasoning
      // above coming back.
      //
      // The inbox filter is the second way to be quiet, and it earns the same
      // contract rather than a suppression of its own: a bead outside the filter
      // still arrives, still files, still counts, and turns up the moment the filter
      // is widened. A filter you can only see the effect of by missing something is
      // not a filter anyone would trust.
      //
      // **And that contract is what exempts the foundation channel from the filter,
      // where the mute reaches it** (bc-8on). "Turns up the moment the filter is
      // widened" is the whole of what makes a quiet bead safe, and it says nothing
      // about a request the inbox never hid: that pane is drawn above the list and
      // outside every filter on it, so a filtered-out request was visible on the
      // screen and silent on the phone at once, with no widening left that could put
      // it back. A mute is a fact about your evening and applies to everything; the
      // filter is a fact about which life you are in, and an agent's definition is not
      // in one of them. `quietReasonFor` in lib/spaces.js is where that lives.
      const reason = quietReasonFor(cfg, filter, q, now, account);
      const quiet = Boolean(reason);
      /**
       * bc-obhx3. A question that may make a noise joins its workspace's batch, and is
       * *held back* if that workspace rang inside the settle window. Either way the ring
       * itself happens in the flush below this loop, never here — so a lone question
       * still rings on the tick it arrives, and three that arrive together ring once.
       *
       * A held question still gets its event, marked quiet with the reason `held`: the
       * phone files no card for it yet, but every client's list is told something moved.
       * A question going straight to the flush gets no event here at all, because the
       * flush emits the one that makes the sound and two events for one arrival is the
       * phone buzzing twice.
       *
       * A foundation request is never batched. It is a different channel on every
       * surface, approve and decline are the whole of it, and that is exactly the card
       * that must keep its two buttons.
       */
      const batched = !quiet && !q.foundation && settle > 0;
      const heldBack = batched && recentlyRang(rangAt, q.workspace, now, settle);
      if (batched) held = holdQuestion(held, q, now);
      if (!batched || heldBack) {
        app.bus.emit(arrivalEvent(q, { quiet: quiet || heldBack, quietReason: reason || (heldBack ? 'held' : null) }));
      }
      if (heldBack) {
        const since = Math.max(0, Math.round((now.getTime() - Date.parse(rangAt[q.workspace])) / 60_000));
        const mins = ringsAgainInMinutes(rangAt, q.workspace, now, settle);
        console.log(`[beadcause] ${q.key} arrived — held, ${q.workspace} rang ${since} min ago; it rings again in ${mins} min`);
        continue;
      }
      if (batched) continue;
      if (quiet) {
        // Four reasons, four lines. "Somebody else was asked", "in your other account",
        // "filtered out" and "muted right now" are different things to read at 2am when
        // you are working out why the phone stayed dark: one is fixed by switching
        // account, one by pressing All, one by waiting, and one is not yours to fix at
        // all — it is on another engineer's phone, which is the whole of what you want
        // to know before you go back to sleep.
        console.log(
          reason === 'addressed'
            ? `[beadcause] ${q.key} arrived quietly (addressed to ${describeAddressees(q.addressees) || 'somebody else'})`
            : reason === 'account'
              ? `[beadcause] ${q.key} arrived quietly (outside ${describeAccount(account)})`
              : reason === 'filtered'
                ? `[beadcause] ${q.key} arrived quietly (outside the inbox filter: ${describeFilter(filter)})`
                : `[beadcause] ${q.key} arrived quietly (${q.space} is muted right now)`
        );
        // The same two facts, kept for the card rather than for the log — the filter as
        // it stood included, because by the time you read the card it has moved and the
        // one thing you cannot reconstruct is what it was hiding you from.
        hushed[q.key] = quietArrival(reason, q, filter, new Date(), account?.email || null);
        continue;
      }
      // It rang. Written down so that narrowing the filter later can offer to clear
      // it — the one thing a filter change could never do before was tidy up after
      // the noise it had already made. See lib/ringing.js.
      rang[q.key] = rangFor(q);
      try {
        // Same as above: say what actually happened. The event has already been
        // emitted, so a skipped push is not a lost question — only a quiet one.
        const sent = q.foundation ? await pushFoundationRequest(cfg, q) : await pushQuestion(cfg, q);
        // Say so in the log too.
        sayRang(q, sent);
      } catch (err) {
        console.error(`[beadcause] push failed for ${q.key}: ${err.message}`);
      }
      /**
       * And the same question, in a channel.
       *
       * **Here, and not a line earlier.** Everything above this point in the loop is
       * the decision about whether this question is allowed to make a noise, and the
       * `continue` above has already taken the quiet ones out — so a space that is
       * muted, or a bead the inbox filter is hiding, reaches Slack exactly as often as
       * it reaches the phone: never. A space quiet on the phone and noisy in a work
       * channel is the failure this placement rules out, and it rules it out by
       * construction rather than by lib/slack.js re-deriving a policy it would then be
       * able to get wrong.
       *
       * A catch of its own rather than sharing the one above, so a channel that has
       * been archived cannot swallow the ntfy line — the two surfaces fail
       * independently or they are not two surfaces.
       *
       * A foundation request is not posted. It is a different channel on every other
       * surface (see `pushFoundationRequest`), its options are approve and decline, and
       * a constitutional change to an agent is not something to nod through from a
       * chat window — it gets the pane on the phone that was built for it.
       */
      if (!q.foundation) {
        try {
          const slack = await postToSlack(cfg, q);
          if (slack?.ok) console.log(`[slack] posted ${q.key} to ${slack.channel} with ${slack.options} option${slack.options === 1 ? '' : 's'}`);
        } catch (err) {
          console.error(`[slack] could not post ${q.key}: ${err.message}`);
        }
      }
    }

    /**
     * The ring, bc-obhx3: every workspace whose hold is due goes out now, as one.
     *
     * One held question is a question and rings exactly as it always did — `pushQuestion`
     * with its buttons, one event, one buzz. More than one is a batch: one ntfy push that
     * lists them (`pushQuestions`), and on the bus one event per question with `batch` on
     * each and `hushed` on every one but the first, so the Android shell files them all
     * into the same stacked card and makes the sound once. The same key may already have
     * gone out quiet with reason `held` when it arrived; this is the event that undoes
     * that, and the shell replaces the row by key.
     *
     * The flush reads the bead off this tick's `questions` rather than off the hold, so a
     * bead answered from the inbox while it waited is simply not in the batch — and a
     * hold that has emptied that way rings nothing, rather than ringing about nothing.
     *
     * Slack is posted per question, here and not at arrival, for the reason the
     * single-question path gives below: nothing reaches a channel that did not reach the
     * phone, and a held question has not reached the phone yet.
     */
    const byKey = new Map(questions.map((q) => [q.key, q]));
    for (const ws of dueToRing(held, rangAt, now, settle)) {
      const out = releaseHeld(held, ws);
      held = out.held;
      const waited = out.keys.map((k) => byKey.get(k)).filter(Boolean);
      // The window may have closed while they waited — quiet hours that began at eleven
      // reach a question held at five to. Those arrive quietly now, on the same terms
      // and with the same card as if they had arrived at eleven; the rest ring.
      const batch = [];
      for (const q of waited) {
        const reason = quietReasonFor(cfg, filter, q, now, account);
        if (!reason) {
          batch.push(q);
          continue;
        }
        app.bus.emit(arrivalEvent(q, { quiet: true, quietReason: reason }));
        console.log(`[beadcause] ${q.key} was held and now arrives quietly (${reason === 'muted' ? `${q.space} is muted right now` : reason})`);
        hushed[q.key] = quietArrival(reason, q, filter, now, account?.email || null);
      }
      if (!batch.length) continue;
      rangAt[ws] = now.toISOString();
      batch.forEach((q, i) => {
        app.bus.emit(arrivalEvent(q, { hushed: i > 0, batch: batch.length }));
        rang[q.key] = rangFor(q);
      });
      try {
        const sent = batch.length === 1 ? await pushQuestion(cfg, batch[0]) : await pushQuestions(cfg, ws, batch);
        if (batch.length === 1) {
          sayRang(batch[0], sent);
        } else {
          const ids = batch.map((q) => q.id).join(', ');
          console.log(
            `[beadcause] ${sent?.skipped ? 'rang' : 'pushed'} ${batch.length} questions in ${ws} as one ring — ${ids}` +
              (sent?.skipped ? ' (ntfy off — clients poll for it)' : '')
          );
        }
      } catch (err) {
        console.error(`[beadcause] push failed for ${batch.length} question(s) in ${ws}: ${err.message}`);
      }
      for (const q of batch) {
        try {
          const slack = await postToSlack(cfg, q);
          if (slack?.ok) console.log(`[slack] posted ${q.key} to ${slack.channel} with ${slack.options} option${slack.options === 1 ? '' : 's'}`);
        } catch (err) {
          console.error(`[slack] could not post ${q.key}: ${err.message}`);
        }
      }
    }

    await checkReplies(questions.filter((q) => !fresh.includes(q)), filter, rang, account);

    // Answered somewhere other than here (an agent closed it, or `bd close` on the
    // Mac). Clients holding a notification for it need to drop it.
    for (const key of notified) {
      if (live.has(key)) continue;
      app.bus.emit({ type: 'answered', key });
      /**
       * And the Slack message for it, if there is one — the backstop for every ending
       * this daemon did not perform itself.
       *
       * `/api/respond` and `/api/dismiss` settle their own message the moment they
       * write, which is what makes the channel keep up with a tap on the phone. This is
       * the other half: a bead closed by an agent, by `bd close` on the Mac, or by a
       * second instance leaves no HTTP request here to hang a settle on, and a message
       * left with live buttons over a closed bead is the failure the whole registry
       * exists to prevent. Up to one sweep late, which is the price of being able to
       * cover an ending that happened somewhere else entirely.
       *
       * No answer text and no author: we do not know either, and `settledBlocks` says
       * "Answered" without inventing a sentence. Note it is deliberately not `await`ed
       * inside the loop — a slow Slack must not delay the sweep that is about to write
       * the state file.
       */
      settleSlack(cfg, key).catch((err) => console.error(`[slack] could not settle ${key}: ${err.message}`));
    }

    // Drop answered questions so a reopened bead notifies again.
    notified = new Set(live);
    counts = Object.fromEntries(Object.entries(counts).filter(([k]) => live.has(k)));
    pruneActivity(live);
    // A bead that has left the inbox has had its row cancelled by the `answered` above,
    // so it is no longer ringing. Pruned here rather than growing until somebody
    // notices the file. Re-read for the reason `rang` exists: the sweep is long enough
    // for the phone to have written.
    const current = loadState();
    const stillRinging = retainRinging({ ...current.ringing, ...rang }, live);
    // The quiet map is merged over disk on the same terms, and then anything in `rang`
    // is taken back out of it, so the two are disjoint per key.
    //
    // Which matters most for the case that is not a re-arrival at all: a bead that
    // arrived quietly under a narrow filter, and whose *reply* rings once the filter is
    // wide again (`checkReplies` writes into `rang` too). It is still true that the card
    // arrived quietly — but there is now a row in your shade about this bead, and a card
    // saying you were never told reads as wrong beside a notification you are holding.
    // Once this daemon has made a noise about a bead, that is the fact, and the drop is
    // what makes the card stop claiming the other one.
    const stillQuiet = retainQuiet(drop({ ...current.quiet, ...hushed }, Object.keys(rang)), live);
    saveState({
      notified: [...notified],
      commentCounts: counts,
      ringing: stillRinging,
      quiet: stillQuiet,
      // What is still waiting for its workspace's next ring, pruned to the inbox on the
      // same terms as `ringing`; and when each workspace last rang (lib/held.js).
      held: retainHeld(held, live),
      rangAt,
    });
  };

  /**
   * The poll is the advocates' clock.
   *
   * They deliberately have none of their own: "wake when a bead becomes
   * actionable" is a question this loop already asks every 30 seconds, and a second
   * timer would only mean two answers that can disagree. It runs after the pushes
   * so a slow `bd ready` across six workspaces can never delay a question reaching
   * your phone, and its failures are logged rather than thrown — an advocate that
   * cannot read its tracker must not take the notifier down with it.
   */
  /**
   * Settle every deploy whose runner has gone, and say so once.
   *
   * This runs on the first cycle, which is process start — and process start is
   * exactly where it matters, because the ordinary way a beadcause deploy ends is by
   * killing the daemon that asked for it. Whatever the runner recorded is on disk; the
   * process that comes back is the first one able to read it, and until this existed
   * nobody ever did. See lib/deploy.js.
   *
   * The announcement is marked on disk rather than remembered here, so a daemon
   * replaced mid-deploy does not re-push what its predecessor already sent — and so a
   * daemon that crashes before pushing still sends it when it comes back.
   */
  const settleDeploys = async () => {
    for (const rec of sweepDeploys()) {
      console.log(`[deploy] ${whereOf(rec)}: ${rec.id} → ${rec.status} — ${rec.error}`);
    }
    for (const rec of unannounced()) {
      /**
       * What this deploy did to the clients, or `null` — it deployed another checkout,
       * or nothing they hold moved. Two booleans on an event that is already going out
       * to every parked poll, which is the whole delivery mechanism for bc-jznr: the
       * page reloads itself off `web`, and the Android shell goes and fetches the new
       * APK off `apk`. See lib/update.js.
       *
       * On this repo the deploy has just killed the process that started it, so the
       * daemon emitting this is the *new* one, sweeping at boot — which is exactly the
       * moment the news is true, and why nothing has to survive the restart to carry it.
       */
      const effects = deployEffects(rec);
      // `key` as well as `workspace`, and the same shape `beginDeploy` emits: a board card
      // matches an event against its own key, and a record settling is the same news as one
      // starting. See `keyOf` for what an older record on disk carries.
      app.bus.emit({
        type: 'deploy',
        key: keyOf(rec),
        workspace: rec.workspace,
        repo: rec.repo || null,
        id: rec.id,
        status: rec.status,
        bead: rec.bead || null,
        // Absent rather than false where there is nothing to say: a client reading
        // `web` off an event from a daemon that predates this sees `undefined` and asks
        // /api/update, which is what it does at boot anyway.
        ...(effects ? { web: effects.web, apk: effects.apk } : {}),
      });
      // Marked before the notification, not after: a notification that did not go out is
      // a reason for one missing card, not for the same one every thirty seconds forever.
      markAnnounced(rec.id);
      if (rec.status !== 'ok') console.error(`[deploy] ${whereOf(rec)}: ${rec.id} ${rec.status} — ${rec.error || 'no reason recorded'}`);
      else console.log(`[deploy] ${whereOf(rec)}: ${rec.id} ok${rec.to ? ` at ${String(rec.to).slice(0, 8)}` : ''}`);
      /**
       * And the phone, told which of the two this was.
       *
       * Beside the `deploy` event above rather than instead of it, because the two are
       * for different readers and say different things. That one is the board's delta —
       * every parked client gets it, it carries `web`/`apk` so the page can reload
       * itself, and it fires on a record *starting* as well as settling. This one is a
       * notification: it happens once, at the end, and it is one of two classes rather
       * than a status field, because a deploy that worked is a release and a deploy
       * that did not is work being stuck, and those get different sounds and different
       * cards on the phone (bc-ka5y.15).
       */
      app.bus.emit(deployEvent(rec, { quiet: mutedNews(cfg, rec.workspace) }));
      // And the warning the last failure left in the shade, taken away by the deploy
      // that fixed it. Silent, and usually about nothing — see `deployClearEvent`.
      if (rec.status === 'ok') app.bus.emit(deployClearEvent(rec));
      /**
       * And the one failure a person has to fix by hand in the checkout itself: it was
       * left on another branch (bc-xl7n.335). One card per checkout and branch, closed by
       * the next deploy of it that goes through. Not awaited: a `bd` write may not hold
       * up the rest of the announcements. See lib/deploywrongbranch.js.
       */
      if (rec.wrongBranch) {
        raiseWrongBranchCard(app.bd, rec, { workspaces: cfg.workspaces }).then((o) => {
          if (o.action === 'filed' || o.action === 'failed') {
            console.log(`[deploy] ${whereOf(rec)}: wrong-branch card ${o.action}${o.card ? ` ${o.card}` : ''}${o.why ? ` — ${o.why}` : ''}`);
          }
        });
      } else if (rec.status === 'ok') {
        clearWrongBranchCards(app.bd, rec, cfg.workspaces).then((ids) => {
          if (ids.length) console.log(`[deploy] ${whereOf(rec)}: closed wrong-branch card ${ids.join(', ')}`);
        });
      }
    }
  };

  /**
   * Close what a merge could not — the retry half of lib/owed.js.
   *
   * Ahead of the advocates and behind the pushes, and the first of those two is the
   * one that matters: a work bead that is finished but still open is precisely the
   * bead an advocate hands to a fresh session, so the close has to get there first.
   * The ordinary record clears on the poll right after the merge that made it, once
   * the card that blocked the close has closed itself.
   */
  const retryOwedCloses = async () => {
    for (const rec of await sweepOwed(app.bd, cfg.workspaces)) {
      if (rec.status === 'closed') console.log(`[pr] ${rec.workspace}: closed ${rec.id} on retry — ${rec.reason}`);
      else if (rec.status === 'gone') console.log(`[pr] ${rec.workspace}: ${rec.id} is gone; nothing left to close`);
      else if (rec.status === 'failed') console.error(`[pr] ${rec.workspace}: ${rec.id} still will not close — ${rec.detail}`);
      // Logged rather than swallowed because it is the one outcome that stops owing
      // without the bead closing: the epic stays open on purpose, and a line saying so
      // is the difference between a rule working and a close quietly going missing.
      else if (rec.status === 'refused') console.log(`[pr] ${rec.workspace}: ${rec.id} stays open — ${rec.detail}`);
    }
  };

  /**
   * Which adoptions this daemon has already said it will not apply.
   *
   * A refusal is a standing condition, not an event — `bc-4bet cannot adopt bc-d5sv:
   * already a child of bc-xl7n.1` is true on every beat until somebody arbitrates it —
   * so saying it once a cycle is thirty lines an hour that bury the one line that is
   * new. Said on the beat it first appears, and forgotten on the beat it goes away,
   * which is lib/sync.js's rule for exactly the same reason. Keyed by the sentence, so a
   * refusal whose reason changes is a new one.
   */
  const refusedAdoptions = new Set();

  /**
   * The `Adopts:` line applied — see lib/adoptsweep.js.
   *
   * **Before the advocate tick, and that is the whole of the placement argument.** The
   * tick reaches an epic's work through `bd.children` (`batchesFor` and `plansFor` in
   * lib/advocate.js), so an epic whose list has just been applied dispatches as an epic
   * with children on this beat rather than on the next one — and until bc-arj0.2 it never
   * did at all, because the adoption was prose. It takes the write lock ahead of the
   * tick, which is the cost; it is bounded by the fact that a settled graph writes
   * nothing, and after the first pass over a workspace that is every pass.
   *
   * `sweepAdoptions` lands every failure in its answer, so what reaches the cycle's catch
   * is this function's own bookkeeping — the bar `sweepFailed` is for.
   */
  const sweepAdopts = async () => {
    const out = await sweepAdoptions(app.bd, cfg.workspaces, { onLog: (line) => console.log(line) });

    const now = new Map(out.refused.map((r) => [`${r.workspace}|${describeRefusal(r)}`, r]));
    for (const [key, r] of now) {
      if (refusedAdoptions.has(key)) continue;
      console.log(`[adopts] ${r.workspace}: ${describeRefusal(r)}`);
    }
    refusedAdoptions.clear();
    for (const key of now.keys()) refusedAdoptions.add(key);
  };

  /**
   * Near-verbatim live titles, joined — see lib/dupesweep.js.
   *
   * Reads the same cached graph `sweepAdopts` just above reads, so the steady-state cost
   * of this on the poll cycle is a `Map` walk and no `bd` spawn at all — a write only for
   * a pair that clears the bar, which after the first pass over a workspace is nearly
   * always none. `sweepDuplicates` lands every failed write in its answer rather than
   * throwing, so what reaches the cycle's catch is this function's own bookkeeping, the
   * same bar `sweepAdopts` is held to.
   */
  const sweepDupes = async () => {
    await sweepDuplicates(app.bd, cfg.workspaces, { onLog: (line) => console.log(line) });
  };

  /**
   * A claim whose holder is gone — see lib/claimsweep.js.
   *
   * **After the advocate tick rather than before it**, which is the opposite of
   * `sweepAdopts`'s placement and for the same kind of reason: the tick is what rebuilds
   * `app.advocates.snapshot()`, and that snapshot is where the held list below comes from. Run
   * first, this would be reading last beat's windows and could free a bead a window opened
   * seconds ago. Run after, the list is the one the tick just wrote.
   *
   * The held list is every bead an advocate window is on, batches and plan groups
   * included — a batch head holds four beads it is not named after, and freeing one of
   * those out from under a live window is the exact mistake this ordering is for.
   *
   * `app.advocates?.` for the reason `app.advocates?.tick()` in the cycle already is: an
   * instance with no advocates at all is an ordinary configuration, and an empty held list
   * is the right answer there rather than a crash — the other four guards still hold.
   */
  const sweepClaims = async () => {
    const hours = cfg.staleClaimHours ?? DEFAULT_STALE_HOURS;
    if (!hours) return;
    const held = new Set();
    for (const a of app.advocates?.snapshot() || []) {
      for (const w of a.workers || []) {
        if (w.id) held.add(w.id);
        for (const b of w.batch || []) held.add(b);
      }
    }
    await sweepStaleClaims(app.bd, cfg.workspaces, {
      hours,
      held,
      cfg,
      onLog: (line) => console.log(line),
    });
  };

  /** When the inbox was last swept for sweep cards with no record. See `sweepMerges`. */
  let recoveredCardsAt = Date.now();

  /**
   * Retention, enforced — bc-eqn1.7 and lib/agentarchive.js.
   *
   * A retention period nothing applies is a sentence in a README, and a sentence in a README
   * is what an auditor calls a policy without a control behind it. This is the control: it
   * deletes the body of every archived run past the period and appends a commit to the chain
   * saying which ones and under what rule, so a body that is gone is *disposed of* rather
   * than merely absent.
   *
   * On its own hour-long clock rather than the cycle's, and that is the honest cadence for
   * it: the retention boundary moves by a day per day, so a sweep every thirty seconds is
   * 120 `readdir`s an hour to find the same nothing. An hour is well inside any tolerance a
   * 24-month rule has, and a daemon that has been up for less than an hour has disposed of
   * nothing — which is why the first beat runs it rather than waiting one out.
   */
  let disposedAt = 0;
  const sweepAgentLogs = async () => {
    const now = Date.now();
    if (now - disposedAt < 3600 * 1000) return;
    disposedAt = now;
    const out = await disposeAgentLogs({ cfg });
    if (!out.disposed.length) return;
    console.log(
      `[agentlog] disposed of ${out.disposed.length} archived run body(ies) older than ${out.months} months` +
        `${out.chained ? '' : ` — but the disposal is not on the chain: ${out.reason || 'no checkout'}`}`
    );
  };

  /**
   * DemoMode candidates that stopped being candidates — bc-sj8k.7 and lib/candidate.js.
   *
   * What makes "a merged pull request stops being a candidate" true without anybody
   * asking, and "no candidate worktree survives its candidate" true at all: every
   * checkout that has a candidates directory is asked of GitHub, and whatever merged,
   * closed or was pushed past is torn down. A checkout with no such directory costs one
   * `existsSync` and no `gh` call, which is every checkout until something prepares one.
   *
   * On its own ten-minute clock: nothing is waiting on a candidate's worktree going, and
   * each candidate is one `gh pr view`. A pull request GitHub could not be asked about is
   * kept (see `sweepCandidates`), so an outage reaches neither this catch nor a teardown.
   */
  let candidatesSweptAt = 0;
  const sweepAllCandidates = async () => {
    const now = Date.now();
    if (now - candidatesSweptAt < 600 * 1000) return;
    candidatesSweptAt = now;
    for (const unit of allUnits(cfg)) {
      let dir;
      try {
        dir = unit.repo ? unit.repo.dir : resolveSessionDir(cfg, (cfg.workspaces || []).find((w) => w.name === unit.workspace));
      } catch {
        continue; // a workspace this Mac cannot place has no candidates on it either
      }
      if (!dir || !fs.existsSync(path.join(dir, CANDIDATE_DIR))) continue;
      const out = await sweepCandidates(dir);
      for (const r of out.retired) {
        console.log(`[candidate] ${unit.key}: retired ${r.id} — ${RETIRED_BECAUSE[r.reason] || r.reason}`);
      }
    }
  };

  /**
   * The headless Chromes and scratch directories earlier runs stranded — lib/strays.js.
   *
   * The rest of this diff stops the leak; this is what collects what has already leaked,
   * and what will still be stranded by the one signal nothing can catch. It is the only
   * sweep in the cycle that reads the process table and the only one that signals
   * something outside beadcause, so everything worth arguing about is over there: the
   * age floor, why "orphaned Chrome" is the wrong rule, and why a profile a live browser
   * is using is never removed however old it looks.
   *
   * On its own hour-long clock rather than the cycle's, for `sweepAgentLogs`'s reason and
   * one more. The boundary it sweeps to moves by an hour per hour, so a pass every thirty
   * seconds is 120 `ps` calls and 120 walks of a 13,000-entry directory an hour to find
   * the same nothing; and a `ps -A` on a Mac running twenty sessions is not free. The
   * first beat of a daemon runs it, because a daemon that has just been restarted is
   * exactly the situation in which something was left behind.
   */
  let reapedAt = 0;
  let reaping = false;
  const sweepStrays = () => {
    // A daemon booted by a suite reaps nothing — see `mayReap`. This is the one sweep in
    // the cycle whose work happens outside this process entirely, so it is the one that
    // must not run when the process is a test.
    if (reaping || !mayReap()) return;
    const olderThanMs = strayMs(cfg);
    // Zero is off, and it is the only way to switch this off — see `sweepMs`.
    if (!olderThanMs) return;
    const now = Date.now();
    if (now - reapedAt < 3600 * 1000) return;
    reapedAt = now;
    reaping = true;
    Promise.resolve()
      .then(() => reapStrays({ olderThanMs, now }))
      .then((out) => {
        const line = describeStrays(out);
        // A settled machine says nothing, which after the first pass is every pass.
        if (line) console.log(`[strays] ${line}`);
      })
      .catch((err) => {
        console.error('[strays] sweep failed:', err.message);
        sweepFailed('the stray-process sweep', err);
      })
      .finally(() => {
        reaping = false;
      });
  };

  /**
   * The pull requests the last merge put out of date — see lib/mergesweep.js.
   *
   * Four ways a merge lands and one sweep behind all four, and this is where it runs:
   * three of the doors are somewhere else entirely (a worker's own `beadcause-deliver`
   * is not even this process) and every one of them records the merge rather than
   * sweeping it, because the registry that stops two resolver windows opening on one
   * branch is in this daemon's memory and nowhere else.
   *
   * After the advocate tick and not before it, which is the only ordering that matters
   * here: the advocate is what notices a pull request merged on github.com, and it
   * records the sweep the same way the taps do. Sweeping first would leave every merge
   * Adam made from his phone waiting a whole cycle for no reason.
   *
   * `sweepConflicts` says what it did on its own — one line naming the windows it
   * opened, and only when there were any. What it cannot say is that it never ran, so
   * that is what is logged here.
   */
  const sweepMerges = async () => {
    for (const outcome of await sweepMerged(app.bd, cfg, { hotspots: fileHotspots })) {
      // Which files that merge's repo keeps conflicting on — lib/hotspots.js (bc-8nyxa).
      const hot = describeHotspots(outcome.hotspots);
      if (hot) (outcome.hotspots?.error ? console.error : console.log)(`[hotspots] ${outcome.workspace}: ${hot}`);
      if (outcome.card?.card) {
        // A card has just appeared in the inbox and every parked phone is still drawing
        // the list without it. `/api/poll` only rebuilds that list when the wake carried a
        // non-presence event, so a sweep that filed a card and emitted nothing would reach
        // the browser whenever something else next happened to move — hours, on a quiet
        // evening, and indistinguishable from the card not being filed at all.
        app.bus.emit({
          type: 'sweep-card',
          key: `${outcome.workspace}/${outcome.card.card}`,
          workspace: outcome.workspace,
          id: outcome.card.card,
          number: outcome.number || null,
        });
      }
      const line = describeSweepOutcome(outcome);
      if (!line) continue;
      if (outcome.status === 'swept' && (outcome.result?.error || outcome.card?.error))
        console.error(`[prsweep] ${outcome.workspace}: ${line}`);
      else console.log(`[prsweep] ${outcome.workspace}: ${line}`);
    }

    /*
     * And the other end of the same sweep — see lib/sweepcard.js.
     *
     * Immediately after the drain rather than on a clock of its own, because it is not a
     * second sweep: it is what turns the card the drain just filed into a card that tells
     * the truth twenty minutes later. Costs nothing at all when no card is open, which is
     * nearly always, and one `gh pr view` per row whose resolver has finished when one is.
     *
     * Inside the cycle's existing `the conflict sweep` guard on purpose: a failure here is
     * a failure of the same feature, and a second `sweepFailed` label would report it as a
     * separate broken sweep to somebody reading the crash card.
     */
    /*
     * And in front of it, on a clock of its own — see `recoverSweepCards`.
     *
     * A card whose record is gone is invisible to the loop below: it can never be amended
     * and can never close, and its buttons do nothing. Nothing else in the system would
     * ever mention it, so this is the only thing that finds one. Before the follow-up and
     * not after, so a card recovered on this cycle is chased on this cycle too.
     *
     * Stamped at boot for `sweptReleasesAt`'s reason: `bd human list` per workspace is a
     * process spawn each, and putting nine of them in front of a daemon's first poll is a
     * slower bring-up for a scan that is nearly always empty. A card that has been orphaned
     * for hours is not made worse by half an hour more.
     */
    if (Date.now() - recoveredCardsAt >= RECOVER_EVERY_MS) {
      recoveredCardsAt = Date.now();
      for (const o of await recoverSweepCards(app.bd, cfg)) {
        const said = describeSweepCard(o);
        if (!said) continue;
        if (o.error || o.unreadable) console.error(`[prsweep] ${o.workspace}: ${said}`);
        else console.log(`[prsweep] ${o.workspace}: ${said}`);
      }
    }

    for (const o of await followSweepCards(app.bd, cfg)) {
      // Amended or closed — two different inboxes, and a phone parked on `/api/poll` is
      // drawing the one from before both. `gone` is deliberately not one of them: nothing
      // was written to any tracker, and the workspace it names is not on the phone anyway.
      if (o.amended || o.closed) {
        app.bus.emit({
          type: 'sweep-card',
          key: `${o.workspace}/${o.card}`,
          workspace: o.workspace,
          id: o.card,
          closed: !!o.closed,
        });
      }
      const line = describeSweepCard(o);
      if (!line) continue;
      if (o.error) console.error(`[prsweep] ${o.workspace}: ${line}`);
      else console.log(`[prsweep] ${o.workspace}: ${line}`);
    }
  };

  /**
   * An epic finished — the last of the five voices, and the only one with no call site.
   *
   * Every other notification in this app happens *because* something in this process did
   * something: a question was filed, a deploy settled, a merge landed. An epic close is
   * a judgement, made in four places and only one of them here (see lib/effortdone.js), so
   * the trigger is a diff of the tracker rather than a hook — which is why this is a
   * sweep and why it has to be told which closes were taps of yours.
   *
   * On the ordinary cycle clock with no interval of its own, unlike the sync and the
   * release sweep either side of it, and that is a cost decision: `bd.graph` is one
   * `bd export` per workspace **cached for sixty seconds and shared with the inbox
   * board**, so on a daemon anybody has a phone open against this reads memory. A clock
   * of its own would only make the news later for nothing.
   *
   * `sweep` lands every failure in its outcome rather than throwing, so what reaches the
   * cycle's catch is this function's own bookkeeping — the bar `sweepFailed` is for.
   */
  const sweepEpicsDone = async () => {
    const out = await app.effortWatch.sweep(cfg.workspaces);
    // Not per workspace and not per pass: the interesting fact is that a tracker could
    // not be read at all, and a graph that failed leaves the snapshot alone rather than
    // reporting every epic in it as having vanished.
    for (const bad of out.errors) console.error(`[epic] ${bad.workspace}: could not read the tracker — ${bad.error}`);
    for (const epic of out.done) {
      console.log(`[epic] ${epic.workspace}: ${epic.id} closed — ${epic.closed} bead(s) closed under it`);
      // `app.bus`, never a bare `bus`: that name is a local of `createApp` and is not in
      // scope down here at all. bc-gdub is the bead for the four lines in this poller that
      // got it wrong, each of which is a `ReferenceError` the first time its sweep fires.
      app.bus.emit(epicDoneEvent(epic, { quiet: mutedNews(cfg, epic.workspace) }));
    }
  };

  /**
   * A root closed over open work — the other half of the same event, and the silent half.
   *
   * `sweepEpicsDone` above says an epic finished. This says what finishing it cost, which
   * until bc-xl7n.107 nothing said at all: a closed root is not a root (lib/underroot.js),
   * so every still-open bead under it leaves the ready queue and is refused 409 at every
   * launcher while continuing to read as ordinary work on every screen. Three beads reached
   * that state and were each found by an Effort Advocate running a census by hand.
   *
   * Beside the epic sweep and on the same clock for its reason — `bd.graph` is one export
   * per workspace cached for sixty seconds and shared with the inbox, so on a daemon with a
   * phone open against it this reads memory. It writes nothing at all on a healthy tracker,
   * which is most days.
   *
   * **No bus event and no card.** What it writes is a comment on a bead, which the phone
   * already draws when the bead is opened; there is no payload field for a poll to be
   * parked on, so an event would wake every phone to redraw an inbox that has not changed.
   * A *card* asking where the survivors should go is the option this bead deliberately left
   * open (its candidate 3) rather than the one it asked for.
   *
   * `sweep` lands every failure in its outcome rather than throwing, so what reaches the
   * cycle's catch is this function's own bookkeeping — the bar `sweepFailed` is for.
   */
  const sweepStranded = async () => {
    const out = await app.strandWatch.sweep(cfg.workspaces);
    for (const bad of out.errors) {
      const who = bad.id ? `${bad.workspace}: ${bad.id}` : bad.workspace;
      console.error(`[stranded] ${who} — could not say so: ${bad.error}`);
    }
    for (const bead of out.traced) {
      console.log(`[stranded] ${bead.workspace}: ${bead.id} — ${bead.root} closed above it, and it is unworkable until somebody adopts it`);
    }
    for (const root of out.roots) {
      console.log(`[stranded] ${root.workspace}: ${root.id} closed over ${root.stranded} open bead(s) — said so on each of them`);
    }
    // Never silently: a pass cut short by the cap looks exactly like a quiet one otherwise,
    // and the beads it did not reach are the ones nothing else is going to mention either.
    for (const ws of out.capped) console.log(`[stranded] ${ws}: stopped at the cap for this pass — the rest are taken on the next one`);
  };

  /**
   * How many beads has this tracker filed under nothing? — bc-xl7n.83 and
   * lib/orphancensus.js.
   *
   * Beside `sweepEpicsDone` and built the same way: `bd.graph` is one `bd export` per
   * workspace, cached for a minute and shared with the inbox's own P0 board, so running
   * this every slow-clock cycle rather than on a clock of its own costs nothing a
   * repaint was not already going to pay.
   *
   * `sweepOrphanCensus` lands every failure in its own outcome, so what reaches the
   * cycle's catch below is this function's own bookkeeping — the bar `sweepFailed` is
   * for.
   */
  const sweepOrphanCensus = async () => {
    const out = await app.orphanWatch.sweep(cfg.workspaces);
    // Same reason as `sweepEpicsDone`'s identical guard: a `bd export` that timed out
    // comes back as an empty index carrying `.error`, and the watcher itself already
    // leaves that workspace's held ids untouched rather than reporting them all cleared.
    for (const bad of out.errors) console.error(`[census] ${bad.workspace}: could not read the tracker — ${bad.error}`);
    for (const row of out.newOrphans) console.log(`[census] ${row.workspace}: ${describeOrphan(row)}`);
    // The standing number, and the only line that can say the count went *down* —
    // bc-xl7n.132.2. `newOrphans` above names a bead, so it only ever fires on a rise;
    // without this an adoption is silent and the last `[census]` line in the log is a
    // high-water mark. Suppressed for a workspace a line above already spoke for, since
    // `describeOrphan` carries the same numbers — a rise stays one line, not two.
    const named = new Set(out.newOrphans.map((row) => row.workspace));
    for (const row of out.counts) {
      if (!row.changed || named.has(row.workspace)) continue;
      console.log(`[census] ${row.workspace}: ${describeCensus(row)}`);
    }
  };

  /**
   * Keeping a shared tracker shared, on a clock of its own — see lib/sync.js.
   *
   * Stamped at boot like `sweptReleasesAt` below, and for a different reason: not
   * because the answer keeps, but because the first thing a daemon does is read every
   * workspace, and putting two network round-trips per workspace in front of that makes
   * a slow bring-up out of something the router is waiting on. One interval later is
   * two minutes, and two minutes of a tracker being as stale as it already was when the
   * machine was off is not a cost worth paying for.
   *
   * **Per workspace**, because the interval is per workspace now (`sync.overrides`, see
   * `syncOverrideFor` in lib/sync.js): a team tracker on a one-minute clock and a personal
   * one on the default two each come due on their own.
   */
  const bootedAt = Date.now();
  const syncedAt = new Map();

  /**
   * A sync is quiet when it works and says so exactly twice when it does not: once on
   * the tick it broke, once on the tick it came back.
   *
   * The transitions come from lib/sync.js, which is the only thing holding the previous
   * state — without which this would be a push to the phone every two minutes for as
   * long as the wifi is down, which is the notification you learn to swipe away and
   * then keep swiping away on the day it means something else.
   *
   * Both go out as events on the in-process bus rather than as a push. `emit` is a
   * synchronous append to an array (lib/events.js), so there is nothing here to await
   * and nothing that can fail — which is the whole of why this block has no error
   * handling, and worth saying because for a while it had some and the handling was
   * the bug. What sat in this spot was an `await` on the ntfy push inside a `catch`
   * that logged `[sync] could not push: …`; under a prefix whose every other line is
   * about `bd dolt push`, a failure of the *notification* read on the screen as the
   * Dolt push failing (bc-y3qk.3). Every `[sync]` line below is about the tracker, and
   * it stays that way because nothing else at this call site can go wrong.
   *
   * **Twice per incident is the promise, and a tracker that will not settle on an
   * incident is what breaks it** (bc-y3qk.4). Nineteen transitions in one log, nine
   * recoveries against ten failures, all about one workspace whose honest state was
   * "intermittent all day": every one of those was a legitimate transition and every one
   * of them was announced. So a fourth transition inside an hour swaps the two-sentence
   * incident for a single sentence about the pattern, and then this workspace is silent
   * on the phone until it holds one way for an hour. Nothing above the phone changes —
   * the log keeps every transition, the monitor keeps every event, and the inbox banner
   * goes on saying whatever is true this minute.
   */
  const sweepSync = async () => {
    if (!syncEnabled(cfg)) return;
    const now = Date.now();
    const due = (cfg.workspaces || []).filter(
      (w) => syncEnabled(cfg, w) && now - (syncedAt.get(w.name) ?? bootedAt) >= syncEveryMs(cfg, w)
    );
    if (!due.length) return;
    for (const w of due) syncedAt.set(w.name, now);

    // The ceiling each `bd dolt` call runs under, derived from that workspace's interval
    // rather than left at bd's own two minutes — which is the same two minutes as the
    // default interval, so a tick that burned it was still running when the next was due
    // and logged the `skipped` line below (bc-y3qk.2). This is the only place that has
    // both numbers, so it is the only place that can keep them apart. Workspaces are
    // grouped by ceiling because `sweep` takes one, and each group runs concurrently,
    // exactly as one `sweep` over all of them always did.
    const byCeiling = new Map();
    for (const w of due) {
      const ceiling = syncCeilingMs(cfg, w);
      byCeiling.set(ceiling, [...(byCeiling.get(ceiling) || []), w]);
    }
    const parts = await Promise.all(
      [...byCeiling].map(([ceiling, workspaces]) => app.syncer.sweep(workspaces, { ceiling }))
    );
    const out = {
      results: parts.flatMap((p) => p.results || []),
      changed: parts.flatMap((p) => p.changed || []),
      skipped: parts.flatMap((p) => p.skipped || []),
    };
    for (const name of out.skipped) console.log(`[sync] ${name}: still syncing from the last tick — skipped`);

    // Nothing is logged for a workspace that synced, or for one with no remote. The
    // whole list would be four lines every two minutes and the fifth — the one that
    // matters — would be the one that scrolls past.
    for (const o of out.changed) {
      // The log keeps every transition, including the ones the phone is spared. It is
      // the record — three separate passes over this bead reconstructed what the tracker
      // had been doing by counting these lines — and a record with the boring half
      // deleted is one that cannot be counted. What it gains instead is a note saying
      // the phone did not get this one, because "why was I not told" is the question a
      // damped transition invites.
      const damped = o.damped ? ' (flapping — not notified)' : '';
      const line = `[sync] ${o.workspace}: ${describeSync(o)}${damped}`;
      if (o.state === 'ok') console.log(`${line} (recovered)`);
      else console.error(line);
      // Its own event type so the monitor can colour it, and so a client keeping
      // channels apart does not have to guess from the text.
      app.bus.emit({
        type: 'sync',
        key: o.workspace,
        workspace: o.workspace,
        state: o.state,
        conflict: o.state === 'conflict',
        stuck: o.state === 'stuck',
        phase: o.phase || null,
        detail: describeSync(o),
      });
    }

    // A failure that has *become* a conflict — or become stuck — is worth saying a
    // second time even though it was already failing, because it has stopped being the
    // kind of problem that fixes itself and the first notification said it would retry.
    //
    // Exactly once per episode either way: `changed` is only true on the tick the state
    // word moves, and the word can only move into `stuck` once.
    //
    // And the third thing a tracker can be, which is neither — bc-y3qk.4. A workspace
    // that has broken and come back four times inside an hour gets one push saying so
    // and then none at all until it holds, because the alternative measured on the log
    // this was filed from is nineteen pushes about one workspace in one day, half of
    // them recoveries. `flapped` and `settled` are each true on exactly one tick, so
    // neither of these needs any state kept here.
    const flapping = out.changed.filter((o) => o.flapped);
    const broke = out.changed.filter(
      (o) =>
        !o.damped &&
        !o.flapped &&
        (o.transition === 'broke' || (o.transition === null && (o.state === 'conflict' || o.state === 'stuck')))
    );
    const recovered = out.changed.filter((o) => !o.damped && !o.flapped && o.transition === 'recovered');
    // Off `results` rather than `changed`, and that is not an oversight: settling is the
    // *absence* of a transition for an hour, so the tick it happens on is by definition
    // an ordinary one that changed nothing. Only a workspace that settled into a working
    // sync is announced — one that settles into a steady failure is already being said
    // by `broke` above, in words that fit it better.
    const settled = (out.results || []).filter((o) => o.settled && o.state === 'ok');
    // The phone's own card, on the one channel allowed to insist — and its other half.
    // A `stuck` event is a *state*, so the recovery is the same type with the same key
    // and `state: 'clear'`, which is what takes the card away. Nothing else in this
    // family is ever taken back, and nothing else needs to be.
    //
    // Flapping goes out *first* of the two that raise the card, and the order is the
    // whole reason it is written out rather than folded together: all three name the
    // same key, so on a tick where one workspace starts flapping and another goes stuck
    // the last one emitted is the one left on the screen — and of those two it has to be
    // the stuck one. Built from the outcomes rather than from `trouble()`, because the
    // tick a workspace is declared flapping on is as likely to be a *recovery* as a
    // failure, and on that tick it is not in `trouble()` at all.
    //
    // The same argument, one step further — bc-y3qk.11. `recovered` and `settled` are
    // just as capable of clobbering the card as `stuck` ever was: they are built from
    // this one workspace's own transition and know nothing about whether some *other*
    // workspace is still broken. So the clear does not get to fire off `recovered` and
    // `settled` directly — `syncCardVerdict` reads `trouble()` fresh, after the sweep,
    // and if it still names anyone the stuck card is what survives the tick, whatever
    // this workspace's own good news was.
    //
    // And the same argument once more, for the card `trouble()` cannot see — bc-y3qk.15.
    // A flapping workspace alternates through `ok`, so it is absent from `trouble()` on
    // every good tick it has, including — because the marks cross `FLAP_AFTER` whichever
    // way the transition went — the very tick the FLAPPING card is raised on. So the
    // syncer is asked a second question, off `all()` rather than `trouble()`, and read
    // after the sweep for the same reason: is that card still true of anybody? While it
    // is, an unrelated recovery does not get to take it away.
    if (flapping.length) {
      app.bus.emit(
        syncFlappingEvent(
          flapping.map((o) => ({ workspace: o.workspace, dir: o.dir || null, flaps: o.flaps, error: o.error || null }))
        )
      );
    }
    const trouble = app.syncer.trouble();
    // Every workspace the flapping card is still true of, not just the ones that crossed
    // on this tick: a workspace stays flapping until its marks age out, and the one that
    // settles is out of this list by the time it reaches `clearing` below.
    const stillFlapping = app.syncer.all().filter((o) => o.flapping);
    const clearing = [...recovered, ...settled];
    const verdict = syncCardVerdict({ broke, clearing, trouble, flapping: stillFlapping });
    if (verdict === 'stuck') app.bus.emit(syncStuckEvent(trouble));
    else if (verdict === 'clear') app.bus.emit(syncClearEvent(clearing));
    for (const o of flapping) {
      console.error(`[sync] ${o.workspace}: flapping — ${o.flaps} transitions in the last hour, and quiet from here until it holds`);
    }
    for (const o of settled) console.log(`[sync] ${o.workspace}: has held for an hour — no longer flapping`);
  };

  /**
   * What this install publishes about itself, on a clock of its own — see
   * lib/publishsweep.js.
   *
   * The whole of bc-3muu was built as leaves with tests and no caller, so on a running
   * install `refs/beadcause/publications` did not exist and every acceptance criterion
   * beginning "every deployment publishes…" was satisfied by a function nobody called
   * (bc-keqy). This is the call.
   *
   * **On an install with the management system off this costs one `git cat-file` that
   * finds nothing.** `whenOn` in lib/management.js is the door and the sweep's whole body
   * is behind it, so an install that has never enabled the layer gets no repository, no
   * identity and no ref out of this — and `test/publishsweep.mjs` asserts the config
   * directory afterwards rather than trusting the sentence.
   *
   * `sweep` swallows every failure into an outcome of its own, including a service that
   * accepts a connection and then never speaks, so what reaches this catch is a bug in
   * this file rather than a compliance layer having a bad day — which is exactly the bar
   * `sweepFailed` is for. The interval lives inside the publisher, not here, because it
   * is the thing that also knows when it last ran.
   *
   * Quiet when there is nothing to do, and there is nothing to do on most sweeps by
   * design: a governed ref that has not moved is republished once a day, not once an
   * hour. A line per hour saying "nothing changed" is the line that trains you past the
   * one that says the chain stopped growing.
   */
  const sweepPublications = async () => {
    const out = await app.publisher?.sweep({ cfg, now: Date.now() });
    if (!out || out.verdict === 'quiet' || out.verdict === 'off') return;
    const line = `[publish] ${describePublication(out)}`;
    if (out.verdict === 'failed' || out.divergent) console.error(line);
    else console.log(line);
    // Each one separately, because they are each a record that is not being published and
    // a reader has to be able to tell which. Folded into the line above they would be a
    // clause nobody reads at the end of a sentence about a success.
    for (const s of out.skipped || []) console.error(`[publish] not published: ${s}`);
  };

  /**
   * What JIRA says is assigned to you, on a clock of its own — see lib/jirapoll.js.
   *
   * Left at zero rather than stamped at boot, which is the opposite of `syncedAt` above
   * and of `sweptReleasesAt` below, and the difference is what the first sweep costs. A
   * sync takes Dolt's write lock and a release sweep is a `gh` call per checkout; this is
   * one HTTP GET per workspace that has JIRA switched on — none at all on a machine that
   * has not configured it — and it happens in the slow half of the cycle, after the poll
   * the router is actually waiting on. Against that, a daemon that came up a minute ago
   * and is drawing an empty JIRA section is indistinguishable from one whose tickets have
   * all been closed, which is the state this whole epic exists to keep off the screen.
   *
   * `sweep` swallows every failure into a record of its own, so what reaches the cycle's
   * catch is a bug rather than a JIRA — the bar `sweepFailed` is for.
   */
  let jiraSweptAt = 0;

  const sweepJira = async () => {
    const every = jiraEveryMs(cfg);
    if (Date.now() - jiraSweptAt < every) return;
    jiraSweptAt = Date.now();

    // Optional for the same reason `app.advocates?.tick()` is: a poller can be started
    // over a hand-built app in a test, and a cycle that threw a TypeError at one would
    // file a crash bead about a fixture.
    const out = (await app.jira?.sweep(cfg, cfg.workspaces)) || { skipped: [], changed: [] };
    for (const name of out.skipped) console.log(`[jira] ${name}: still reading from the last tick — skipped`);

    // Only the workspaces whose answer actually moved, and this is not tidiness: a phone
    // parks on /api/poll until the event log advances (lib/events.js), so a ticket that
    // arrives without an event is one nobody is told about until something *else* happens
    // to move — on a quiet evening, hours. And the converse is why it is filtered: an
    // event per workspace per minute would wake every parked client every minute, and
    // each wake sweeps `bd` across every workspace to rebuild the inbox.
    for (const o of out.changed || []) {
      const detail = o.state === 'failed' ? o.error : `${o.tickets.length} assigned in JIRA`;
      console.log(`[jira] ${o.workspace}: ${detail}`);
      app.bus.emit({ type: 'jira', key: o.workspace, workspace: o.workspace, state: o.state, count: o.tickets.length, detail });
    }

    /**
     * And the bead each arriving ticket gets — one P1 epic, held, exactly once. See
     * lib/jiraepic.js.
     *
     * Here rather than on a clock of its own: what it acts on is the answer that read
     * just produced, and a second timer would only mean filing against a list that is up
     * to a minute older than the one on the screen. It is handed `out.results` rather than
     * `out.changed`, and the difference is a create that failed — a Dolt lock, a title bd
     * refused — which leaves the ticket set unmoved and so would never be retried at all.
     * The cheap path is inside the filer, not here: a tick whose every ticket already has
     * a bead makes no `bd` call of any kind.
     *
     * **No bus event.** Nothing on `/api/poll` changes when an epic is filed — a held bead
     * is out of every queue and every count, and the ticket rows are the poller's — so an
     * event here would wake every parked phone to redraw an identical inbox. What *is*
     * dropped is the endorsement queue's fifteen-second cache, because that screen is the
     * one place the new epic appears and it is fetched on its own.
     *
     * The same sweep is what follows a **rewritten JIRA summary** onto the epic's title
     * (bc-yc16), and it is handled here on both counts for the same reasons: no event,
     * because the row the phone is drawing already carries JIRA's own summary and redrew
     * when the poller saw it move, and the queue cache dropped, because the *bead's* title
     * is what that screen shows and it would otherwise answer with the old one.
     */
    // `liveResults` is the other half of cancel, and it is the half that makes it stick:
    // a ticket you cancelled is taken out of the list *before* the filer sees it, so no
    // epic is raised for it on this tick, on the next one, or after a restart. Filtering
    // only the rows on the screen would leave a cancel that hid a ticket while quietly
    // filing it a fresh bead every time the daemon came up. See lib/jiracancel.js.
    const live = liveResults(out.results);
    const epics = (await app.jiraEpics?.sweep(cfg, cfg.workspaces, live)) || {
      filed: [],
      failed: [],
      renamed: [],
    };
    for (const e of epics.filed) {
      const how = e.adopted ? `adopted ${e.id} (${e.adopted})` : `filed ${e.id}`;
      console.log(`[jira] ${e.workspace}: ${e.key} — ${how} as its epic`);
    }
    // A rename is logged in full, both halves of it, because it is the one write in this
    // sweep that changed something a person had already read — and the log is where you
    // look when a bead you remembered by name is not where you left it.
    for (const e of epics.renamed || []) {
      console.log(
        `[jira] ${e.workspace}: ${e.key} — ${e.id} renamed to follow the ticket: ` +
          `"${e.renamed.from}" → "${e.renamed.to}"`
      );
    }
    for (const e of epics.failed) console.error(`[jira] ${e.workspace || ''}: no epic for ${e.key} — ${e.error}`);
    // The endorsement queue for a rename as well as for a filing, and for the same
    // fifteen seconds: that screen is drawing the epic's title, and a queue that answers
    // out of its cache would be the one place in the app still showing the old one.
    if (epics.filed.length || epics.renamed?.length) forgetQueue();

    /**
     * And the epics whose ticket has been **resolved** out from under them — see
     * lib/jiraresolved.js.
     *
     * `out.results` and emphatically not `live`, which is the one wiring decision here
     * that could be got wrong quietly. `liveResults` takes the *cancelled* tickets out of
     * the list, and a ticket missing from this list is exactly what this sweep reads as
     * vanished — so handing it the filtered one would make every cancelled ticket look
     * resolved, buy a JIRA GET for each, and act on an epic the cancel already closed. It
     * skips cancelled keys itself, from the record, for the same reason it skips a
     * workspace whose read failed: a ticket that is *hidden* is not a ticket that is gone.
     *
     * The filer is handed in rather than re-derived because its map is the only thing
     * that knows which epic a vanished ticket had — nothing else in the daemon holds a
     * ref for a ticket the poller is no longer answering with. The settings resolver is
     * the poller's, so the by-key read reuses the ten-minute `bd config get` memo instead
     * of buying three spawns of its own.
     *
     * **No bus event, and the queue cache dropped only on a close** — the same shape as
     * the filing above, for the same two reasons. A held epic is out of every queue and
     * every count, so closing one changes nothing a phone is drawing and an event would
     * wake every parked client to redraw an identical inbox. The endorsement queue is the
     * one screen it does change, because that is where a held bead appears, and its
     * fifteen-second cache would otherwise go on offering approve on a bead that is
     * closed. A *comment* on an endorsed epic changes neither, so it drops nothing.
     */
    const resolved = (await app.jiraResolved?.sweep(cfg, cfg.workspaces, out.results, {
      filer: app.jiraEpics,
      settings: (workspace) => app.jira.settings(cfg, workspace),
    })) || { closed: [], commented: [], restored: [], failed: [] };
    for (const r of resolved.closed) {
      console.log(`[jira] ${r.workspace}: ${r.key} resolved in JIRA as ${r.resolution} — closed its epic ${r.bead}`);
    }
    // Logged as loudly as a close, because it is the case where beadcause looked at work
    // somebody had endorsed and deliberately did nothing: the log is where you find out
    // that it noticed at all.
    for (const r of resolved.commented) {
      console.log(
        `[jira] ${r.workspace}: ${r.key} resolved in JIRA as ${r.resolution} — ${r.bead} is endorsed, so it is ` +
          'left alone and told'
      );
    }
    for (const r of resolved.restored) console.log(`[jira] ${r.workspace}: ${r.key} is unresolved again — reopened ${r.bead}`);
    for (const r of resolved.failed) console.error(`[jira] ${r.workspace || ''}: could not check ${r.key || 'a vanished ticket'} — ${r.error}`);
    if (resolved.closed.length || resolved.restored.length) forgetQueue();

    /**
     * And the children under each epic — see lib/jiraingest.js.
     *
     * The join is made here rather than inside either module, because both halves of it
     * live somewhere else and each is the authority on its own half: lib/jirapoll.js
     * holds the tickets, and lib/jiraepic.js holds every ticket's epic id in a map it
     * rebuilt against the tracker. Asking the ingester to work either of those out for
     * itself would be a third guess at how the other two remember things.
     *
     * `out.results` rather than `epics.filed`, and the difference matters more here than
     * it does one line up: `filed` is only what *this tick* created or adopted, so a
     * daemon that restarted an hour after the epics were filed would never ingest any of
     * them. Every ticket whose epic is known is offered on every tick; the ingester's own
     * state is what makes that free after the first one.
     *
     * **No bus event here.** Starting to read changes nothing a phone is showing that the
     * poller's own `changed` event has not already woken it for, and the answer arrives
     * minutes later through `onSettled`.
     */
    // `live` and not `out.results`, for the reason the filer is handed it one line up: a
    // cancelled ticket's epic is still in the filer's map — nothing forgets it — so
    // ingesting off the unfiltered list would set an agent reading a ticket you turned
    // down and write its children under a bead that was closed with it.
    const pending = [];
    for (const r of live || []) {
      if (r?.state !== 'ok' || !r.tickets?.length) continue;
      const workspace = cfg.workspaces.find((w) => w.name === r.workspace);
      if (!workspace) continue;
      const known = app.jiraEpics?.knownFor(r.workspace) || new Map();
      for (const ticket of r.tickets) {
        const epic = known.get(jiraRefFor(ticket.key));
        if (epic) pending.push({ workspace, ticket, epic });
      }
    }
    if (pending.length) await app.jiraIngest?.sweep(cfg, pending);
  };

  /**
   * Every configured workspace's main checkout, fast-forwarded where safe — see
   * lib/checkoutfresh.js. On a clock of its own for the same reason `sweepJira` is:
   * this is `git fetch` per eligible workspace, network-bound and unrelated to the
   * tracker, so nothing waiting on `bd` should sit behind it.
   *
   * Left at zero rather than stamped at boot, matching `jiraSweptAt` above and for the
   * same reason: a checkout that has drifted since the last restart should not wait a
   * further `checkoutRefreshMinutes` to be noticed.
   */
  let checkoutsSweptAt = 0;

  const sweepCheckouts = async () => {
    const every = checkoutRefreshEveryMs(cfg);
    if (Date.now() - checkoutsSweptAt < every) return;
    checkoutsSweptAt = Date.now();

    const results = freshenAllCheckouts(cfg, cfg.workspaces);
    for (const r of results) {
      if (r.skipped) continue;
      if (r.changed) console.log(`[checkout] ${r.workspace}: fast-forwarded ${r.branch} ${r.from.slice(0, 8)} → ${r.to.slice(0, 8)}`);
    }
  };

  /**
   * The release queue, on a clock of its own — and a much slower one.
   *
   * Everything else in this cycle reads a tracker or a directory. This one may reach
   * GitHub: `collectBoard` is a `gh pr list` per repo whenever its 25-second cache has
   * gone cold, and at the poll's own 30 seconds that would be a few thousand calls a
   * day to answer a question — "did anything merge?" — whose answer keeps for minutes.
   * So it runs every `release.seconds` (five, by default), and a phone reading /prs in
   * between makes the next one free: the board is the same cache either way.
   *
   * It is last in the cycle and it swallows its own failures, like the two sweeps above.
   * A `gh` that cannot reach the network, a tracker mid-write, an unreadable ledger:
   * each of those is a tick that filed nothing, and none of them is a reason for the
   * questions this poll exists to push to be a minute late.
   */
  /**
   * Stamped at boot rather than left at zero, so the **first** sweep is one interval
   * away and not in the first cycle.
   *
   * Deliberately the opposite of `settleDeploys` above, which runs at process start
   * precisely because process start is where it matters — the ordinary way a beadcause
   * deploy ends is by killing the daemon that asked for it, and the record it left is
   * unread until something comes back and reads it. Nothing here is like that: "did
   * anything merge?" is exactly as true five minutes from now, and asking it in the
   * first cycle puts a `gh auth status` and a `gh pr list` per repo — network, both of
   * them — between a daemon coming up and the poll it came up to run. The router waits
   * on that (bin/router.js), so it is not only slower, it is a slower *bring-up*.
   */
  let sweptReleasesAt = Date.now();

  /**
   * What the release queue calls when a settle window closes — the same deploy the Ship
   * button runs, with nobody pressing it.
   *
   * Deliberately the *same* call as `POST /api/release/ship`: `startDeploy`, with the
   * queue named in its reason and the oldest merge's bead on the record. So a deploy
   * nobody asked for is indistinguishable afterwards from one that was tapped, every
   * screen that already draws deploys draws this one, and the notification when it
   * settles is `settleDeploys` above through the space's own push — which means a failed
   * auto-ship reaches Adam exactly the way a failed tapped one does, with nothing new to
   * learn to notice.
   *
   * Two refusals, and both throw so lib/release.js records the attempt and does not retry:
   *
   * - **An observer never deploys.** `OBSERVING` means this daemon is watching another
   *   Mac's work, and deploying here would ship its merges into this build.
   * - **One deploy at a time**, which is `startDeploy`'s own rule; it is checked here only
   *   so the refusal can say which deploy is in the way.
   */
  const autoShip = async (ws, queue, { key = '', pin = null, card = null } = {}) => {
    if (OBSERVING) throw new Error(OBSERVING_NOTE);
    // The repo's key, not the tracker's name: lib/release.js hands it over because the queue
    // it just decided to ship belongs to one checkout of possibly forty in that workspace.
    const which = key || ws.name;
    const already = runningFor(which);
    if (already) throw new Error(`a deploy of ${which} is already running (${already.id})`);
    // This daemon's own checkout when no workspace of its serves that repo (bc-obucr.25):
    // `deployFor` cannot find it through the workspaces, so it is handed where it is.
    const useCfg = card?.own ? ownDeployCfg(cfg, { key: card.key, dir: card.dir, base: card.base }) || cfg : cfg;
    return beginDeploy(app.bus, useCfg, which, {
      bead: queue.prs[queue.prs.length - 1]?.bead || null,
      reason: shipReason(queue),
      // The commit the settle window closed on, not the branch. A tapped Ship deliberately
      // passes none — pressing the button means whatever is owed *now* — but nobody is
      // standing here to mean that, and the batch this is for was decided a moment ago.
      pin,
    });
  };

  /**
   * How long the release sweep waits between runs — two cadences, and which one is in
   * force is a question about the ledger rather than about the clock.
   *
   * The settle window is only ever *looked at* when this sweep runs, so its resolution is
   * this interval and nothing finer: a one-minute window on a five-minute sweep is a
   * five-minute window that reports a different number, and an arrival could never be
   * seen to push a deadline out at all. See `SETTLE_SECONDS` in lib/release.js.
   *
   * So while a workspace is armed — which is a few minutes an hour, bounded by the cap —
   * it runs on `release.armedSeconds`, and the rest of the time on `release.seconds` as
   * it always has. That is the whole of the answer to why the slow one is slow
   * (lib/config.js: a `gh pr list` per repo when nobody has looked at the board
   * recently): the expensive cadence is paid for only during the window it is for.
   *
   * The ledger read is why this is not simply a variable — it is a small JSON file this
   * process usually wrote itself, and the alternative is the sweep keeping its own copy
   * of what is armed, which is state that can disagree with the file that decides.
   */
  const slowEvery = () => Math.max(60, Number(cfg.release?.seconds) || 300) * 1000;

  const sweepEvery = () => {
    const slow = slowEvery();
    if (!anyArmed(loadLedger() || {})) return slow;
    // Never slower than the ordinary cadence, and never faster than the tick that calls
    // this — a sweep asked for more often than the cycle runs is just the cycle.
    return Math.min(slow, Math.max(15, Number(cfg.release?.armedSeconds) || 30) * 1000);
  };

  /**
   * What the sweep says about *itself* — see `sweepVoice` in lib/release.js, where the
   * three lines it can produce are argued for. Held out here rather than inside
   * `sweepRelease` because it is the only state in this cycle that spans sweeps.
   */
  const releaseVoice = sweepVoice();

  const sweepRelease = async () => {
    const every = sweepEvery();
    if (Date.now() - sweptReleasesAt < every) return;
    sweptReleasesAt = Date.now();
    const board = await collectBoard(app.bd, cfg);
    if (board.unavailable) {
      // This used to be a bare `return`, and bc-68ou.8 is what it cost: a board that
      // would not collect for three hours is three hours in which no merge deploys
      // itself, and the log said exactly what a quiet morning says. On stderr because
      // it is the reason a thing that was expected to happen did not.
      for (const line of releaseVoice.skipped(board.unavailable)) console.error(`[release] ${line}`);
      return;
    }
    const out = await sweepReleases(app.bd, cfg, board, {
      owner: ownerName(cfg),
      deploys: listDeploys({ limit: 200 }),
      ship: autoShip,
      // What the sweep asks when a ship bead names a pull request the board is not
      // carrying — the board is trimmed to twelve settled rows per repo for a screen, and
      // before bc-xl7n.108 that trim decided which ship beads could ever close. Injected
      // rather than imported because lib/prboard.js imports lib/release.js, and passed
      // only here: no test asks GitHub about anything by accident.
      lookup: offBoardRows,
      // The router in front of this backend — bc-lca3m.9. A build the router condemned at
      // startup leaves this process serving the one before it, looking healthy; the sweep
      // retries the swap once per such build and then files a card naming it. Minutes for
      // the swap because it is a whole spawn and health check, as `standOnGreen` gives one.
      router: {
        state: () => askRouter(cfg, '/internal/router/state'),
        swap: () => askRouter(cfg, '/internal/router/swap', { method: 'POST', timeout: 5 * 60 * 1000 }),
        workspace: ownWorkspace(cfg),
      },
    });
    // Before the outcome lines below, because it is the frame they are read in: six beads
    // filed at once after a three-hour gap is a catch-up, and six filed on the ordinary
    // cadence is a busy morning, and nothing in the lines themselves tells those apart.
    // `slowEvery()` and not `every`: while a settle window is armed the sweep runs every
    // thirty seconds, and measuring a gap that was accrued on the ordinary cadence
    // against the fast one would call every arming late.
    for (const line of releaseVoice.ran({ since: out.since, every: slowEvery() })) console.log(`[release] ${line}`);
    for (const w of out.watermarked) {
      console.log(
        `[release] ${w.where || w.workspace}: watching from now — ${w.merged} pull request${w.merged === 1 ? '' : 's'} already merged, none filed`
      );
    }
    // `under <root>` where the pull request named a bead with a root over it, and nothing
    // where it did not — the one thing about a filed ship bead you cannot read off the
    // bead's own title, and the thing bc-arj0.5 changed.
    for (const f of out.filed) {
      console.log(
        `[release] ${f.where || f.workspace}: filed ${f.bead}${f.parent ? ` under ${f.parent}` : ''} for #${f.number} — merged, not live`
      );
    }
    for (const c of out.closed) {
      console.log(
        `[release] ${c.where || c.workspace}: closed ${c.bead} — #${c.number} is live${
          c.offBoard ? ', found by walking the open ship beads rather than the board' : ''
        }`
      );
    }
    // The work bead, not the ship bead — the line that says a merge going live is now a
    // fact on the bead somebody wrote the code for, and `bd list --label shipped` will
    // say so tomorrow when this has scrolled past.
    for (const m of out.marked) {
      console.log(
        `[release] ${m.where || m.workspace}: #${m.number} is live — labelled ${m.beads.join(', ')} \`shipped\``
      );
    }
    for (const a of out.armed) {
      console.log(
        `[release] ${a.where || a.workspace}: auto-ship armed for #${a.numbers.join(', #')} — one deploy when the settle window closes`
      );
    }
    // The window moving is worth a line of its own: a deploy that was a minute away and
    // is now a minute away again looks, from outside, exactly like a deploy that is late.
    for (const e of out.extended) {
      console.log(
        `[release] ${e.where || e.workspace}: settle window extended by #${e.numbers.join(', #')} — ` +
          `deploying when the merges stop, and no later than ${new Date(e.until).toLocaleTimeString()}`
      );
    }
    for (const s of out.shipped) {
      console.log(
        `[release] ${s.where || s.workspace}: auto-shipping ${s.count} merged pull request${s.count === 1 ? '' : 's'}${
          // The commit, short, because the question after a surprising deploy is which
          // tree went out — and the answer is no longer "whatever was there when it ran".
          s.pin ? ` at ${s.pin.slice(0, 8)}` : ''
        } — ${s.deploy || 'no record'} (${
          // Which clock ran out. A batch that left at the ceiling was still being merged
          // into when it went, so the merges that follow it are expected rather than a
          // sign that something was dropped.
          s.capped ? `still merging at the ${Math.round(s.waited / 60000)}-minute cap; ${s.why}` : s.why
        })`
      );
    }
    // Stderr while it is still true, because it is the one line that says the build
    // everybody thinks shipped is not the one running.
    if (out.poison) {
      const p = out.poison;
      if (p.cleared) console.log(`[release] build ${p.build} is no longer poisoned${p.bead ? ` — closed ${p.bead}` : ''}`);
      else if (p.ok) console.log(`[release] build ${p.build} was poisoned; retried the swap once and it came up`);
      else {
        console.error(
          `[release] build ${p.build} is poisoned and ${p.serving} is still serving${p.retried ? ' — retried once and it failed again' : ''}${
            p.error ? ` (${p.error})` : ''
          }${p.bead ? `; ${p.bead} says so` : ''}`
        );
      }
    }
    for (const s of out.skipped) console.log(`[release] ${s}`);
    if (out.error) console.error(`[release] ${out.error}`);
  };

  /**
   * The release agent's pick-up — an endorsed promotion bead, carried with the driver its repo
   * declares, where the workspace has said `autoShip`. All of the logic is lib/promotesweep.js;
   * this only gives it the daemon's own `bd`, config, log and bus.
   *
   * The same cadence and the same boot stamp as `sweepRelease` above, for the same reasons: it
   * is a `bd list` per workspace, and a beadcause deploy that killed the previous daemon
   * mid-carry is better recovered a few minutes into the new one than in front of its first
   * poll. `sweep()` returns as soon as it has *started* a carry — a deploy takes minutes and
   * the cycle has other sweeps to run — so what reaches the catch in the cycle is the sweep's
   * own bookkeeping, and everything that went wrong in a carry is on the bead.
   */
  let sweptPromotionsAt = Date.now();
  const promotions = createPromotionSweep({
    tracker: app.bd,
    cfg,
    observing: () => OBSERVING,
    log: (line) => console.log(`[promote] ${line}`),
    emit: (event) => app.bus.emit(event),
  });
  const sweepPromotions = async () => {
    if (Date.now() - sweptPromotionsAt < slowEvery()) return;
    sweptPromotionsAt = Date.now();
    await promotions.sweep();
  };

  /**
   * The cheap half of the cycle — see lib/detect.js.
   *
   * One ~150-byte read per workspace, answering *did anything write to this tracker?*
   * without spawning anything. It is what lets the sweep below run on a five-second
   * clock without the sweep's cost running on one.
   */
  const detector = createChangeDetector();

  /** How long a full cycle's worth of sweeps waits between runs — the old clock. */
  const cycleMs = Math.max(5, cfg.pollSeconds || 30) * 1000;

  /**
   * When the inbox was last swept, and when the slow sweeps last ran.
   *
   * **Two clocks and not one**, because they now run at different rates and a shared
   * timestamp would couple them: a tracker write at t+5 would move the questions sweep
   * *and* push the advocate tick, the release queue and the tracker sync five seconds
   * further out, so a busy afternoon would starve the very sweeps that are supposed to
   * be on a fixed budget. Zero rather than `Date.now()` so the first beat — the
   * `beat()` called directly below the interval — does everything, exactly as it
   * always has.
   */
  let sweptAt = 0;
  let cycledAt = 0;

  /**
   * Whether a beat is still running, and how many beats have been dropped on the floor
   * because of it.
   *
   * `setInterval` does not await an async callback: at thirty seconds this was a
   * theoretical overlap, and at five it is an ordinary Tuesday — `bd list` over 500
   * beads has been measured at 28 seconds under the load twenty agent sessions and a
   * full `npm test` put on this laptop. Without this, a slow sweep would have a second
   * sweep started on top of it every five seconds until the machine gave up, each one
   * queueing behind the same Dolt lock that made the first one slow.
   *
   * The skipped beats are counted and reported once, when the long beat finally ends,
   * rather than logged as they happen: the interesting fact is "that cycle ran long",
   * and one line saying so beats five saying nothing.
   */
  let running = false;
  let skipped = 0;

  /**
   * Whether a warm pass is out, and why the pass is not awaited by the beat.
   *
   * `warmKeys` reads the same trackers the sweeps above do, and on a cold key it reads
   * them *fully* — the console's four `bd` calls per workspace, the endorsement queue's
   * forty `bd show`s. Awaiting that inside `cycle` would put it in front of the next
   * beat's `tick`, because `beat` refuses to overlap itself, and `tick` is the thing
   * that puts a question on a phone. A screen nobody is looking at must never be able
   * to delay one somebody is waiting on, so the pass runs beside the cycle rather than
   * inside it.
   *
   * Which leaves two things this has to do that an `await` would have done for free.
   * The guard is the first: without it a pass that takes longer than a beat would have
   * a second pass started on top of it every five seconds, each queueing behind the
   * same Dolt lock — the identical failure `running` exists to stop one level up. The
   * `catch` is the second, and it is not tidiness: an unhandled rejection out of a
   * detached promise kills the daemon, and `warming` would be left true, which is how a
   * warmer silently stops warming for the life of the process.
   *
   * The log line only ever appears when something was actually filled. A warmer that
   * announced each quiet pass would be the noisiest line in the log and the least
   * informative — the interesting fact is that a key *was* cold, not that none were.
   */
  let warming = false;

  const warmSweep = (moved, now) => {
    if (warming || typeof app.warmKeys !== 'function') return;
    warming = true;
    Promise.resolve()
      .then(() => app.warmKeys({ moved, floorMs: cycleMs, now }))
      .then((filled) => {
        if (filled?.length) console.log(`[warm] filled ${filled.join(', ')}`);
      })
      .catch((err) => {
        console.error('[warm] pass failed:', err.message);
        sweepFailed('the cache warmer', err);
      })
      .finally(() => {
        warming = false;
      });
  };

  const cycle = async () => {
    const now = Date.now();

    // Sampled before anything else and on every beat, so the baseline is always from
    // *before* the sweep that is about to read bd. A write landing mid-sweep is then
    // seen on the next beat rather than missed — the safe direction, and the reason
    // this is not folded into the `if` below.
    const moved = detector.moved(cfg.workspaces);

    // The backstop is what covers everything the manifest cannot see: a workspace with
    // no embedded Dolt, a card set aside whose gate has cleared, an `activity` file the
    // phone rewrote. It is the old cadence exactly, so the worst this whole mechanism
    // can do is nothing.
    if (moved.length || now - sweptAt >= cycleMs) {
      if (moved.length) console.log(`[beadcause] ${moved.join(', ')} changed — sweeping now`);
      sweptAt = now;
      await tick();
      // And the same beat fills the keys behind the screens that notification sends
      // somebody to — bc-1kwl.4. Not awaited, deliberately: see `warmSweep`.
      //
      // Inside this branch rather than on every beat, which is a cost decision and not
      // a tidiness one. The fast clock beats every five seconds and almost always finds
      // nothing; a warm pass on each of those would still be reading `state.json` off
      // the disk to work out which workspaces the endorsement queue's key is scoped to,
      // six times a minute, to peek a key that is already filled. Here it runs when a
      // tracker moved or when the backstop came round, which is exactly the cadence the
      // gate is written against — and the first beat of a daemon is one of them, so a
      // restart still warms without waiting to be asked.
      warmSweep(moved, now);
    }

    // Everything below is on the slow clock. None of it is what a phone is waiting on:
    // the advocate tick opens sessions, the release queue asks GitHub, the sync takes
    // Dolt's write lock. Running any of them six times as often would be spending the
    // whole of the budget this bead exists to protect.
    if (now - cycledAt < cycleMs) return;
    cycledAt = now;

    try {
      // Before the advocates and after the pushes, for the same reason the advocates
      // are where they are: this reads a directory and may send one notification, and
      // nothing about it should be able to delay a question reaching the phone.
      await settleDeploys();
    } catch (err) {
      console.error('[deploy] sweep failed:', err.message);
      sweepFailed('the deploy sweep', err);
    }
    try {
      await retryOwedCloses();
    } catch (err) {
      console.error('[pr] owed-close sweep failed:', err.message);
      sweepFailed('the owed-close sweep', err);
    }
    try {
      // Before the tick, so an epic whose `Adopts:` list has just become edges dispatches
      // as an epic with children on this beat rather than the next — see `sweepAdopts`.
      await sweepAdopts();
    } catch (err) {
      console.error('[adopts] sweep failed:', err.message);
      sweepFailed('the adoption sweep', err);
    }
    try {
      // Reads the graph `sweepAdopts` just refreshed if it wrote — see `sweepDupes`.
      await sweepDupes();
    } catch (err) {
      console.error('[dupes] sweep failed:', err.message);
      sweepFailed('the duplicate sweep', err);
    }
    // The merge queue used to be awaited here, just before the advocate tick — bc-r941.3
    // put it there so the tick's survey would not see a bead whose pull request had just
    // landed as work still waiting. It now runs on a clock per workspace beside this
    // cycle (`mergeQueueBeat`, bc-7vvgj), because sixteen minutes of advocate tick in
    // front of it made a thirty-second queue a twenty-minute one. That ordering bought
    // less than it said: a delivered bead is claimed until its merge closes it, so it is
    // not in `bd ready` either side of the merge, and the one window where it could be —
    // the work bead's close refused after the merge-bead's went through — is the ledger
    // `withoutOwed` in lib/advocate.js reads on every survey, written the moment it fails.
    try {
      await app.advocates?.tick();
    } catch (err) {
      console.error('[advocate] tick failed:', err.message);
      sweepFailed('the advocate tick', err);
    }
    try {
      // After the tick, because the tick is what finds out about a merge on github.com
      // and records one of these. `sweepMerged` swallows every failure a sweep can have
      // into an outcome of its own, so what reaches this catch is a bug by construction
      // — the bar `sweepFailed` is for.
      await sweepMerges();
    } catch (err) {
      console.error('[prsweep] sweep failed:', err.message);
      sweepFailed('the conflict sweep', err);
    }
    // The release sweep and the promotion sweep behind it are not here any more either —
    // see `releaseBeat`, bc-7vvgj. Inside the cycle, `release.seconds: 300` was measured
    // as 22 and 69 minutes on 2026-11-07, which is a settle window of sixty seconds that
    // nothing looked at for an hour.
    try {
      // Late in the slow half, because nothing waits on it: an epic that finished is
      // exactly as finished a minute from now, and this is the one sweep here whose
      // whole output is a sound. It reads a cache rather than the tracker, so the
      // position costs nothing either way — see `sweepEpicsDone`.
      await sweepEpicsDone();
    } catch (err) {
      console.error('[epic] sweep failed:', err.message);
      sweepFailed('the epic-done sweep', err);
    }
    try {
      // Immediately after the epic sweep, because it is the same event read the other way
      // round and it reads the same cached graph — see `sweepStranded`. Late in the slow
      // half for the same reason as its neighbour: nothing waits on it, and a bead that
      // went unworkable is exactly as unworkable a minute from now.
      await sweepStranded();
    } catch (err) {
      console.error('[stranded] sweep failed:', err.message);
      sweepFailed('the stranded-bead sweep', err);
    }
    try {
      // Beside `sweepEpicsDone` and for the same reason — it reads the same cache and
      // nothing waits on it, so the position costs nothing either way.
      await sweepOrphanCensus();
    } catch (err) {
      console.error('[census] sweep failed:', err.message);
      sweepFailed('the orphan-census sweep', err);
    }
    try {
      // After the tick, because the tick is what rebuilt the snapshot this reads to find
      // out which beads a live window is holding — see `sweepClaims`.
      await sweepClaims();
    } catch (err) {
      console.error('[claims] stale-claim sweep failed:', err.message);
      sweepFailed('the stale-claim sweep', err);
    }
    try {
      // Anywhere in the slow half would do — nothing waits on it and it usually does
      // nothing at all. Here rather than first, because a disposal is the one sweep whose
      // work is *deleting*, and it should never be what a beat spends its first second on
      // when a question is waiting behind it.
      await sweepAgentLogs();
    } catch (err) {
      console.error('[agentlog] disposal sweep failed:', err.message);
      sweepFailed('the agent-log disposal sweep', err);
    }
    try {
      // Beside the other disposals and for their reason — nothing waits on it, it usually
      // does nothing at all, and its work is deleting. See `sweepAllCandidates`.
      await sweepAllCandidates();
    } catch (err) {
      console.error('[candidate] sweep failed:', err.message);
      sweepFailed('the candidate sweep', err);
    }
    // Beside the other disposal and for its reason — nothing waits on it and it usually
    // does nothing at all — but **not awaited**, which the one above is. Its work is a
    // `ps` and up to two thousand recursive removals, so a pass can run for tens of
    // seconds; awaited, that is tens of seconds in front of the next beat's `tick`, and
    // `tick` is the thing that puts a question on a phone. That is not a theory either:
    // awaiting it was what took `test/filter.mjs` red. It carries its own overlap guard
    // and its own `catch` for the same two reasons `warmSweep` does — a second pass
    // started on top of a slow one, and an unhandled rejection out of a detached promise
    // killing the daemon.
    sweepStrays();
    try {
      /**
       * bc-dgx7.7's backstop. `auditor.noteArchive` only ever fires from the advocate's
       * archive loop, which is the one thing that knows which checkout a session just
       * landed in — a checkout that finishes its sessions and then goes quiet gets no
       * further look, because nothing else in the daemon ends a session in it. This is
       * that other look: every checkout of every workspace, asked whether its oldest
       * unread archive is old enough to run anyway.
       *
       * Not awaited past the dispatch, and not because it might throw — it never does — but
       * because a run that actually starts can take up to fifteen minutes, and this runs in
       * the same slow half as the advocate tick and the merge queue. `sweepStale` returns
       * as soon as it has fired whichever checkout's `audit()` call reaches the `running`
       * latch first; every other checkout's call resolves to a cheap refusal behind it. The
       * `try` here is for `sweepStale` itself, not for what it starts — a malformed
       * `cfg.workspaces` throwing synchronously is the only way this catch is ever reached.
       */
      app.auditor?.sweepStale?.();
    } catch (err) {
      console.error('[audit] sweep failed:', err.message);
      sweepFailed('the session audit sweep', err);
    }
    try {
      /**
       * bc-u1ltu.5. Weekly per checkout, and not awaited past the dispatch for the reason the
       * audit sweep above is not: a run that starts is a `claude -p`. `curate` never rejects,
       * so what reaches this catch is the sweep's own loop failing.
       */
      app.curator?.sweep?.();
    } catch (err) {
      console.error('[curate] sweep failed:', err.message);
      sweepFailed('the memory curator sweep', err);
    }
    // Every self-clocked sweep in lib/detachedsweeps.js — outcomes, the skill-call push,
    // the incident follow-ups, the learning-store sync — each kicked and not awaited, each
    // with its own catch and its own `sweepFailed` label. Add a new one there, not here.
    kickDetachedSweeps(app, sweepFailed);
    try {
      // After the sweeps that decide what is on the phone and before the sync that takes
      // the write lock: this is network-bound and nothing else in the cycle waits on it,
      // but a JIRA site that has gone slow must not be what delays a `bd dolt pull`.
      await sweepJira();
    } catch (err) {
      console.error('[jira] sweep failed:', err.message);
      sweepFailed('the JIRA poll', err);
    }
    try {
      // Beside sweepJira for the same reason: git against a checkout is network-bound
      // and unrelated to the tracker, so it belongs ahead of the sweep that takes
      // Dolt's write lock rather than behind it.
      await sweepCheckouts();
    } catch (err) {
      console.error('[checkout] sweep failed:', err.message);
      sweepFailed('the checkout freshen sweep', err);
    }
    // The tracker sync is not here any more — see `syncBeat` below. It used to sit second
    // to last in this list, which made `sync.seconds` a minimum rather than an interval:
    // it ran once per *cycle*, and a cycle that spends minutes on advocates, adoption and
    // JIRA left a team tracker unsynced for far longer than its setting said.
    try {
      // Genuinely last. Nothing waits on it, it runs on an hourly clock of its own, and it
      // is the one sweep that both writes evidence and may reach a network with a
      // thirty-second deadline behind it.
      await sweepPublications();
    } catch (err) {
      console.error('[publish] sweep failed:', err.message);
      sweepFailed('the publication sweep', err);
    }
  };

  /**
   * One beat of the fast clock, with the overlap guard around it.
   *
   * The guard swallows nothing: `cycle` catches its own sweeps and `tick` catches its
   * own read, so what a rejection here would mean is a bug in the cycle's own
   * bookkeeping. It is caught anyway, because an unhandled rejection out of a timer
   * kills the daemon, and `running` would be left true — which is the one failure that
   * turns a poller into a poller that has silently stopped.
   */
  /**
   * The tracker sync, on its own clock rather than at the end of the cycle.
   *
   * Started from every beat of the fast clock and **not awaited by it**, for the reason
   * `warmSweep` gives: `beat` refuses to overlap itself, so anything awaited inside the
   * cycle waits for the whole cycle. In the cycle, the sync came round once per cycle,
   * however long that took — measured on 2026-11-04 at well over the configured minute,
   * with a shared team tracker 28 commits behind its remote. Out here it comes due on
   * `syncEveryMs` for each workspace and nothing else.
   *
   * Its own guard, because a sync that takes longer than a beat must not have a second
   * started on top of it every five seconds; `sweep`'s per-workspace `inflight` would
   * catch that too, but only after this had already done the arithmetic and logged a
   * `skipped` line per beat. The `catch` is the same one the cycle had: `syncOnce`
   * swallows its own failures into an outcome, so what reaches it is a bug, and an
   * unhandled rejection out of a detached promise kills the daemon and leaves `syncing`
   * true — a sync that has silently stopped, which is the failure lib/sync.js exists to
   * make impossible.
   *
   * Running beside the cycle means it can now take Dolt's write lock while a cycle is
   * reading. bd backs off on the lock, and the old ordering was there to keep a sync from
   * *delaying* a phone, which it cannot do from outside the awaited path.
   */
  let syncing = false;
  const syncBeat = () => {
    if (syncing) return;
    syncing = true;
    Promise.resolve()
      .then(() => sweepSync())
      .catch((err) => {
        console.error('[sync] sweep failed:', err.message);
        sweepFailed('the tracker sync', err);
      })
      .finally(() => {
        syncing = false;
      });
  };

  /**
   * The merge queue, one clock per workspace — bc-7vvgj.
   *
   * It used to be one step of the cycle: every workspace in series, awaited, ahead of an
   * advocate tick measured at sixteen minutes on 2026-11-07. So a thirty-second queue ran
   * every twenty minutes, and a tracker that hung for two minutes (architecture's, at
   * 19:45:55Z) held up every workspace after it. One workspace's #1308 — a P0 — was approved at
   * 18:58Z and first looked at at 19:46Z.
   *
   * Now each workspace has its own due time and its own in-flight flag, and nothing is
   * awaited by the beat. The rules — a pass that moved something goes again at once, at
   * most `mergeQueue.concurrency` (four) in flight, a slow or hung pass named in the log —
   * and why each is there are in lib/mqclock.js. This only hands it the daemon's pass.
   */
  const mqClock = createMergeQueueClock({
    workspaces: () => (typeof app.runMergeQueueFor === 'function' ? cfg.workspaces : []),
    run: (ws) => app.runMergeQueueFor(ws),
    everyMs: Math.max(5, Number(cfg.mergeQueue?.seconds) || cfg.pollSeconds || 30) * 1000,
    cap: Math.max(1, Number(cfg.mergeQueue?.concurrency) || 4),
    // A merge is what the release sweep files a ship bead for and arms a settle window
    // on, and the release sweep's own clock is five minutes. Pulled forward so the window
    // it arms is measured from the merge, not from whenever the sweep next came round —
    // see `releaseBeat`.
    onMerged: () => {
      sweptReleasesAt = 0;
    },
    onError: (ws, err) => sweepFailed('the merge queue', err),
  });
  const mergeQueueBeat = () => {
    mqClock.beat();
  };

  /**
   * The release sweep and the promotion sweep, beside the cycle rather than inside it —
   * bc-7vvgj, for the merge queue's reason. `sweepRelease` already keeps its own cadence
   * (`sweepEvery`: five minutes, thirty seconds while a settle window is armed); what it
   * could not do from inside the cycle was keep it, because it only came round when the
   * cycle did. Promotions ride along because their comment has always said "right after
   * the release sweep and on its cadence", and that is still where they are.
   *
   * Guarded like `syncBeat`, and for its reason.
   */
  let releasing = false;
  const releaseBeat = () => {
    if (releasing) return;
    releasing = true;
    Promise.resolve()
      .then(async () => {
        try {
          await sweepRelease();
        } catch (err) {
          console.error('[release] sweep failed:', err.message);
          sweepFailed('the release sweep', err);
        }
        try {
          await sweepPromotions();
        } catch (err) {
          console.error('[promote] sweep failed:', err.message);
          sweepFailed('the promotion sweep', err);
        }
      })
      .finally(() => {
        releasing = false;
      });
  };

  const beat = async () => {
    syncBeat();
    mergeQueueBeat();
    releaseBeat();
    if (running) {
      skipped += 1;
      return;
    }
    running = true;
    try {
      await cycle();
    } catch (err) {
      console.error('[beadcause] cycle failed:', err.message);
      sweepFailed('the cycle', err);
    } finally {
      running = false;
      if (skipped) {
        console.log(`[beadcause] the last cycle ran long — ${skipped} beat(s) skipped while it finished`);
        skipped = 0;
      }
    }
  };

  beat();
  return setInterval(beat, detectIntervalMs(cfg));
}
