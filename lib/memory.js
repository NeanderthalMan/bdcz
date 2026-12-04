/**
 * What an agent knows, and what agents tell each other. Eight calls, no repo named.
 *
 *   remember(agent, key, value)   what this kind of agent has learned, for good
 *   recall(agent, key)            read it back — in any repo, in any session
 *   note(agent, key, value)       what it has learned about *the repo it is in*
 *   notes(agent, key)             read that back — from any worktree of that repo
 *   debrief(agent, bead, text)    what happened on *the run it is in*
 *   debriefs(dir, bead)           read that back — how earlier runs at a bead went
 *   post(topic, message)          say something to whoever is listening
 *   read(topic, since)            everything said on a topic since you last looked
 *
 * **The indirection is the feature.** Nothing above names a directory, a ref or a
 * repo, and no caller may pass one. That is what makes the storage replaceable: the
 * day this should be SQLite, or a ref in each agent's own checkout, or a table in
 * beads, the change is this file and nothing else. An agent that had been handed a
 * path would have put that path in its memory, its prompts and its habits, and the
 * migration would be a search across everything anyone ever wrote.
 *
 * **Where it actually lives, for whoever has to debug it.** Three stores, and which one
 * a call uses is the only difference between the three pairs above.
 *
 * **The tier numbers run 1, 2, 4 here, and that is not a typo.** Tier 3 is the agent-owned
 * repo in lib/agentrepo.js — a real checkout an agent is given and nobody designed the
 * contents of — and it is numbered in the same sequence because it is the same question,
 * "where does an agent keep a thing". Renumbering it to make this file read 1-2-3 would
 * break every reference to tier 3 in the README, in lib/advocate.js and in the beads; so
 * the newcomer takes the next free number instead.
 *
 * Tier 2 — the memory that follows the agent, and the blackboard — rides on refs in
 * the common repo (lib/commonrepo.js, `~/.config/beadcause`):
 *
 *   refs/beadcause/memory            one commit per write, tree = <agent>.json
 *   refs/beadcause/bus/<topic>       one commit per message, tree = message.json
 *
 *   git -C ~/.config/beadcause log --format='%aI %s' refs/beadcause/memory
 *   git -C ~/.config/beadcause cat-file -p refs/beadcause/memory:advocate.json
 *   git -C ~/.config/beadcause log refs/beadcause/bus/proposals
 *
 * Tier 1 — what an agent has learned about one codebase — rides on a ref in *that
 * codebase*, beside the foundations and the session logs:
 *
 *   refs/beadcause/agents/<agent>    one commit per write, tree = index.json + notes/<key>.json
 *
 *   git -C <repo> log --format='%aI %s' refs/beadcause/agents/worker
 *   git -C <repo> cat-file -p refs/beadcause/agents/worker:index.json
 *   git -C <repo> cat-file -p refs/beadcause/agents/worker:notes/worktree-setup.json
 *
 * Tier 4 — what happened on one run at one bead — ends up in that bead's session archive
 * (lib/sessionlog.js) rather than in a store of its own, and passes through a staging ref
 * in the same repo for the minutes between the write and the archive:
 *
 *   refs/beadcause/debrief/<bead>    staged, consumed and deleted by archiveSession
 *   refs/beadcause/sessions/<bead>   where it lands, as memory.md in the session's tree
 *
 *   git -C <repo> for-each-ref refs/beadcause/debrief   # anything stuck mid-flight
 *   git -C <repo> cat-file -p refs/beadcause/sessions/bc-nib3.4:memory.md
 *
 * **Why more than one, and why none of them is another's optimisation.** Tier 1 came first
 * (bc-goo.1) and is right for knowledge *about a codebase*, which is exactly why
 * nothing could be shared through it: the beadcause advocate and the acme advocate
 * write into different checkouts and cannot see each other. Tier 2 is the other kind —
 * what an agent *kind* has learned that follows it everywhere, and messages meant for
 * somebody else — and neither of those has a repo it belongs to, so neither can live
 * in one. Collapsing them the other way is worse, and is what shipped for a while:
 * with tier 2 alone, everything an agent worked out about `lib/advocate.js` either
 * followed it into another repo as advice that is false there, or — because the brief
 * says to write only what is "still true next week and in a different repo" — was
 * never written down at all. The second one is the silent failure, and it was the
 * actual behaviour: the store existed, and the knowledge with the most obvious use
 * for it was the knowledge the brief ruled out.
 *
 * **Tier 4 is the same failure a third time, and the section on it says so at length.**
 * Both stores above answer "what is still true next week", and that question rules out
 * what a session knows best at the moment it ends: what happened *this time*. It was
 * therefore written as a note that went stale, or not written at all.
 *
 * **A linked worktree shares its parent's ref store, and that is what makes tier 1
 * usable here at all.** Nearly all work in this repo happens in a worktree under
 * `.claude/worktrees/` that is retired days later, so a note that lived in the
 * worktree would die with it. It does not: a ref outside the per-worktree namespaces
 * lives once, in the common `.git`, so a note written from `worktrees/foo-a3f` is
 * there from the main checkout and from every sibling worktree. `mainCheckout` is what
 * resolves which repo that is, the same way lib/foundation.js resolves the same
 * question for an amendment.
 *
 * **This is a blackboard, not a mailbox and not a conversation.** `post` publishes;
 * `read` is a pull whenever the reader gets round to it. There is no delivery, no
 * addressee and no notification, because git has none to give: refs have no watch,
 * they get packed, and polling `.git/refs` is unreliable. The nudge, when something
 * needs one, is lib/events.js — which is in-memory and un-persisted, and is the
 * exact complement of this. Payload and durability here, wake-up there.
 *
 * **Concurrency is compare-and-swap, and it has to be.** Every write reads the ref
 * tip, builds its object from it, and hands that tip back to `update-ref` as the
 * expected value; git refuses if anyone else landed first, and we retry against the
 * new tip. Two advocates in two repos posting to one topic in the same second is not
 * a hypothetical here — it is the case the whole shape exists for, and tier 1 has its
 * own version of it: a dozen worker sessions in a dozen worktrees of this repo are all
 * one agent kind writing to one ref. The CAS itself lives once, in lib/gitref.js, and
 * is not reimplemented.
 *
 * **Nothing here is fetched or pushed, in either store.** Same refusal lib/sessionlog.js
 * made, and tier 1 is where it bites: these refs sit in a repo that *has* a remote, and
 * agent-written text carries absolute paths and whatever tool output scrolled past. A
 * ref outside `refs/heads/*` and `refs/tags/*` is in no default refspec, so this costs
 * no guard beyond never naming one.
 */
import { ensureRepo } from './commonrepo.js';
import { ownerName } from './owner.js';
import { recordRead, entries as readLog } from './memoryuse.js';
import {
  git,
  ok,
  refTip,
  writeTree,
  commitToRef,
  readRefFile,
  listRefTree,
  refHistory,
  refCount,
  mainCheckout,
  deleteRef,
  hashObjects,
  mkTree,
  lsTree,
  readBlobs,
  commitToRefs,
} from './gitref.js';

export const MEMORY_REF = 'refs/beadcause/memory';
export const BUS_PREFIX = 'refs/beadcause/bus';
export const NOTES_PREFIX = 'refs/beadcause/agents';

/**
 * What the agents are told about all this — one copy, quoted into every prompt.
 *
 * A capability an agent has not been told about is a capability it does not have.
 * The allowlist entry and the binary on PATH are necessary and are not sufficient:
 * an agent that never learns the command exists simply never runs it, and from
 * outside that is indistinguishable from it deciding not to.
 *
 * The last paragraph is the part that keeps this from becoming a second, worse
 * tracker. The line beads draws is the one that matters — anything with a work item
 * attached is a bead — so what is left for here is the knowledge that has no work
 * item: a preference, a shape that worked, a dead end not worth walking twice.
 *
 * The roster and `--of` are named here for the same reason as everything else in
 * this string: `agents` has existed since the first version and no agent ever ran
 * it, because nothing ever told one it was there. What the brief also has to carry
 * is *when* another agent's memory is worth reading and what it is worth once read.
 *
 * **Both halves of that are stated, and the write half is the one that replaced a
 * feature** (bc-pud4). The alternative on the table was a curated surface: agents
 * publish the subset they are willing to have read, and the rest stays private. It
 * was rejected because the private half does not exist — an agent should write every
 * memory expecting the others to read it, which is a sentence in a prompt rather
 * than one more store and a question about who curates. (The two stores named
 * below are not that: they are split by *where a fact is true*, and both are
 * readable by every agent.) So the guard moved to where
 * it belongs: not "you are holding something they did not publish", which is a
 * privacy claim and the wrong one, but "this can never be your reason", which is a
 * claim about what a note is worth as evidence. Another agent's memory may be stale,
 * may be about a case unlike yours, and was written with none of your context; it
 * can help justify what you do and it faces the same scrutiny as any other citation.
 *
 * **The two stores are named as two, with the test for choosing between them.** A
 * brief that described one store while two existed would be worse than a brief that
 * described neither: the agent would still write, and it would write everything into
 * whichever one it had been told about. That is not hypothetical either — it is the
 * shape this text had while tier 1 did not exist, and the "still true next week and in
 * a different repo" line, which is correct for tier 2, was silently ruling out every
 * fact about the codebase in front of it.
 *
 * **What this string does not carry, and where each agent has to supply it: a moment
 * for the write half.** The read half is anchored — "check `recall` and `notes` first"
 * names a point in the run that every agent has — and it fires: the console runs
 * `beadcause-memory recall` on the first tool call of most turns. The write half says
 * *what* to keep and never *when*, and the agents that write are exactly the ones whose
 * own brief supplies the when. A worker's numbers it as a closing step before the last
 * message, and it began writing two minutes after that step landed (95 notes and ~85
 * memories inside a day). dispatch's run is one comment and an exit, so its end is
 * unmissable, and its first memory landed an hour after the brief reached it. The
 * console had no such moment — a chat ends by the user not replying — and in three days
 * and twenty-eight conversations it read constantly and wrote nothing. That is bc-sgu4,
 * and the fix was one paragraph in each of `PROTOCOL` and `chatProtocol`, not a change
 * here: the moment is different for every agent, and a generic one stated here would be
 * false for three of the four.
 *
 * **A zero is only evidence if the agent was actually handed this.** The advocate's
 * memory is empty and has never been evidence of anything: `memoryBrief` reaches it
 * through `surveyPrompt` alone, a survey runs only on a tick where the queue is empty
 * of ready beads *and* of workers *and* of epics held by children *and* of beads
 * already in a pull request, and that has never happened on this Mac — `lastProposalAt`
 * is null for all six advocates. Before concluding anything from a silent agent, check
 * that the path that quotes this ever ran.
 */
export const memoryBrief = (owner = ownerName()) => `**You have a memory, and it outlives this run.** Three stores, and none of them is the
tracker: what follows *you* into any repo, what you know about *this* one, and what
happened on *this run*.

    beadcause-memory recall [<key>]              what you have learned, anywhere
    beadcause-memory remember <key> <value...>   keep something that travels with you
    beadcause-memory notes [<key>]               what you know about this repo
    beadcause-memory notes --search <words>      find a note among many, by key and summary
    beadcause-memory note <key> <claim...> --evidence=<how you know>
                                                 keep something about this repo
    beadcause-memory debriefs [<bead>]           how previous runs at this bead went
    beadcause-memory debrief <text...>           leave a report on the run you are in
    beadcause-memory read <topic> [--since=N]    what other agents have said
    beadcause-memory post <topic> <message...>   tell them something
    beadcause-memory agents                      which kinds of agent have a memory
    beadcause-memory recall --of=<agent> [<key>] read one of theirs
    beadcause-memory notes --of=<agent> [<key>]  read theirs about this repo

You do not name yourself to it, and you never name a repo or a path to it either; it
already knows who you are, where it is, and — if you were opened on a bead — which one.

**The last pair works only in a window that was opened on a bead**, which is what a worker
and an epic planner are. If you are not one, \`debrief\` will say so and refuse rather than
file a report against a guess, and \`debriefs <bead>\` still reads anybody's.

**Read before you plan, not after you are stuck.** \`debriefs\` first — it is the cheapest
thing in this list and it is about the exact work in front of you: what the last session
at this bead hit, what it ruled out, what it left half-done. Then \`recall\` and \`notes\`
when what you learned last time would change what you do now.

**Which store you write to is two questions.** First: is this a report on *this run*, or a
belief that outlives it?

- **This run — \`debrief\`.** What you actually hit: the dead end, the file that turned out
  to be the real one, the check that already passes, where you stopped and why. It is
  filed against the bead you are on and it is what the next session at this bead reads
  first. It does not have to still be true next week — it is a report, not a rule — and
  that is exactly what neither of the other two can hold.
- **A belief that outlives it** — then the second question: **would this still be true in a
  different repo?**
  - **Yes — \`remember\`.** How ${owner} likes a thing shaped, an approach that worked
    anywhere, a dead end not worth walking again, something about how you yourself go
    wrong. This one follows you, so anything false elsewhere does not belong in it.
  - **No — \`note\`.** How *this* codebase is put together, where its tests live and how
    they are run, the trap in one of its files, what a name means here, why something
    obvious was done the other way. Written from a worktree it is still there from the
    main checkout and from every sibling worktree, and it is still there when this
    worktree is retired.

**A note is one claim, and it says how you know it.** Keep it under 1.5 KB; \`note\`
refuses anything over 4 KB and anything without \`--evidence\` (a test, a file and line, a
command and what it printed). Add \`--scope=<glob>,<glob>\` for the paths it is about, so
it reaches the sessions working there, and \`--kind=\` gotcha, procedure, fact or
decision. A correction rewrites the same key; the old text stays in history. \`note\`
also refuses a new key that is close to an existing one and names it: read that note,
then either rewrite it or pass \`--supersede=<old-key>\`, which deletes the old one. After
you check that a note still holds, run \`note --verify <key>\`.

Getting it wrong is not fatal and it is not free: a repo fact in \`remember\` is advice
you will follow somewhere it is false, a general lesson in \`note\` is one you will
never see again once you are working elsewhere, and a run's narrative in either of them
is advice that goes stale without anybody noticing. **Anything with a work item attached
belongs on a bead, not in any of the three**, and if you cannot say who would benefit from
reading it later, do not write it at all.

**Expect every other agent to read what you write.** There is no private half, in
either store: your whole memory is readable by all of them, so write what you would
stand behind being quoted back at you, and put nothing there you would not want read.

\`agents\` is the roster and \`--of\` reads one of them, in either store — worth it when
another kind of agent has already done the thing you are about to do, or when you are
about to contradict one. **You can only read theirs, never write it**: \`--of\` belongs
to \`recall\` and \`notes\` alone, and \`remember\` and \`note\` always write as you. **What
you find there can never be your reason for something.** It is one agent's conclusion
about its own work — it may be stale, may be about a case unlike yours, and was written
without your context. It can contribute to justifying what you do, and it faces the
same scrutiny as anything else you would cite: say what it is, and say what makes it
true here. What is addressed *to* you is on a topic, via \`read\`.`;

/**
 * A name that is safe as a filename, as a ref component, and as something a human
 * types into a CLI at midnight.
 *
 * Rejected rather than sanitised. Silently turning `advocate/acme` into
 * `advocate_acme` writes one agent's memory into another agent's file, and the
 * caller never finds out — whereas an error is read, and the name is fixed once.
 */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function name(kind, value) {
  let s = String(value ?? '');
  // A window opened before the Effort Advocate's rename still says its old id in
  // BEADCAUSE_AGENT; its notes belong in the store under the new one.
  if (kind === 'agent' && s === 'epic-advocate') s = 'effort-advocate';
  if (!NAME.test(s) || s.includes('..')) {
    throw new Error(`bad ${kind} "${s}" — letters, digits, dot, dash, underscore; 64 max; must not start with a symbol`);
  }
  return s;
}

/** One line, short enough to read in `git log --oneline`. */
const clip = (s, n = 72) => {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

/**
 * Retry a compare-and-swap write until it lands.
 *
 * A bounded number of attempts, not a loop until success: a write that has failed
 * eight times is failing for a reason retrying will not fix — a corrupt tree, a
 * read-only disk — and should say so rather than spin. The whole body re-runs, not
 * just the commit, because losing the race means the value we merged into is stale
 * as well; re-committing the same tree against a new tip would silently drop
 * whatever the winner wrote.
 *
 * The backoff is jittered, and with more than two contenders it has to be. Every
 * loser wakes at the same instant and retries into the same collision, so a fixed
 * delay converts one collision into a queue of them — six writers landed in six
 * rounds with jitter and repeatedly exhausted their retries without it.
 */
async function cas(attempts, body) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await body();
    } catch (err) {
      last = err;
      // `update-ref` fails the same way for "someone got there first" and for a
      // broken ref, and distinguishing them by message is guesswork across git
      // versions. Retrying a real error costs a few fast failures; not retrying a
      // lost race costs a dropped memory.
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 10 + Math.random() * 40 * (i + 1)));
    }
  }
  throw last;
}

/* ------------------------------------------------------ which workspace a write is for */

/**
 * The bead prefix a write is for — `bc` for a session on `bc-ip8t0.51` — or null.
 *
 * Stamped onto every memory entry and every bus message, because those two stores sit in
 * the common repo and carry no workspace of their own: without it nothing could tell a
 * lesson learned on another workspace's bead from one learned here, and lib/storesync.js could
 * replicate neither (bc-ip8t0.51). It comes from `BEADCAUSE_BEAD`, which the spawner
 * stamps for the reason the debrief section gives — an agent that could set it could file
 * its writing as some other workspace's. A write with no bead (a chat, the daemon itself)
 * is untagged, and an untagged entry, like every entry written before this, stays on the
 * host that wrote it: "nobody said which workspace" is never read as "not the other one".
 */
export function writtenFor({ prefix, env = process.env } = {}) {
  if (prefix != null) {
    const p = String(prefix).trim().toLowerCase();
    return /^[a-z0-9]+$/.test(p) ? p : null;
  }
  const m = /^([A-Za-z0-9]+)-/.exec(String(env.BEADCAUSE_BEAD || ''));
  return m ? m[1].toLowerCase() : null;
}

/* --------------------------------------------------------------- remembering */

const memoryFile = (agent) => `${agent}.json`;

/** One agent's whole memory, as stored. `{}` when it has never written anything. */
async function readMemory(cwd, agent) {
  const raw = await readRefFile(cwd, MEMORY_REF, memoryFile(agent));
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // Same rule as a corrupt foundation overlay: unreadable degrades to empty rather
    // than taking the agent down. A memory you cannot parse is a memory you do not
    // have, and the previous version is one `git log` away.
    return {};
  }
}

/**
 * Store something this agent kind should still know next week, in another repo.
 *
 * The whole tree is rebuilt on every write because `mktree` takes the entries it is
 * given and nothing else — an entry left out is an agent's memory deleted. Reading
 * the other files back costs one `cat-file` each, and there are four agent kinds.
 */
export async function remember(agent, key, value, { prefix } = {}) {
  const a = name('agent', agent);
  const k = name('key', key);
  const p = writtenFor({ prefix });
  const cwd = await ensureRepo();

  return cas(8, async () => {
    const tip = await refTip(cwd, MEMORY_REF);
    const files = await listRefTree(cwd, MEMORY_REF);
    const entries = [];
    for (const file of files) {
      if (file === memoryFile(a)) continue;
      const raw = await readRefFile(cwd, MEMORY_REF, file);
      if (raw !== null) entries.push([file, Buffer.from(raw)]);
    }

    const mine = await readMemory(cwd, a);
    mine[k] = { value, at: new Date().toISOString(), ...(p ? { prefix: p } : {}) };
    entries.push([memoryFile(a), json(mine)]);

    const tree = await writeTree(cwd, entries);
    const { commit } = await commitToRef(cwd, MEMORY_REF, tree, `remember ${a}.${k}: ${clip(stringify(value))}`, {
      expect: tip,
    });
    return { agent: a, key: k, commit };
  });
}

/** A value for a commit subject: a string stays a string, anything else is JSON. */
const stringify = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

/**
 * Who is doing the reading, when the caller did not say.
 *
 * `agent` in every read below is the *subject* — whose memory is being opened — and
 * with `--of` that is somebody else. The reader is the process, so it comes from the
 * environment the spawner stamped, exactly as the write half attributes. A caller that
 * knows better (the CLI, which has `--agent` for a human at a terminal) passes `by`; a
 * process with neither logs nothing, which is right: a read nobody made is not a read.
 */
const reader = (by) => by || process.env.BEADCAUSE_AGENT || '';

/**
 * Read memory back. With a key, that value or null; without one, everything this
 * agent knows, as `{ key: value }`.
 *
 * The stored `at` is dropped from the bare-key form on purpose — a caller asking
 * `recall('advocate', 'tone')` wants the tone, and making it unwrap `.value` first
 * is the sort of detail that leaks the storage back out through the API.
 *
 * The read is recorded (lib/memoryuse.js) rather than merely served, and that is the
 * whole of tier 2's read-back tracking. It goes here rather than in the CLI so that a
 * second caller cannot arrive uninstrumented — and `notesIn`, the one read the daemon
 * makes on an agent's behalf, deliberately does not come through here.
 */
export async function recall(agent, key = null, { by } = {}) {
  const a = name('agent', agent);
  const cwd = await ensureRepo();
  const mine = await readMemory(cwd, a);
  if (key === null) {
    recordRead({ by: reader(by), tier: 'memory', subject: a, hit: Object.keys(mine).length > 0 });
    return Object.fromEntries(Object.entries(mine).map(([k, v]) => [k, v?.value]));
  }
  const k = name('key', key);
  recordRead({ by: reader(by), tier: 'memory', subject: a, key: k, hit: k in mine });
  return k in mine ? mine[k].value : null;
}

/** When each key was last written — the half `recall` drops. For the CLI's listing. */
export async function recallDetail(agent, { by } = {}) {
  const cwd = await ensureRepo();
  const a = name('agent', agent);
  const mine = await readMemory(cwd, a);
  recordRead({ by: reader(by), tier: 'memory', subject: a, hit: Object.keys(mine).length > 0 });
  return mine;
}

/** Which agents have ever remembered anything. */
export async function agents() {
  const cwd = await ensureRepo();
  return (await listRefTree(cwd, MEMORY_REF)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
}

/* ------------------------------------------------------- noting, about a repo */

const notesRef = (agent) => `${NOTES_PREFIX}/${agent}`;

/**
 * Notes stores kept under an id an agent used to have (lib/foundation.js's
 * `LEGACY_AGENTS`; repeated rather than imported because foundation.js does git work at
 * load). The Effort Advocate's notes were written to `refs/beadcause/agents/epic-advocate`
 * before it was renamed. The first touch of the new store in a checkout points the new
 * ref at the old one's tip, history and all, so nothing it wrote down is lost and every
 * later write lands on the new ref only. The old ref is left where it is.
 */
const LEGACY_STORES = Object.freeze({ 'effort-advocate': ['epic-advocate'] });
const adopted = new Map();
function adoptLegacy(cwd, agent) {
  const olds = LEGACY_STORES[agent];
  if (!olds) return Promise.resolve();
  const key = `${cwd}\0${agent}`;
  if (!adopted.has(key)) {
    adopted.set(
      key,
      (async () => {
        if (await refTip(cwd, notesRef(agent))) return;
        for (const old of olds) {
          const tip = await refTip(cwd, notesRef(old));
          if (!tip) continue;
          // Create-only: the zero old-value makes this refuse if the new ref appeared meanwhile.
          await ok(git(cwd, ['update-ref', '-m', `adopt ${old} notes as ${agent}`, notesRef(agent), tip, '0'.repeat(40)]));
          return;
        }
      })().catch(() => {})
    );
  }
  return adopted.get(key);
}
/** The notes ref's tip, after adopting a store kept under the agent's old id. */
const notesTip = async (cwd, agent) => {
  await adoptLegacy(cwd, agent);
  return refTip(cwd, notesRef(agent));
};

/**
 * **One blob per note, plus an index** (bc-u1ltu.1). The tree at a notes ref is
 *
 *   index.json           { version, notes: { <key>: { summary, at, bytes, tags?, scope? } } }
 *   notes/<key>.json     { value, at } — one note, exactly the envelope it always had
 *
 * It used to be a single `notes.json` holding every note, and that shape stopped scaling
 * without anybody deciding it should: by 2026-09-30 the worker's store in this repo was
 * 1,138 notes in one 2.0 MB file, every `notes` listing parsed all of it to print it all,
 * 593 reads were exactly that listing, and every write re-serialised and re-hashed the
 * whole two megabytes to change one key. Now a read of one key is one blob, a listing is
 * the index, and a write hashes one blob and carries every other note across by sha —
 * `mktree` is handed the unchanged rows as they were.
 *
 * **The index is derived, and `notes/` is the truth.** Both are written in the same
 * commit, so they cannot drift through this file; the key set a reader believes is the
 * listing of `notes/`, and the index is what that reader is shown about each key.
 *
 * **`notes.json` is still read**, because a store that has not been written since this
 * shipped is still in it, and the first write converts it in the same compare-and-swap as
 * the note being written. scripts/notes-migrate.mjs converts the rest up front and proves
 * nothing was lost. See `readLegacy` for the one case where a legacy tree turns up *after*
 * a converted one.
 */
const NOTES_FILE = 'notes.json';
const NOTES_DIR = 'notes';
const INDEX_FILE = 'index.json';
const INDEX_VERSION = 2;
const noteFile = (key) => `${key}.json`;

/** How much of a note the index carries — enough to decide whether to open it. */
export const SUMMARY_CHARS = 160;

/**
 * What the index says about one note.
 *
 * `tags` and `scope` are lifted only when a note's value is an object that carries them,
 * which today none do — they are the fields bc-u1ltu.2 gives a note, and the index has
 * room for them now so that the scope-driven brief (bc-u1ltu.3) can choose notes without
 * opening a single body. Read counts are deliberately *not* stored here: they come from
 * the read log (lib/memoryuse.js), and keeping them in the ref would turn every read of
 * the hottest store on the Mac into a write.
 */
function indexRow(entry, bytes, key = '') {
  const row = { summary: clip(stringify(entry?.value ?? ''), SUMMARY_CHARS), at: entry?.at ?? null, bytes };
  // The fields bc-u1ltu.2 gives a note, lifted when present. `evidence` stays in the body:
  // it is what a reader checks after choosing a note, not what it chooses by.
  for (const f of ['kind', 'scope', 'tags', 'verified']) if (entry?.[f] !== undefined) row[f] = entry[f];
  // The bead ids the note names anywhere in it (bc-u1ltu.3). A note that says "Bead:
  // bc-u4na" in its last line is about that bead, and the summary is the first 160
  // characters — so without this the brief could not see the one signal that was always
  // its most precise without opening every body.
  const refs = beadRefs(`${key} ${stringify(entry?.value ?? '')}`);
  if (refs.length) row.refs = refs;
  return row;
}

/**
 * Bead ids in some text. A two- or three-letter prefix, a dash, and an id with a digit in
 * it or a dotted child — `bc-u1ltu`, `bc-9d37`, `bc-xl7n.93`, `bc-goo.1`. An id of letters
 * alone with no child (`bc-gdub`) is not matched: without the tracker's prefix list it is
 * indistinguishable from `sw-cache`, and a false ref is noise in every index row, where a
 * missed one costs only the precise signal on that one note.
 */
const BEAD_REF = /\b[a-z]{2,3}-(?:[a-z0-9]*\d[a-z0-9]*|[a-z]{3,8}(?=\.\d))(?:\.\d+)*\b/g;
const beadRefs = (text) => [...new Set(String(text ?? '').toLowerCase().match(BEAD_REF) || [])].slice(0, 24);

/* ------------------------------------------ what a note must be (bc-u1ltu.2) */

/**
 * **One note, one claim, kept short, with a reason to believe it.** The envelope a note is
 * written in:
 *
 *   { value, at, evidence, kind?, scope?, tags?, verified }
 *
 * `value` is the claim — kept under that name because every reader since bc-goo.1 unwraps
 * `.value`, and renaming it would be a migration for a word. `evidence` is how the writer
 * knows: a test, a file and line, a measurement, a commit. `kind` is one of `NOTE_KINDS`;
 * `scope` is path globs the claim is about, which is what bc-u1ltu.3's brief selects by;
 * `tags` are free words; `verified` is when somebody last confirmed it still holds, which
 * is the write itself and then `verifyNote`.
 *
 * Notes written before this have no evidence and are not touched — the rules are about
 * what gets *into* the store, and the store's own backlog is the curator's (bc-u1ltu.5).
 */
export const NOTE_KINDS = Object.freeze(['gotcha', 'procedure', 'fact', 'decision']);

/**
 * The hard cap, and the size to aim for. Measured on the worker's store here on
 * 2026-09-30: median 1,430 bytes, 492 of 1,140 notes over 1.5 KB, 10 over 4 KB — the 237 KB
 * `tests` note among them. The cap refuses; the aim is what the refusal and the brief say.
 */
export const NOTE_MAX_BYTES = 4096;
export const NOTE_AIM_BYTES = 1536;

/** Levenshtein, for keys — short strings, so the plain two-row table is enough. */
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

const keyWords = (k) => new Set(k.toLowerCase().split(/[-_.]+/).filter(Boolean));

/**
 * The existing keys a new one is too close to — the near-duplicate a store accretes when a
 * session does not look before it writes.
 *
 * A flat "edit distance 2" found nothing at all in the worker's 1,140 keys, because
 * descriptive keys differ by words, not letters. So there are three tests, and any one of
 * them flags a pair:
 *
 * - **A typo:** character distance within a tenth of the longer key (`worktre-setup`).
 * - **Mostly the same words:** at least three-quarters of the key words shared, which
 *   catches reorderings that character distance scores as far apart
 *   (`gate-is-b7e-gate-not-npm-test` against `b7e-gate-is-the-gate-not-npm-test`).
 * - **Close in both senses:** character distance within a fifth *and* more than half the
 *   words shared (`test-mjs-takes-no-suite-filter` against
 *   `test-runner-takes-no-suite-filter`).
 *
 * The third test needs both halves. Distance alone flags a series that shares a long
 * prefix (`orphan-census-kilo` against `orphan-census-echo`), which is a false positive.
 * Over the worker's store the three tests flag nine pairs, and reading every one of them
 * shows the same subject filed twice.
 */
export function nearKeys(key, keys) {
  const mine = keyWords(key);
  const out = [];
  for (const other of keys) {
    if (other === key) continue;
    const ratio = editDistance(key, other) / Math.max(key.length, other.length);
    const theirs = keyWords(other);
    let shared = 0;
    for (const w of mine) if (theirs.has(w)) shared += 1;
    const overlap = shared / (mine.size + theirs.size - shared);
    if (ratio <= 0.1 || overlap >= 0.75 || (ratio <= 0.2 && overlap > 0.5)) out.push(other);
  }
  return out.sort();
}

const list = (v, what) => {
  if (v === undefined || v === null || v === '') return undefined;
  const arr = Array.isArray(v) ? v : String(v).split(',');
  const clean = arr.map((s) => String(s).trim()).filter(Boolean);
  if (!clean.length) return undefined;
  if (clean.some((s) => s.length > 200)) throw new Error(`a ${what} entry over 200 characters is not a ${what}`);
  return clean;
};

/**
 * Everything `note` refuses that it can refuse without reading the store. Thrown with the
 * way out in the message, because a refusal an agent cannot act on is a lesson lost.
 */
export function checkNote(value, { evidence, kind, scope, tags } = {}) {
  const bytes = Buffer.byteLength(stringify(value ?? ''));
  if (!String(stringify(value ?? '')).trim()) throw new Error('a note with nothing in it is not a note');
  if (bytes > NOTE_MAX_BYTES) {
    throw new Error(
      `this note is ${bytes} bytes and the cap is ${NOTE_MAX_BYTES} — one note is one claim, ` +
        `aim for ${NOTE_AIM_BYTES}: cut it to the claim, or split it into notes that each say one thing`
    );
  }
  const ev = String(evidence ?? '').trim();
  if (!ev) {
    throw new Error(
      'a note needs --evidence: how you know this — a test, a file:line, a command and what it printed, a commit. ' +
        'A claim nobody can check is one nobody can retire'
    );
  }
  if (kind !== undefined && kind !== null && kind !== '' && !NOTE_KINDS.includes(kind)) {
    throw new Error(`kind must be one of ${NOTE_KINDS.join(', ')} — not "${kind}"`);
  }
  const envelope = { evidence: ev };
  if (kind) envelope.kind = kind;
  const s = list(scope, 'scope');
  if (s) envelope.scope = s;
  const t = list(tags, 'tag');
  if (t) envelope.tags = t;
  return envelope;
}

const parse = (buf) => {
  try {
    return JSON.parse(String(buf));
  } catch {
    return undefined;
  }
};

/**
 * Which repo this is, resolved rather than passed.
 *
 * `ensureRepo()` is tier 2's answer to the same question and it has one job: make the
 * common repo exist. This is the whole of the difference between the tiers — the store
 * is wherever the process is standing, so `process.cwd()` is the input and no caller
 * gets to supply it. That is not a stylistic preference: `note(agent, key, value, dir)`
 * would be in an agent's own memory, its prompts and its habits within a day, and the
 * indirection the top of this file is about would be gone.
 *
 * `mainCheckout` rather than the cwd itself, so the ref is written and read under one
 * name whichever worktree the caller is in. It resolves the same for both, because the
 * ref store is shared — but a single canonical answer is what makes `git -C <repo> log`
 * in the note above the *only* place to look, and it is what lib/foundation.js already
 * does with the same question.
 *
 * A directory that is not in a repo throws, in both directions. There is nowhere for a
 * repo-local note to be, and answering a read with "you know nothing about this repo"
 * would be a lie about a question that could not be asked — the tolerant-read rule that
 * lib/foundation.js follows applies to a *missing overlay*, which is an absence with a
 * meaning, and not to a missing repo, which is a caller in the wrong place.
 */
async function workingRepo() {
  try {
    return await mainCheckout(process.cwd());
  } catch {
    throw new Error(
      `not in a git repo (${process.cwd()}) — a note about a repo has nowhere to live; ` +
        'use remember/recall for what should follow you between repos'
    );
  }
}

/**
 * One agent's notes about this repo, as stored — in whichever layout the tip is in.
 *
 * `{ layout, index, shas, bodies }`: `index` is key → index row, `shas` is key → the
 * note's blob (empty for a legacy tree, whose notes are not blobs yet), and `bodies` is
 * key → `{ value, at }` — always filled for a legacy tree, which had to be parsed whole to
 * be read at all, and for a converted one only when `bodies` is asked for.
 *
 * Unreadable degrades to empty rather than taking the agent down, the rule a corrupt
 * memory and a corrupt foundation overlay follow: the previous version is one `git log`
 * away, and an index this version cannot parse still leaves `notes/` readable.
 */
async function readStore(cwd, agent, { bodies = false, refresh = false, ref = notesRef(agent) } = {}) {
  if (ref === notesRef(agent)) await adoptLegacy(cwd, agent);
  const top = await lsTree(cwd, ref);
  const row = (n) => top.find((e) => e.name === n);
  if (row(INDEX_FILE)) return readBlobStore(cwd, top, { bodies, refresh });
  if (row(NOTES_FILE)) return readLegacy(cwd, ref, row(NOTES_FILE).sha);
  return { layout: 'empty', index: {}, shas: new Map(), bodies: {} };
}

/** The converted layout, from the rows of its top tree. */
async function readBlobStore(cwd, top, { bodies = false, refresh = false } = {}) {
  const indexSha = top.find((e) => e.name === INDEX_FILE)?.sha;
  const dirSha = top.find((e) => e.name === NOTES_DIR && e.type === 'tree')?.sha;
  const shas = new Map();
  for (const e of dirSha ? await lsTree(cwd, dirSha) : []) {
    if (e.type === 'blob' && e.name.endsWith('.json')) shas.set(e.name.slice(0, -5), e.sha);
  }
  const file = parse((await readBlobs(cwd, [indexSha].filter(Boolean))).get(indexSha)) || {};
  const stored = file.notes || {};
  // An index written by an older version lacks fields this one selects by (`refs`, since
  // bc-u1ltu.3). `refresh` rebuilds every row from the bodies — what a write does, so the
  // index it commits is current — and a caller that did not ask still hears it is `stale`.
  const stale = (file.version || 0) < INDEX_VERSION;
  const load = bodies || (refresh && stale);
  const blobs = load ? await readBlobs(cwd, [...shas.values()]) : new Map();

  const out = { layout: 'blobs', index: {}, shas, bodies: load ? {} : null, stale: stale && !load };
  for (const [key, sha] of shas) {
    const body = load ? parse(blobs.get(sha)) : undefined;
    if (load && body !== undefined) out.bodies[key] = body;
    // A key in `notes/` with no index row is still a note: it is listed from its own body
    // when that is in hand, and with an empty summary when it is not, rather than hidden.
    const rebuilt = body ? indexRow(body, blobs.get(sha).length, key) : null;
    out.index[key] = (stale && rebuilt) || stored[key] || rebuilt || { summary: '', at: null, bytes: 0 };
  }
  return out;
}

/**
 * The single-file layout every store had before bc-u1ltu.1.
 *
 * **One case is a recovery, not a read.** A writer running code from before the change —
 * a CLI invocation already in flight at the deploy, a daemon not yet restarted — reads
 * `notes.json`, finds none in a converted tree, starts from `{}`, and commits a tree with
 * `notes.json` holding its one note and nothing else. Read naively, the next reader would
 * see a store of one note. So a legacy tip whose history contains a converted commit is
 * read as that commit's notes with the legacy file laid over them: the notes the old
 * writer did not know about, plus the ones it wrote, which are the newer. The next write
 * through here converts the lot back, and nothing is lost in between.
 */
async function readLegacy(cwd, ref, sha) {
  const legacy = parse((await readBlobs(cwd, [sha])).get(sha));
  const bodies = legacy && typeof legacy === 'object' && !Array.isArray(legacy) ? legacy : {};
  const converted = (
    await ok(git(cwd, ['log', '-1', '--format=%H', '--diff-filter=AM', ref, '--', INDEX_FILE]))
  )?.trim();
  const merged = converted
    ? { ...(await readBlobStore(cwd, await lsTree(cwd, converted), { bodies: true })).bodies, ...bodies }
    : bodies;
  const index = {};
  for (const [key, entry] of Object.entries(merged)) index[key] = indexRow(entry, json(entry).length, key);
  return { layout: 'legacy', index, shas: new Map(), bodies: merged };
}

/**
 * Write a converted tree: `notes/` from key → blob sha, `index.json` from the index.
 * Every note keeps the blob it already had; only what the caller changed is new.
 */
async function writeStore(cwd, shas, index) {
  const dir = await mkTree(
    cwd,
    [...shas].map(([key, sha]) => ({ mode: '100644', type: 'blob', sha, name: noteFile(key) }))
  );
  const rows = Object.fromEntries(Object.keys(index).sort().map((k) => [k, index[k]]));
  const [indexSha] = await hashObjects(cwd, [json({ version: INDEX_VERSION, notes: rows })]);
  return mkTree(cwd, [
    { mode: '040000', type: 'tree', sha: dir, name: NOTES_DIR },
    { mode: '100644', type: 'blob', sha: indexSha, name: INDEX_FILE },
  ]);
}

/**
 * A legacy store as blobs: every body hashed in one process, in the stored bytes a
 * converted note has always had. Shared by the first write and by the migration.
 */
async function blobsFor(cwd, bodies, skip = null) {
  const keys = Object.keys(bodies).filter((k) => k !== skip);
  const shas = await hashObjects(cwd, keys.map((k) => json(bodies[k])));
  return new Map(keys.map((k, i) => [k, shas[i]]));
}

/** One note's envelope, reading only that note's blob when the store is converted. */
async function readOne(cwd, agent, key, ref = notesRef(agent)) {
  if (ref === notesRef(agent)) await adoptLegacy(cwd, agent);
  const raw = await readRefFile(cwd, ref, `${NOTES_DIR}/${noteFile(key)}`);
  if (raw !== null) return parse(raw) ?? null;
  const store = await readStore(cwd, agent, { ref });
  return store.layout === 'legacy' ? store.bodies[key] ?? null : null;
}

/**
 * Store something about the repo this process is standing in.
 *
 * A ref per agent, not one ref with a file per agent as tier 2 has, and the reason is
 * the contention: tier 2's writers are four agent kinds on one Mac, while tier 1's are
 * every session of one kind in every worktree of one repo — a dozen workers here on an
 * ordinary afternoon, all of them `worker`. Splitting by agent means two *kinds* never
 * collide at all, and it means a write rebuilds its own agent's tree instead of reading
 * every other agent's file back to avoid deleting it with `mktree`.
 *
 * Same key, two repos, two values — with nothing here to arrange that. It falls out of
 * the store being in the repo, which is the property the whole tier exists for.
 */
export async function note(agent, key, value, opts = {}) {
  const a = name('agent', agent);
  const k = name('key', key);
  const fields = checkNote(value, opts);
  const old = opts.supersede ? name('key', opts.supersede) : null;
  if (old === k) throw new Error(`--supersede names the key being written (${k}) — rewriting a key already replaces it`);
  const cwd = await workingRepo();

  return cas(8, async () => {
    const tip = await notesTip(cwd, a);
    const store = await readStore(cwd, a, { refresh: true });
    const keys = Object.keys(store.index);
    if (old && !keys.includes(old)) throw new Error(`--supersede ${old}: there is no such note to replace`);
    // Only a *new* key is checked: rewriting one that exists is how a note gets corrected,
    // and the old text stays in the ref's history rather than beside the new one.
    if (!keys.includes(k)) {
      const near = nearKeys(k, keys.filter((x) => x !== old));
      if (near.length) {
        throw new Error(
          `${k} is too close to ${near.map((n) => `\`${n}\``).join(', ')} — read ${near.length > 1 ? 'those' : 'that'} first. ` +
            `If it says the same thing, rewrite that key; if yours replaces it, pass --supersede=${near[0]} and it is deleted; ` +
            'if it is genuinely different, choose a key that says how'
        );
      }
    }
    // A legacy store is converted by this same commit — every other note hashed as its own
    // blob — so there is no window in which a reader sees half of each layout.
    const shas = store.layout === 'legacy' ? await blobsFor(cwd, store.bodies, k) : new Map(store.shas);
    const at = new Date().toISOString();
    const entry = { value, at, ...fields, verified: at };
    const buf = json(entry);
    shas.set(k, (await hashObjects(cwd, [buf]))[0]);
    const index = { ...store.index, [k]: indexRow(entry, buf.length, k) };
    // A superseded note is deleted, not labelled: the history keeps it, and a store that
    // keeps both is the store bc-u1ltu was filed about.
    if (old) {
      shas.delete(old);
      delete index[old];
    }
    const tree = await writeStore(cwd, shas, index);
    const subject = `note ${a}.${k}${old ? ` (supersedes ${old})` : ''}: ${clip(stringify(value))}`;
    const { commit } = await commitToRef(cwd, notesRef(a), tree, subject, { expect: tip });
    return { agent: a, key: k, commit, repo: cwd, superseded: old };
  });
}

/**
 * Say a note still holds — `verified` becomes now, and nothing else changes.
 *
 * The other half of retiring by evidence (bc-u1ltu.4): a note nobody has read or verified
 * in thirty days is a candidate for the archive, and this is how a session that just
 * checked one says so without rewriting it.
 */
export async function verifyNote(agent, key) {
  const a = name('agent', agent);
  const k = name('key', key);
  const cwd = await workingRepo();

  return cas(8, async () => {
    const tip = await notesTip(cwd, a);
    const store = await readStore(cwd, a, { refresh: true });
    if (!(k in store.index)) throw new Error(`no note ${k} to verify`);
    const current = store.layout === 'legacy' ? store.bodies[k] : await readOne(cwd, a, k);
    const shas = store.layout === 'legacy' ? await blobsFor(cwd, store.bodies, k) : new Map(store.shas);
    const entry = { ...current, verified: new Date().toISOString() };
    const buf = json(entry);
    shas.set(k, (await hashObjects(cwd, [buf]))[0]);
    const tree = await writeStore(cwd, shas, { ...store.index, [k]: indexRow(entry, buf.length, k) });
    const { commit } = await commitToRef(cwd, notesRef(a), tree, `verify ${a}.${k}`, { expect: tip });
    return { agent: a, key: k, commit, repo: cwd, verified: entry.verified };
  });
}

/**
 * Read notes about this repo back. With a key, that value or null; without one, the
 * index as `{ key: summary }` — **not every body** (bc-u1ltu.1).
 *
 * The envelope is dropped exactly as `recall` drops it, and for the same reason: a
 * caller asking for one note wants the note, and making it unwrap `.value` first leaks
 * the storage back out through the API.
 *
 * The keyless form is where this differs from `recall` on purpose. It used to hand back
 * every value, and in a store of a thousand notes that is two megabytes to answer "what
 * is in here" — which is the question a listing is asked. A caller that truly needs every
 * body is the daemon building a brief, and it has `notesIn`.
 */
export async function notes(agent, key = null, { by } = {}) {
  const a = name('agent', agent);
  const cwd = await workingRepo();
  if (key === null) {
    const { index } = await readStore(cwd, a);
    recordRead({ by: reader(by), tier: 'notes', subject: a, repo: cwd, hit: Object.keys(index).length > 0 });
    return Object.fromEntries(Object.entries(index).map(([k, v]) => [k, v.summary]));
  }
  const k = name('key', key);
  const entry = await readOne(cwd, a, k);
  recordRead({ by: reader(by), tier: 'notes', subject: a, key: k, repo: cwd, hit: entry !== null });
  return entry === null ? null : entry.value;
}

/** The whole index — summary, when, how big — for the CLI's listing. No bodies. */
export async function notesDetail(agent, { by } = {}) {
  const cwd = await workingRepo();
  const a = name('agent', agent);
  const { index } = await readStore(cwd, a);
  // `repo` is stamped on a tier-1 read and on nothing else: a note is about one
  // codebase, so "has anyone ever read these" has a different answer per checkout, and
  // a pooled count would put another repo's reading on this repo's screen.
  recordRead({ by: reader(by), tier: 'notes', subject: a, repo: cwd, hit: Object.keys(index).length > 0 });
  return index;
}

/**
 * Convert one agent's store in `dir` to one blob per note, and prove nothing was lost.
 *
 * The first write converts a store anyway; this exists so every store can be converted
 * up front and *checked*, which a write never is. Before the commit is attempted, the new
 * tree is read back note by note and held against the legacy file: the same key set, and
 * for every key the same envelope and the same stored bytes. Anything else throws and
 * nothing is committed. It is a compare-and-swap like every write, so a note that lands
 * while this runs is not dropped — this loses the race, re-reads, and converts that.
 *
 * `{ agent, from, notes, commit }` — `from` is the layout it found, and a store already
 * converted (or never written) is `commit: null`, not an error. `apply: false` builds and
 * checks the tree and stops short of `update-ref`.
 */
export async function migrateNotes(dir, agent, { apply = true } = {}) {
  const a = name('agent', agent);
  const cwd = await mainCheckout(dir);
  return cas(8, async () => {
    const tip = await notesTip(cwd, a);
    const store = await readStore(cwd, a);
    if (store.layout !== 'legacy') return { agent: a, from: store.layout, notes: Object.keys(store.index).length, commit: null };

    const shas = await blobsFor(cwd, store.bodies);
    const tree = await writeStore(cwd, shas, store.index);

    const back = await readBlobStore(cwd, await lsTree(cwd, tree), { bodies: true });
    const want = Object.keys(store.bodies).sort();
    const got = Object.keys(back.bodies).sort();
    if (want.join('\n') !== got.join('\n')) {
      throw new Error(`migrate ${a}: ${want.length} notes in, ${got.length} out — refusing to commit`);
    }
    const blobs = await readBlobs(cwd, [...back.shas.values()]);
    for (const k of want) {
      if (JSON.stringify(back.bodies[k]) !== JSON.stringify(store.bodies[k]) || !blobs.get(back.shas.get(k)).equals(json(store.bodies[k]))) {
        throw new Error(`migrate ${a}: note ${k} did not survive byte for byte — refusing to commit`);
      }
    }
    if (!apply) return { agent: a, from: 'legacy', notes: want.length, commit: null, tree };
    const { commit } = await commitToRef(
      cwd,
      notesRef(a),
      tree,
      `migrate ${a}: notes.json → notes/<key>.json + index.json (${want.length} notes)`,
      { expect: tip }
    );
    return { agent: a, from: 'legacy', notes: want.length, commit };
  });
}

/* ------------------------------------- pushing a note at a session that never asked */

/**
 * The read the daemon makes, which is the one read that has to name a directory.
 *
 * Every other tier-1 call resolves its store from `process.cwd()`, and the note beside
 * `workingRepo` is emphatic about why: an agent handed a path puts that path in its
 * memory, its prompts and its habits, and the indirection the top of this file is about
 * is gone within a day. The daemon is the exception that rule was never about — it is
 * not standing in the repo it is opening a session in, and it never will be, because it
 * opens sessions in four of them from one process. lib/foundation.js draws the same line
 * in the same place: `effective(dir, agent)` for the daemon, and no `dir` anywhere an
 * agent can reach.
 *
 * Tolerant in both directions, unlike `notes`. A workspace that is not a git repo, a ref
 * that has never been written, a tree this version cannot parse — all of them mean "this
 * repo has nothing to tell you", and none of them is worth failing to open a session
 * over. `notes` throws on a missing repo because a person typed the command and wants to
 * know; nothing is reading this one.
 */
export async function notesIn(dir, agent) {
  try {
    // Every body, in one `cat-file --batch`. The brief no longer comes through here — it
    // uses `notesFor`, which chooses from the index — but the b7e tools that score a path or
    // a draft against the whole store still do.
    return (await readStore(await mainCheckout(dir), name('agent', agent), { bodies: true })).bodies;
  } catch {
    return {};
  }
}

/* ------------------------------ choosing notes for a bead from the index (bc-u1ltu.3) */

/**
 * A path glob as a regular expression: `**` any depth, `*` within one segment, `?` one
 * character. A glob also matches everything under it, so a scope of `lib/` or `lib` covers
 * `lib/memory.js` — a note about a directory is about the files in it.
 */
function globRe(glob) {
  let re = '';
  const g = String(glob).trim().replace(/^\.\//, '').replace(/\/+$/, '');
  for (let i = 0; i < g.length; i += 1) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      re += '.*';
      i += 1;
      if (g[i + 1] === '/') i += 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}(?:/.*)?$`);
}

/** Does any of a note's scope globs cover any of these paths? */
export const inScope = (scope, paths) => (scope || []).some((g) => paths.some((p) => globRe(g).test(p)));

/**
 * The paths a bead names: anything with a slash in it, or a filename with an extension a
 * repo here is made of. What a bead will *touch* is unknown when its brief is written, so
 * what it names is the best evidence there is — and a bead that names `lib/memory.js` is
 * the bead a note scoped to `lib/memory.js` was written for.
 */
const PATHISH = /[A-Za-z0-9_.@-]*\/[A-Za-z0-9_.@/*-]+|[A-Za-z0-9_-]+\.(?:m?js|cjs|ts|tsx|json|md|html|css|sh|py|yml|yaml|swift|kt)\b/g;
export const beadPaths = (bead) =>
  [...new Set((beadText(bead).match(PATHISH) || []).map((p) => p.replace(/^\.\//, '').replace(/[.,:;)]+$/, '')))].filter(Boolean);

/**
 * Which notes a session about this bead is handed, chosen from the index alone. Pure, like
 * `relevantNotes`, which it replaces for the brief.
 *
 * Three reasons a note is chosen, ranked in this order:
 *
 * 1. **It names the bead**, its parent or a sibling (`refs`). This is the most precise
 *    signal the store has, the same one `relevantNotes` ranked first.
 * 2. **Its scope covers a path the bead names.** This is the signal bc-u1ltu.2 gave notes
 *    so that they reach the sessions working where they apply.
 * 3. **Its key, summary and tags read like the bead**, above `floor`. This is the same
 *    similarity as before, over the index row rather than the whole body.
 *
 * `reads` (key → reads in the last 30 days) supplies the separate most-read list. It never
 * displaces a chosen note, and a chosen note is not listed twice.
 */
export function pickNotes(index, bead, { reads = new Map(), keep = 4, popular = 10, floor = RELEVANT } = {}) {
  const ids = family(bead);
  const want = tokens(beadText(bead));
  const paths = beadPaths(bead);
  const chosen = Object.entries(index || {})
    .map(([key, row]) => {
      const refs = row?.refs || [];
      const named = ids.some((id) => refs.some((r) => r === id || r.startsWith(`${id}.`)) || key.toLowerCase().includes(id));
      const scoped = paths.length > 0 && inScope(row?.scope, paths);
      const text = `${key.replace(/-/g, ' ')} ${row?.summary || ''} ${(row?.tags || []).join(' ')}`;
      return { key, named, scoped, score: similarity(want, tokens(text)), at: row?.at || '' };
    })
    .filter((n) => n.named || n.scoped || n.score >= floor)
    .sort(
      (a, b) =>
        Number(b.named) - Number(a.named) ||
        Number(b.scoped) - Number(a.scoped) ||
        b.score - a.score ||
        String(b.at).localeCompare(String(a.at)) ||
        a.key.localeCompare(b.key)
    )
    .slice(0, keep)
    .map((n) => ({ key: n.key, why: n.named ? 'names-bead' : n.scoped ? 'scope' : 'similar', score: n.score }));
  const hot = [...reads]
    .filter(([k]) => k in (index || {}) && !chosen.some((c) => c.key === k))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, popular)
    .map(([key, n]) => ({ key, reads: n }));
  return { chosen, popular: hot };
}

/**
 * Reads by key of one agent's notes in one repo over the last `days`, from the read log.
 * Only hits count, since a miss is a key nobody could read. The daemon's own quoting of a
 * note is not in the log (see `notesIn`), so these are reads agents chose to make.
 */
export function noteReads(repo, agent, { days = 30, now = Date.now() } = {}) {
  const since = now - days * 86400000;
  const counts = new Map();
  for (const e of readLog({ limit: 200000 })) {
    if (e.tier !== 'notes' || !e.key || !e.hit || e.repo !== repo || e.subject !== agent) continue;
    if (!(Date.parse(e.at) >= since)) continue;
    counts.set(e.key, (counts.get(e.key) || 0) + 1);
  }
  return counts;
}

/**
 * What a brief is handed about a repo's notes: the daemon's read, naming a directory for
 * the reason `notesIn` does, and tolerant the same way. It never loads the whole store.
 * It reads the index, chooses with `pickNotes`, and opens only the chosen notes' blobs.
 * The exception is an index older than this code, which is read from the bodies until the
 * next write rebuilds it.
 *
 * `{ selected: { key: entry }, why: { key: reason }, popular: [{ key, reads, summary }],
 * total }`, which `notesBrief` draws.
 */
export async function notesFor(dir, agent, bead, opts = {}) {
  try {
    const cwd = await mainCheckout(dir);
    const a = name('agent', agent);
    let store = await readStore(cwd, a);
    if (store.stale) store = await readStore(cwd, a, { bodies: true });
    const { chosen, popular } = pickNotes(store.index, bead, { reads: noteReads(cwd, a), ...opts });
    let bodies = store.bodies;
    if (!bodies) {
      const blobs = await readBlobs(cwd, chosen.map((c) => store.shas.get(c.key)).filter(Boolean));
      bodies = Object.fromEntries(chosen.map((c) => [c.key, parse(blobs.get(store.shas.get(c.key)))]));
    }
    return {
      selected: Object.fromEntries(chosen.filter((c) => bodies[c.key]).map((c) => [c.key, bodies[c.key]])),
      why: Object.fromEntries(chosen.map((c) => [c.key, c.why])),
      popular: popular.map((p) => ({ ...p, summary: store.index[p.key]?.summary || '' })),
      total: Object.keys(store.index).length,
    };
  } catch {
    return { selected: {}, why: {}, popular: [], total: 0 };
  }
}

/**
 * `notes --search <words>`: an in-process text match over the index, with no bodies and
 * no embeddings. Each word is matched against the key, summary and tags. A note is ranked
 * by how many of the words it matches, and a note that matches none is not returned.
 * Ties go to the note read most in the last 30 days, then to the newest.
 *
 * Embeddings were considered and left out. At about 1,000 notes per store a substring
 * match over 160-character summaries is instant, and it gives the same answer every time.
 * Revisit it only past about 10,000 notes (the pragma, bc-u1ltu).
 */
export async function searchNotes(agent, words, { by, limit = 20, archived = false } = {}) {
  const a = name('agent', agent);
  const cwd = await workingRepo();
  const terms = [...new Set(String(words ?? '').toLowerCase().split(/\s+/).filter(Boolean))];
  if (!terms.length) throw new Error('usage: notes --search <words>');
  const { index } = await readStore(cwd, a, archived ? { ref: archiveRef(a) } : {});
  const reads = noteReads(cwd, a);
  const found = Object.entries(index)
    .map(([key, row]) => {
      const hay = `${key} ${row.summary || ''} ${(row.tags || []).join(' ')}`.toLowerCase();
      return { key, ...row, matched: terms.filter((t) => hay.includes(t)).length, reads: reads.get(key) || 0 };
    })
    .filter((r) => r.matched > 0)
    .sort((x, y) => y.matched - x.matched || y.reads - x.reads || String(y.at).localeCompare(String(x.at)))
    .slice(0, limit);
  recordRead({ by: reader(by), tier: 'notes', subject: a, repo: cwd, hit: found.length > 0 });
  return found;
}

/* ------------------------------------ retiring a note by evidence (bc-u1ltu.4) */

/**
 * Where an archived note goes: `refs/beadcause/agents-archive/<agent>`, same layout as the
 * live store.
 *
 * Not `refs/beadcause/agents/<agent>/archive`, which the pragma named: git cannot have
 * that. `refs/beadcause/agents/worker` is a ref, a file under `.git/refs`, and a ref
 * underneath it would need the same path to be a directory. `update-ref` refuses it
 * ("'refs/beadcause/agents/worker' exists; cannot create
 * 'refs/beadcause/agents/worker/archive'"). A sibling prefix keeps the archive one
 * `for-each-ref` away, and keeps it out of `refs/beadcause/agents/`, which is where the
 * migration and the census look for live stores.
 */
export const ARCHIVE_PREFIX = 'refs/beadcause/agents-archive';
const archiveRef = (agent) => `${ARCHIVE_PREFIX}/${agent}`;

/** A note unread and unverified this long is stale, whatever else is true of it. */
export const STALE_DAYS = 30;

/**
 * Backticked identifiers a note cites as code: `camelCase`, `snake_case` or `name()`. Plain
 * backticked words are skipped, because `worker` or `main` are names in prose, not functions
 * that can disappear.
 */
const CITED_NAME = /`([A-Za-z_$][A-Za-z0-9_$]{3,})(?:\(\))?`/g;
const citedNames = (text) =>
  [...new Set([...String(text).matchAll(CITED_NAME)].map((m) => m[1]).filter((n) => /[a-z][A-Z]|_/.test(n)))];

/**
 * Relative paths a note cites that this repo would contain: a slash, an extension, and a
 * first segment that is a top-level entry at HEAD. That last rule is what keeps
 * `~/.config/beadcause/…`, `/home/…`, URLs and other repos' paths from being called
 * "gone". They were never this repo's to lose.
 */
const citedPaths = (text, roots) =>
  [...new Set(String(text).match(/[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@-]+)+/g) || [])]
    .map((p) => p.replace(/[.,:;)]+$/, ''))
    .filter((p) => /\.[a-z]{1,5}$/i.test(p) && roots.has(p.split('/')[0]));

/**
 * Which notes in this repo's store are stale, and why. Read-only.
 *
 * A note is stale for any of three reasons, each checked against HEAD of the main checkout
 * or against the read log:
 *
 * - **a scope glob that matches nothing at HEAD**: the code it was about is gone;
 * - **a cited path that is gone**, or **a cited `functionName` that appears nowhere at
 *   HEAD**: the claim names something that no longer exists;
 * - **no read, no verify and no rewrite in `STALE_DAYS` days**: nobody has needed it or
 *   stood behind it for a month.
 *
 * The third is the blunt one. It is here because the pragma asks for it, and because a
 * note that nobody opens is not doing its job whatever it says. `note --verify` is how a
 * session that checked a note keeps it off this list.
 *
 * `[{ key, reasons: [string], evidence, unused }]`, sorted by key. `evidence` is true when
 * one of the first two reasons applies, and `unused` when the third does.
 */
export async function staleNotes(dir, agent, { now = Date.now(), days = STALE_DAYS } = {}) {
  const cwd = await mainCheckout(dir);
  const a = name('agent', agent);
  const store = await readStore(cwd, a, { bodies: true });
  const files = (await ok(git(cwd, ['ls-tree', '-r', '--name-only', 'HEAD']))) || '';
  const paths = files.split('\n').filter(Boolean);
  const have = new Set(paths);
  for (const p of paths) for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) have.add(p.slice(0, i));
  const roots = new Set(paths.map((p) => p.split('/')[0]));

  // "Gone" means *was here and was deleted*, not merely "not here". A note may cite an
  // example path (`public/x.js`), or a file on a branch that has not merged yet. Neither
  // is evidence the note is stale. Every path HEAD's history ever deleted, in one pass,
  // with renames counted as deletes: the old name is what the note cites.
  const deleted = new Set(
    ((await ok(git(cwd, ['log', '--format=', '--name-only', '--no-renames', '--diff-filter=D', 'HEAD']))) || '')
      .split('\n')
      .filter(Boolean)
  );
  const cites = {};
  for (const [key, entry] of Object.entries(store.bodies || {})) {
    const text = stringify(entry?.value ?? '');
    cites[key] = { paths: citedPaths(text, roots), names: citedNames(text) };
  }
  // Every identifier at HEAD, once, as a set. Asking HEAD for the cited names directly is
  // the obvious shape and the slow one: 243 names as `-F -w` patterns took 71 seconds
  // against this repo and blew the 30-second git timeout, which read as "found nowhere" for
  // every name in the batch. One pass over every token is about 330 ms and 18 MB, and gives
  // the same answer. A grep that fails here leaves `present` null, so no note is called
  // stale for citing a name, because "could not look" is not "gone".
  const vocab = await ok(git(cwd, ['grep', '-h', '-o', '-I', '-E', '[A-Za-z_$][A-Za-z0-9_$]{3,}', 'HEAD']));
  const present = vocab === null ? null : new Set(vocab.split('\n'));

  const reads = noteReads(cwd, a, { days, now });
  const since = now - days * 86400000;
  const out = [];
  for (const [key, row] of Object.entries(store.index)) {
    const reasons = [];
    const gone = (row.scope || []).filter((g) => !paths.some((p) => globRe(g).test(p)));
    if (gone.length) reasons.push(`scope matches nothing at HEAD: ${gone.join(', ')}`);
    const c = cites[key] || { paths: [], names: [] };
    const lostPaths = c.paths.filter((p) => !have.has(p) && deleted.has(p));
    if (lostPaths.length) reasons.push(`cites paths gone at HEAD: ${lostPaths.join(', ')}`);
    const lostNames = present ? c.names.filter((n) => !present.has(n)) : [];
    if (lostNames.length) reasons.push(`cites names found nowhere at HEAD: ${lostNames.join(', ')}`);
    const touched = [row.at, row.verified].map((t) => Date.parse(t || '')).filter(Number.isFinite);
    const evidence = reasons.length > 0;
    const unused = !reads.get(key) && !touched.some((t) => t >= since);
    if (unused) reasons.push(`no read, verify or rewrite in ${days} days`);
    // The two kinds apart, because bc-ltgld decided them apart: the curator archives an
    // evidence-stale note on sight, and an unused one only under extra conditions.
    if (reasons.length) out.push({ key, reasons, evidence, unused });
  }
  return out.sort((x, y) => x.key.localeCompare(y.key));
}

/**
 * Move notes from the live store to the archive in one transaction, and say why.
 *
 * Each note keeps the blob it had. Its archive index row gains `archived: { at, reason }`.
 * Both refs move together (`commitToRefs`) or neither does. An archived note is out of
 * every brief, listing and search by default. It can still be read (`notes --archived`), and
 * `restoreNote` brings it back. Every move is a commit on both refs, so it can be undone.
 */
export async function archiveNotes(dir, agent, moves) {
  const cwd = await mainCheckout(dir);
  const a = name('agent', agent);
  const wanted = (moves || []).map((m) => ({ key: name('key', m.key), reason: String(m.reason || 'stale') }));
  if (!wanted.length) return { agent: a, archived: [] };

  return cas(8, async () => {
    const liveTip = await notesTip(cwd, a);
    const archTip = await refTip(cwd, archiveRef(a));
    const live = await readStore(cwd, a, { refresh: true });
    const shas = live.layout === 'legacy' ? await blobsFor(cwd, live.bodies) : new Map(live.shas);
    const arch = await readStore(cwd, a, { ref: archiveRef(a), refresh: true });
    const archShas = new Map(arch.shas);
    const archIndex = { ...arch.index };
    const index = { ...live.index };
    const at = new Date().toISOString();
    const moved = [];
    for (const { key, reason } of wanted) {
      if (!shas.has(key)) continue;
      archShas.set(key, shas.get(key));
      archIndex[key] = { ...index[key], archived: { at, reason } };
      shas.delete(key);
      delete index[key];
      moved.push(key);
    }
    if (!moved.length) return { agent: a, archived: [] };
    const subject = `archive ${a}: ${moved.length} note${moved.length === 1 ? '' : 's'} — ${clip(moved.join(', '), 60)}`;
    const [commit] = await commitToRefs(cwd, [
      { ref: notesRef(a), tree: await writeStore(cwd, shas, index), message: subject, expect: liveTip },
      { ref: archiveRef(a), tree: await writeStore(cwd, archShas, archIndex), message: subject, expect: archTip },
    ]);
    return { agent: a, archived: moved, commit };
  });
}

/** Bring an archived note back to the live store, as it was. The reverse of `archiveNotes`. */
export async function restoreNote(dir, agent, key) {
  const cwd = await mainCheckout(dir);
  const a = name('agent', agent);
  const k = name('key', key);
  return cas(8, async () => {
    const liveTip = await notesTip(cwd, a);
    const archTip = await refTip(cwd, archiveRef(a));
    const arch = await readStore(cwd, a, { ref: archiveRef(a), refresh: true });
    if (!arch.shas.has(k)) throw new Error(`no archived note ${k}`);
    const live = await readStore(cwd, a, { refresh: true });
    if (k in live.index) throw new Error(`${k} is live already — restoring would overwrite it`);
    const shas = live.layout === 'legacy' ? await blobsFor(cwd, live.bodies) : new Map(live.shas);
    shas.set(k, arch.shas.get(k));
    const { archived: _gone, ...row } = arch.index[k];
    const archShas = new Map(arch.shas);
    archShas.delete(k);
    const archIndex = { ...arch.index };
    delete archIndex[k];
    const subject = `restore ${a}.${k} from the archive`;
    const [commit] = await commitToRefs(cwd, [
      { ref: notesRef(a), tree: await writeStore(cwd, shas, { ...live.index, [k]: row }), message: subject, expect: liveTip },
      { ref: archiveRef(a), tree: await writeStore(cwd, archShas, archIndex), message: subject, expect: archTip },
    ]);
    return { agent: a, key: k, commit };
  });
}

/* ------------------------------------------------ memory health (bc-u1ltu.6) */

/** What the pragma aims for: nine reads in ten answered, seven notes in ten read monthly. */
export const HEALTH_TARGETS = Object.freeze({ hitRate: 0.9, readShare: 0.7 });

/**
 * How healthy one agent's notes in one repo are: the four numbers the pragma asks for.
 * These are the numbers the Memory tab draws.
 *
 * - **Hit rate.** Reads by key that found the key, over the last `days`. A listing or
 *   search counts too, as a hit when it returned anything.
 * - **Read share.** The share of live notes somebody read by name in the window. On
 *   2026-09-30 it was about 30% for the worker here, against a target of 70%. It is what
 *   the curator and the stale rule exist to move.
 * - **Bytes a session start loads.** A brief opens the index plus the notes it picks. It
 *   used to open the whole store. Both sizes are reported, so the difference stays visible.
 * - **Retired in the window.** Notes archived and notes superseded, counted from the
 *   ref's own commit subjects. **Promoted** counts the archived notes whose reason starts
 *   "promoted" — the reason the curator's (bc-u1ltu.5) promotion beads ask for once the
 *   rule has moved into a README section, test or lint. Archived counts them too.
 *
 * Tolerant, like `census`: a repo with no store reports zeros and nulls, not an error.
 */
export async function notesHealth(dir, agent, { now = Date.now(), days = 30 } = {}) {
  const cwd = await mainCheckout(dir);
  const a = name('agent', agent);
  const since = now - days * 86400000;
  let reads = 0;
  let hits = 0;
  const readKeys = new Set();
  for (const e of readLog({ limit: 200000 })) {
    if (e.tier !== 'notes' || e.repo !== cwd || e.subject !== a || e.hit === null || e.hit === undefined) continue;
    if (!(Date.parse(e.at) >= since)) continue;
    reads += 1;
    if (e.hit) {
      hits += 1;
      if (e.key) readKeys.add(e.key);
    }
  }
  const store = await readStore(cwd, a);
  const live = Object.keys(store.index);
  const readLive = live.filter((k) => readKeys.has(k)).length;
  const storeBytes = Object.values(store.index).reduce((n, r) => n + (r.bytes || 0), 0);
  const indexBytes =
    store.layout === 'blobs'
      ? Number((await ok(git(cwd, ['cat-file', '-s', `${notesRef(a)}:${INDEX_FILE}`])))?.trim() || 0)
      : null;
  // A promotion is a note archived with a reason that says where it went: the curator's
  // promotion beads ask for `--reason="promoted to <where>"`, and the archive keeps it.
  const { index: archIndex } = await readStore(cwd, a, { ref: archiveRef(a) });
  const promoted = Object.values(archIndex).filter(
    (r) => /^promot/i.test(String(r?.archived?.reason || '')) && Date.parse(r.archived.at) >= since
  ).length;
  let archived = 0;
  let superseded = 0;
  await adoptLegacy(cwd, a);
  for (const c of await refHistory(cwd, notesRef(a), { limit: 5000 })) {
    if (!(Date.parse(c.at) >= since)) break;
    const m = /^archive \S+: (\d+) note/.exec(c.subject || '');
    if (m) archived += Number(m[1]);
    if (/\(supersedes \S+\)/.test(c.subject || '')) superseded += 1;
  }
  return {
    days,
    layout: store.layout,
    hitRate: reads ? hits / reads : null,
    reads,
    readShare: live.length ? readLive / live.length : null,
    live: live.length,
    readLive,
    indexBytes,
    storeBytes,
    archived,
    superseded,
    promoted,
    targets: HEALTH_TARGETS,
  };
}

/**
 * Read the archive: one note by key, or the index. The `--archived` flag on `notes`, and
 * the only way into it. No brief, listing or search reaches the archive without it.
 */
export async function archivedNotes(agent, key = null, { by } = {}) {
  const a = name('agent', agent);
  const cwd = await workingRepo();
  if (key === null) {
    const { index } = await readStore(cwd, a, { ref: archiveRef(a) });
    recordRead({ by: reader(by), tier: 'notes', subject: a, repo: cwd, hit: Object.keys(index).length > 0 });
    return index;
  }
  const k = name('key', key);
  const entry = await readOne(cwd, a, k, archiveRef(a));
  recordRead({ by: reader(by), tier: 'notes', subject: a, key: k, repo: cwd, hit: entry !== null });
  return entry;
}

/* ------------------------------------------- curating a store (bc-u1ltu.5) */

/**
 * The agents that have a note store in this repo: every ref under `refs/beadcause/agents/`.
 * The archive is under a sibling prefix, so it never appears here.
 */
export async function noteAgents(dir) {
  const cwd = await mainCheckout(dir);
  const out = await ok(git(cwd, ['for-each-ref', '--format=%(refname)', `${NOTES_PREFIX}/`]));
  return String(out || '')
    .split('\n')
    .filter(Boolean)
    .map((r) => r.slice(NOTES_PREFIX.length + 1))
    .filter((a) => NAME.test(a))
    .sort();
}

/**
 * One store, whole: the index (which carries each note's `bytes`) and every body. Unlike
 * `notesIn`, it does not swallow errors. A curator that could not read the store has to
 * stop, not curate an empty one.
 */
export async function notesStore(dir, agent) {
  const store = await readStore(await mainCheckout(dir), name('agent', agent), { bodies: true });
  return { index: store.index, bodies: store.bodies || {} };
}

/**
 * Replace some notes with others in one commit: the curator's merge (many keys become one)
 * and split (one key becomes several). One commit per call, so one `git revert`-shaped
 * step undoes one action. The ref's history keeps every removed note.
 *
 * `add` is `{ key: { value, evidence, kind?, scope?, tags?, from? } }`. Each note is held to
 * the rules `note` holds a session to (cap, evidence, kind), because a curator that could
 * write what `note` refuses would rebuild the store bc-u1ltu was filed about. Refuses if a
 * key to remove is not live, or if a key to add is live and is not also being removed.
 * That is a collision, not a rewrite, and silently overwriting it would lose a note.
 */
export async function replaceNotes(dir, agent, { remove = [], add = {}, message = '' } = {}) {
  const cwd = await mainCheckout(dir);
  const a = name('agent', agent);
  const gone = [...new Set(remove.map((k) => name('key', k)))];
  const at = new Date().toISOString();
  const fresh = Object.entries(add).map(([key, n]) => {
    const k = name('key', key);
    const fields = checkNote(n?.value, n || {});
    const entry = { value: n.value, at, ...fields, verified: at };
    if (Array.isArray(n.from) && n.from.length) entry.from = n.from.map(String);
    return [k, entry];
  });
  if (!gone.length && !fresh.length) throw new Error('replaceNotes: nothing to remove and nothing to add');

  return cas(8, async () => {
    const tip = await notesTip(cwd, a);
    const store = await readStore(cwd, a, { refresh: true });
    const missing = gone.filter((k) => !(k in store.index));
    if (missing.length) throw new Error(`no note ${missing.join(', ')} to replace — the store moved under the curator`);
    const clash = fresh.map(([k]) => k).filter((k) => k in store.index && !gone.includes(k));
    if (clash.length) throw new Error(`${clash.join(', ')} is already a note and is not being replaced`);
    const shas = store.layout === 'legacy' ? await blobsFor(cwd, store.bodies) : new Map(store.shas);
    const index = { ...store.index };
    for (const k of gone) {
      shas.delete(k);
      delete index[k];
    }
    const bufs = fresh.map(([, entry]) => json(entry));
    const blobs = await hashObjects(cwd, bufs);
    fresh.forEach(([k, entry], i) => {
      shas.set(k, blobs[i]);
      index[k] = indexRow(entry, bufs[i].length, k);
    });
    const subject =
      message || `curate ${a}: ${clip(gone.join(', '), 60)} → ${clip(fresh.map(([k]) => k).join(', '), 60)}`;
    const { commit } = await commitToRef(cwd, notesRef(a), await writeStore(cwd, shas, index), subject, { expect: tip });
    return { agent: a, removed: gone, added: fresh.map(([k]) => k), commit };
  });
}

/**
 * Words distinctive enough to mean something when a bead and a note share one.
 *
 * Four characters and up, and the shape deliberately keeps `.`, `/`, `-` and `_` inside
 * a token: `lib/session.js`, `test/browse.mjs`, `bc-rk2o.1` and `warm-check` are exactly
 * the tokens that carry the signal, and a tokeniser that split them into `lib`, `session`
 * and `js` would match every note in the store against every bead.
 *
 * The stop list is short and is about *this* corpus rather than about English. Agents
 * writing notes for beadcause say "beadcause", "bead" and "session" constantly, on both
 * sides, so those words score every pair alike and are worth exactly nothing.
 */
const TOKEN = /[a-z0-9][a-z0-9._/-]{3,}/g;
const NOISE = new Set(
  (
    'that this with from have which when what they them then than there their because would could should ' +
    'into only other same been does said about after before being every never still thing things work ' +
    'working worked make makes made more most much some such over under without while also like just even ' +
    'back both each here where will were your yours you one two ones beadcause adam bead beads session ' +
    'sessions agent agents note notes memory'
  ).split(' ')
);

// Exported, rather than kept module-private like `family` and `beadText` below: lib/b7enotes.js
// (bc-khoe.43) needs the same path-shaped tokeniser and the same cosine to score a note
// against a *file path* rather than a bead, and duplicating either would let the two drift —
// a note that scores 1.61 here and 1.59 there because somebody tuned one copy is a bug nobody
// would think to look for.
export function tokens(text) {
  const out = new Set();
  for (const raw of String(text ?? '').toLowerCase().match(TOKEN) || []) {
    const t = raw.replace(/[._/-]+$/, '');
    if (t.length >= 4 && !NOISE.has(t)) out.add(t);
  }
  return out;
}

/**
 * How much two bags of words are about the same thing: cosine over sets, times ten.
 *
 * The normalisation is the whole of why this is not a raw count. A long note matches
 * more of everything — `authorization-is-process-wide` shares 74 raw tokens with the
 * longest bead in this tracker and 18 with a bead about running the tests, and on raw
 * counts it outranks the note that is actually about running the tests. Dividing by the
 * geometric mean of the two sizes makes the number a *proportion*, which is comparable
 * between a two-line note and a twenty-line one and — the part that matters for the
 * floor below — between one repo's store and another's.
 */
export function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  return (10 * shared) / Math.sqrt(a.size * b.size);
}

/**
 * The ids a note could name that would make it about this bead.
 *
 * Its own, and its parent's — `bc-goo.11` also answers to `bc-goo`, which is the dotted
 * convention beads itself uses and needs no extra field to derive. Matched as a
 * substring, so a note naming `bc-rk2o.2-.5` is found by every child in that range, and a
 * note naming one sibling is found by the others. That last one is looser than it looks
 * on paper and is deliberate: the sibling of a bead is nearly always the same corner of
 * the same file.
 */
function family(bead) {
  const id = String(bead?.id ?? '').trim();
  const ids = new Set();
  if (id) ids.add(id.toLowerCase());
  const parent = String(bead?.parent ?? '').trim() || (id.includes('.') ? id.slice(0, id.indexOf('.')) : '');
  if (parent) ids.add(parent.toLowerCase());
  return [...ids];
}

/** Everything about a bead that is words, in the order it was written. */
const beadText = (bead) =>
  [
    bead?.title,
    bead?.description,
    bead?.acceptance_criteria,
    bead?.acceptance,
    bead?.design,
    bead?.notes,
    (bead?.labels || []).join(' '),
  ]
    .filter(Boolean)
    .join('\n');

/** A note similar to nothing scores about 1.0 here; the right note scores 2 to 5. */
export const RELEVANT = 1.6;

/**
 * Which of this repo's notes a session about this bead should be handed, ranked.
 *
 * Pure, and separate from the rendering below, because the rule is the decision and the
 * wording is not — this is the part worth a test that does not go near git.
 *
 * Two signals, and they are not the same kind of thing:
 *
 * - **A note that names the bead.** Ranked first, unconditionally, because the precision
 *   is as near perfect as this gets: an agent writing `Bead: bc-u4na` at the end of a
 *   note is saying "this is what that bead was about" in the only vocabulary both sides
 *   share. It is a real convention rather than a hoped-for one — nineteen of the twenty
 *   notes in this repo's store name at least one bead — and it rescues precisely the
 *   cases similarity misses, where a note is about a bead's *subject* in words the bead
 *   itself never uses. `warm-check-is-the-refresh-gate` says "run it for bc-rk2o.2-.5
 *   too" and scores 0.9 against bc-rk2o.3, i.e. noise, on words alone.
 * - **A note that reads like the bead.** Everything else, by similarity, above `RELEVANT`
 *   and no further. The floor is not a tuning knob dressed up as a constant: the score is
 *   ten times a cosine, the noise floor across forty real beads sits at about 1.0 and the
 *   correct note scores 2.0 to 4.7, so 1.6 is the gap between two populations rather than
 *   a percentile of one. An unrelated bead — one about filling in timesheets — tops out
 *   at 1.03 and is handed nothing, which is the case that has to keep working: a section
 *   that is noise on a Tuesday is a section nobody reads on Wednesday.
 *
 * `keep` and `chars` are both real limits and the smaller of them wins. A note is taken
 * whole or not at all — a trap clipped mid-sentence is a trap you have been told about
 * and cannot act on — except for the highest-ranked one, which is taken however big it
 * is, because a budget that can silently drop the single most relevant note in the store
 * is worse than a long section.
 */
export function relevantNotes(all, bead, { keep = 4, chars = 4500, floor = RELEVANT } = {}) {
  const ids = family(bead);
  const want = tokens(beadText(bead));

  const ranked = Object.entries(all || {})
    .map(([key, entry]) => {
      const value = String(entry?.value ?? '');
      const named = ids.some((id) => `${key} ${value}`.toLowerCase().includes(id));
      return { key, value, at: entry?.at ?? '', named, score: similarity(want, tokens(`${key.replace(/-/g, ' ')} ${value}`)) };
    })
    .filter((n) => n.value && (n.named || n.score >= floor))
    // Named first; then most alike; then newest, which only decides between two notes
    // that are equally about the bead and is there so the order never depends on the
    // order git happened to hand the keys back. `at` is still only millisecond
    // resolution — two notes written by the same automated pass can tie on it too —
    // so `key` breaks that remaining tie rather than falling back to object order.
    .sort(
      (a, b) =>
        Number(b.named) - Number(a.named) ||
        b.score - a.score ||
        String(b.at).localeCompare(String(a.at)) ||
        a.key.localeCompare(b.key)
    );

  const out = [];
  let spent = 0;
  for (const note of ranked) {
    if (out.length >= keep) break;
    if (out.length && spent + note.value.length > chars) continue;
    out.push(note);
    spent += note.value.length;
  }
  return out;
}

/**
 * The nearest things already on file to some new prose — `relevantNotes`' question,
 * generalised from "which of these notes fits this *bead*" to "which of these
 * already-filed entries reads like this *text*", and from tier 1 alone to every store an
 * agent can write into. Built for `bin/b7e-known` (bc-xl7n.112): the prose an agent is
 * about to file as a note, a remember or a debrief, checked against what is already
 * there before it becomes a fourth near-duplicate key.
 *
 * `candidates` is store-agnostic on purpose — `{ store, key, value, at }`, `key` null for
 * a debrief entry, which has none to update in place. The caller assembles it from
 * whichever of `recallDetail`/`notesIn`/`readDebriefs` apply; this function never touches
 * a ref itself, and it is pure, exactly as `relevantNotes` is and for the same reason —
 * the scoring rule is the part worth a test that goes nowhere near git.
 *
 * Same tokenizer, same `similarity`, same validated floor (`RELEVANT`) `relevantNotes`
 * uses — a key's own words count towards its text, the way a note's key does there, so a
 * key like `sw-cache-version-conflicts` still counts `cache`/`version`/`conflicts` even
 * when the prose being checked never quotes the value verbatim.
 */
export function nearestEntries(candidates, text, { keep = 5, floor = RELEVANT } = {}) {
  const want = tokens(text);
  return (candidates || [])
    .map((c) => ({ ...c, score: similarity(want, tokens(`${String(c.key || '').replace(/-/g, ' ')} ${c.value}`)) }))
    .filter((c) => c.value && c.score >= floor)
    .sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)))
    .slice(0, keep);
}

/**
 * The section a work brief carries, or nothing at all.
 *
 * **Push and pull, not push instead of pull.** `memoryBrief` already tells every agent to
 * check `notes` before it starts, and that line stays: it costs nothing, and it is the
 * only thing that works for the notes this selection did not pick. What it does not do is
 * happen — an agent that has to remember to run a command before it has read anything
 * mostly does not, and a capability nobody exercises is indistinguishable from one that
 * was never built. So the daemon puts the likely ones in front of it and leaves the rest
 * one command away.
 *
 * **The index line is what makes the cap honest.** Bodies are capped and always will be;
 * the list of keys is not, so no note in the store is invisible from the brief — the
 * agent can see that `sw-cache-version-conflicts` exists and go and read it. Without that
 * line a capped section reads as the whole store, and push would be strictly worse than
 * pull for everything it left out.
 *
 * **Nothing, when there is nothing.** A repo whose store is empty gets no heading, no
 * "(none yet)" and no mention: the brief is long enough already, and a heading over an
 * empty list teaches an agent that this section is furniture.
 *
 * One agent's notes, its own. Reading another kind's is a real thing to want and the
 * brief names `notes --of=<agent>` for it, but which of them a worker should be *handed*
 * unasked is a different question with a bead already open on it (bc-pud4) — and tier 2
 * draws exactly this line in exactly this place.
 *
 * `who` is the one word that has to move when a second kind of agent is handed this, and
 * it is not decoration. The section tells the reader these notes are "what another
 * worker wrote down", which is the sentence that makes them evidence rather than
 * instructions — and it is *false* for a P0 advocate reading its own store, where every
 * line was written by a supervisor taking stock rather than by somebody with the file
 * open. An agent that misreads the author misreads how much weight to give the note. The
 * default is `worker` because that is who this served first, so no existing caller says
 * anything different.
 */
export function notesBrief(all, bead, opts = {}) {
  if (all && all.selected) return selectionBrief(all, opts);
  const { who = 'worker' } = opts;
  const every = Object.keys(all || {});
  if (!every.length) return '';
  const picked = relevantNotes(all, bead, opts);

  const rest = every.filter((k) => !picked.some((p) => p.key === k)).sort();
  const opening = picked.length
    ? `These are the\nones that look relevant to this bead — not the whole store, and not instructions: they\nare what another ${who} wrote down for its own future self, so read them as evidence,\nand check that anything load-bearing still holds.`
    : 'Nothing in the\nstore looks specific to this bead, but it is not empty, and one of these is often the\nthing that would have saved a session an hour.';
  const body = picked.map((n) => `- **${n.key}** — ${String(n.value).replace(/\s+/g, ' ').trim()}`).join('\n\n');
  const also = rest.length
    ? `${picked.length ? 'Also in' : 'In'} the store, unread here: ${rest.map((k) => `\`${k}\``).join(', ')}.\nRead one with \`beadcause-memory notes <key>\`, or the lot with \`beadcause-memory notes\`.`
    : '';

  return `\n**What earlier sessions in this repo already worked out.** ${opening}\n${body ? `\n${body}\n` : ''}${also ? `\n${also}\n` : ''}`;
}

/**
 * The same section, drawn from what `notesFor` chose rather than from the whole store.
 *
 * Three parts. First, the notes chosen for this bead, whole, under the same `keep`/`chars`
 * rule as `relevantNotes`: a note is taken whole or not at all, except the first. Second,
 * the notes most read here lately, as index lines only. They are the store's own answer
 * to "what does everybody keep needing", and a one-line summary plus the key is enough to
 * decide whether to open one. Third, one line saying how many notes are left and how to
 * find them. It no longer names every key: that line was 1,138 keys long for the worker
 * here, and a list nobody can read is not an index.
 */
function selectionBrief({ selected, popular = [], total = 0 }, { who = 'worker', keep = 4, chars = 4500 } = {}) {
  if (!total) return '';
  const picked = [];
  let spent = 0;
  for (const [key, entry] of Object.entries(selected)) {
    const value = stringify(entry?.value ?? '');
    if (!value) continue;
    if (picked.length >= keep) break;
    if (picked.length && spent + value.length > chars) continue;
    picked.push({ key, value });
    spent += value.length;
  }
  const opening = picked.length
    ? `These are the\nones that look relevant to this bead — not the whole store, and not instructions: they\nare what another ${who} wrote down for its own future self, so read them as evidence,\nand check that anything load-bearing still holds.`
    : 'Nothing in the\nstore looks specific to this bead, but it is not empty, and one of these is often the\nthing that would have saved a session an hour.';
  const body = picked.map((n) => `- **${n.key}** — ${n.value.replace(/\s+/g, ' ').trim()}`).join('\n\n');
  const hot = popular.filter((p) => !picked.some((n) => n.key === p.key));
  const read = hot.length
    ? `Most read here in the last 30 days, one line each:\n\n${hot.map((p) => `- \`${p.key}\` — ${p.summary}`).join('\n')}`
    : '';
  const left = total - picked.length - hot.length;
  const also =
    left > 0
      ? `${left} more ${left === 1 ? 'note is' : 'notes are'} in the store. Find them with \`beadcause-memory notes --search <words>\`,\nread one with \`beadcause-memory notes <key>\`, or list them all with \`beadcause-memory notes\`.`
      : '';
  return `\n**What earlier sessions in this repo already worked out.** ${opening}\n${body ? `\n${body}\n` : ''}${read ? `\n${read}\n` : ''}${also ? `\n${also}\n` : ''}`;
}

/**
 * There is deliberately no tier-1 roster command.
 *
 * `agents` answers "which kinds of agent have a memory" out of tier 2's tree, and the
 * union across both stores was the obvious next step until the cost showed up: the
 * union depends on which repo the process happens to be standing in, so `agents` would
 * answer differently from two worktrees and its test would assert whatever this Mac
 * happens to have noted. A kind you can name still reads with `notes --of=<kind>`, and
 * `git for-each-ref refs/beadcause/agents/` is the answer for a human who needs the
 * list. Untold capabilities are this file's recurring bug; an untellable one is worse.
 */

/* --------------------------------------------------- tier 4: what this run was like */

/**
 * The third store, and the first one that is about a *run* rather than about knowledge.
 *
 * Tiers 1 and 2 are both answers to "what is still true next week" — that is the question
 * `memoryBrief` uses to choose between them, and it is exactly the question that rules out
 * the most valuable thing a session knows at the moment it ends: *what happened this
 * time*. The dead end that was not obvious, the file that turned out to be the real one,
 * the check that already passes so the next run need not re-derive it. None of that is a
 * lesson about the codebase and none of it follows the agent into another repo; it is a
 * report on one attempt at one bead, and until this existed there was nowhere to put it,
 * so it was written as a note that was false a week later or not written at all.
 *
 * **Where it ends up is the session archive, not a ref of its own.** lib/sessionlog.js
 * already keeps one tree per finished session at `refs/beadcause/sessions/<bead>` —
 * `meta.json`, `session.log`, sometimes `transcript.jsonl` — and a debrief is the fourth
 * file in exactly that tree, `memory.md`. It is already served (`/api/session-archive`
 * allows the name) and already drawn (the archived-session page leads with it), so the
 * durable home for this was built before the writer was.
 *
 * **So why a staging ref at all.** Because the archive commit does not exist while the
 * session is running, and cannot: it records the outcome, the commits and the transcript,
 * none of which are known until the window is gone. The agent writes at the one moment it
 * knows the most, and `archiveSession` folds what it wrote into the tree minutes later.
 * `refs/beadcause/debrief/<bead>` is the few minutes in between and nothing more — it is
 * consumed and deleted by the archive, and a repo whose daemon is keeping up has none of
 * these refs at all.
 *
 * **Keyed by bead, because that is the one name both sides know.** The agent cannot key
 * by session: it does not know its own Claude session uuid, and asking it to find out
 * would be asking it to name a path, which is what the top of this file refuses. The bead
 * is in its window title, its branch, its prompt and the daemon's worker record, and
 * `BEADCAUSE_BEAD` is stamped into the session by the spawner for the same reason
 * `BEADCAUSE_AGENT` is — an agent that could set it could file its report against
 * somebody else's bead, and the write would look exactly like theirs.
 *
 * **Writes append.** Two calls in one run are two things learned, not a correction of the
 * first, and there is no key here to overwrite by. That is the difference from the other
 * two stores and it follows from what this one is: `note` and `remember` hold a current
 * belief, a debrief holds what happened, and what happened does not get edited.
 *
 * **A staged debrief that was never archived rides along with the next run on that bead**,
 * carrying its own timestamp and agent. That is the honest failure mode of a store that is
 * consumed by something else: if the daemon was down when the window closed there is no
 * archive to fold it into, and the choice is between losing it and attributing it to the
 * next session's commit. It is stamped, so a reader can see it is older than the session
 * it arrived with, and nothing here silently deletes an agent's writing to keep a record
 * tidy.
 */
export const DEBRIEF_PREFIX = 'refs/beadcause/debrief';

const debriefRef = (bead) => `${DEBRIEF_PREFIX}/${bead}`;
const DEBRIEF_FILE = 'debrief.json';

/**
 * A bead id, as something that is safe as a ref component.
 *
 * Deliberately the same `name()` refusal the agent and key names get, rather than a bead
 * grammar of its own: `bc-nib3.4` and `cl-a1b2` pass it, and the ids this would reject are
 * the ones that must not become a ref path anyway. `..` is excluded by `name` because git
 * refuses it in a ref, and the check is worth having twice.
 */
const beadName = (bead) => name('bead', bead);

/** Everything staged for one bead, as stored. `[]` when nothing has been written. */
async function readStaged(cwd, bead) {
  const raw = await readRefFile(cwd, debriefRef(bead), DEBRIEF_FILE);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.entries) ? parsed.entries : [];
  } catch {
    // The same tolerance the other two stores show a tree they cannot parse, and here it
    // matters more: this is read by `archiveSession`, and a session must still archive
    // when the one thing it cannot read is an optional file.
    return [];
  }
}

/**
 * Leave a report on the run that is happening now.
 *
 * `agent` and `bead` come from the environment the spawner stamped, never from the
 * agent's own argument list — see the note above. The store is the repo the process is
 * standing in, resolved exactly as tier 1 resolves it, so a write from a worktree lands
 * where the daemon will look for it from the main checkout.
 */
export async function debrief(agent, bead, text) {
  const a = name('agent', agent);
  const b = beadName(bead);
  const body = String(text ?? '').trim();
  if (!body) throw new Error('a debrief with nothing in it is not a debrief — say what happened, or say nothing');
  const cwd = await workingRepo();

  return cas(8, async () => {
    const tip = await refTip(cwd, debriefRef(b));
    const entries = await readStaged(cwd, b);
    entries.push({ at: new Date().toISOString(), agent: a, text: body });
    const tree = await writeTree(cwd, [[DEBRIEF_FILE, json({ bead: b, entries })]]);
    const { commit } = await commitToRef(cwd, debriefRef(b), tree, `debrief ${b} by ${a}: ${clip(body)}`, {
      expect: tip,
    });
    return { agent: a, bead: b, commit, repo: cwd, entries: entries.length };
  });
}

/**
 * Every bead with a report still staged — the other half of `archivedBeads`.
 *
 * The candidate list for a read has to come from both places, and for most of tier 4's
 * life it came from the archive alone. That made a report unreadable for exactly as long
 * as it was pending: the write said `debriefed <bead>` and the read a second later said no
 * run had left one, because `archivedBeads` cannot name a bead whose only debrief is a
 * staging ref. A reader that says "the store is empty" over a report that exists is worse
 * than one that says "this is pending", and a session that never gets archived — a
 * resolver, a question window, a crash — turned "for as long as it is pending" into
 * "for ever". See `debriefBeads` in lib/sessionlog.js, which unions the two.
 *
 * Tolerant in the same way `archivedBeads` is, and for the same reason: a directory that
 * is not a checkout, a repo where nobody has ever written one, a git that would not answer
 * all mean "nothing is staged here", and not one of them is worth failing a read over.
 */
export async function stagedBeads(dir) {
  const cwd = await ok(mainCheckout(dir));
  if (!cwd) return new Set();
  // Trailing slash for the reason `topics` gives: without it this matches a ref *named*
  // refs/beadcause/debrief and nothing underneath it.
  const out = await ok(git(cwd, ['for-each-ref', '--format=%(refname)', `${DEBRIEF_PREFIX}/`]));
  if (!out) return new Set();
  return new Set(
    out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((ref) => ref.slice(DEBRIEF_PREFIX.length + 1))
      .filter(Boolean)
  );
}

/**
 * What is staged for a bead, and the ref tip it was read at — the daemon's read.
 *
 * Names a directory for the same reason `notesIn` does, and is tolerant in the same way:
 * a workspace that is not a repo, a ref never written, a tree this version cannot parse
 * all mean "nothing was staged", and not one of them is worth failing an archive over.
 *
 * The tip comes back with the entries because the caller is about to *consume* them, and
 * a consumer that deletes without naming what it read deletes whatever arrived while it
 * was working. See `clearDebrief`.
 */
export async function stagedDebrief(dir, bead) {
  try {
    const cwd = await mainCheckout(dir);
    const b = beadName(bead);
    const tip = await refTip(cwd, debriefRef(b));
    if (!tip) return { entries: [], tip: null };
    return { entries: await readStaged(cwd, b), tip };
  } catch {
    return { entries: [], tip: null };
  }
}

/**
 * Drop what was staged, having taken it — and only if nothing arrived meanwhile.
 *
 * `tip` is the value `stagedDebrief` handed back. A write that landed between the two
 * calls moves the ref, git refuses the delete, and the entry stays staged for the next
 * archive rather than being thrown away by a consumer that never saw it. Losing that race
 * costs one debrief arriving late; not checking for it costs one that never arrives.
 */
export async function clearDebrief(dir, bead, tip) {
  try {
    return await deleteRef(await mainCheckout(dir), debriefRef(beadName(bead)), { expect: tip });
  } catch {
    return false;
  }
}

/**
 * Staged entries as the one file the archive stores and the page draws.
 *
 * Plain text, because the reader is `pre-wrap` and not a markdown parser (see
 * `memoryHtml` in public/beadsession.js) — a `##` here shows up as `##` there. The stamp
 * line is what makes a multi-entry file readable and what makes the stale-entry case
 * above visible; a single entry, which is the ordinary shape, still gets one, because
 * "who wrote this and when" is the first thing anybody reading an archive wants.
 */
export function renderDebrief(entries) {
  return (entries || [])
    .filter((e) => String(e?.text ?? '').trim())
    .map((e) => `${e.agent || 'unknown'} · ${e.at || 'unknown time'}\n\n${String(e.text).trim()}\n`)
    .join('\n');
}

/* ---------------------------------------- handing the last run's report to the next */

/**
 * Which archived beads are close enough to this one that their debriefs are worth reading.
 *
 * Self, parent, and siblings — and no similarity scoring, which is the difference from
 * `relevantNotes` and is a statement about what the two stores hold. A note is a lesson
 * about the codebase, so the right note may be one nobody thought to file against this
 * subtree and similarity is the only way to find it. A debrief is a report on *an attempt
 * at a bead*, and its value to another bead falls off with the graph rather than with the
 * vocabulary: the run that already fought this epic's build, or the sibling that touched
 * the same file yesterday, is the one worth reading, and a textually similar debrief from
 * an unrelated corner of the tracker is a story about somebody else's afternoon.
 *
 * The generalisable half of a run is supposed to leave via `note` or `remember`, and both
 * of those are already pushed at the session by similarity. So this staying narrow is not
 * a gap in the push — it is the boundary that keeps three stores from becoming three
 * copies of one, and `beadcause-memory debriefs <bead>` is the pull for anything else.
 *
 * Siblings are matched by id prefix rather than by asking the tracker, because the caller
 * has the archived ids in hand and a `bd` call per candidate would be a process per row on
 * the path that opens a session. `bc-nib3.4` and `bc-nib3.12` are both under `bc-nib3.`
 * and `bc-nib30` is not, which is what the trailing dot is for.
 */
export function debriefFamily(ids, bead) {
  const self = String(bead?.id ?? '').trim();
  if (!self) return [];
  const parent = String(bead?.parent ?? '').trim() || (self.includes('.') ? self.slice(0, self.indexOf('.')) : '');
  const rank = (id) => (id === self ? 0 : id === parent ? 1 : 2);
  return [...(ids || [])]
    .filter((id) => id === self || (parent && (id === parent || id.startsWith(`${parent}.`))))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** How much of the debrief section a session is handed, in entries and in characters. */
export const DEBRIEF_KEEP = 3;
export const DEBRIEF_CHARS = 4000;

/**
 * The section that puts previous runs at this bead in front of the next one.
 *
 * `all` is `[{ bead, at, text }]`, newest first within a bead, already ordered by
 * `debriefFamily` across them — so taking from the front is "this bead's last run, then
 * its epic's, then its siblings'", which is the order a person would read them in.
 *
 * Both caps are real and the smaller wins, exactly as in `relevantNotes`, and for the
 * same reason: a section that can grow without bound is one that eventually pushes the
 * actual brief out of the window. Unlike a note, a debrief that overflows the character
 * budget is *clipped* rather than dropped — a report of a run is narrative, the beginning
 * is the part that says what happened, and half of it plus a marker is worth more than a
 * missing entry the reader never learns existed.
 *
 * Nothing at all when there is nothing, and no heading over an empty list — the rule
 * `notesBrief` set, for the reason it set it: a heading with nothing under it teaches an
 * agent that this part of the brief is furniture.
 */
export function debriefBrief(all, bead, { keep = DEBRIEF_KEEP, chars = DEBRIEF_CHARS } = {}) {
  const list = (all || []).filter((d) => String(d?.text ?? '').trim());
  if (!list.length) return '';
  const self = String(bead?.id ?? '').trim();

  const picked = [];
  let spent = 0;
  for (const d of list.slice(0, keep)) {
    const text = String(d.text).replace(/\n{3,}/g, '\n\n').trim();
    const room = chars - spent;
    // The first one is taken whole however big it is. A budget that can silently truncate
    // the single most relevant report to nothing is worse than a long section, and this is
    // the same call `relevantNotes` makes about its top-ranked note.
    if (!picked.length) {
      picked.push({ ...d, text });
      spent += text.length;
      continue;
    }
    if (room < 200) break;
    picked.push({ ...d, text: text.length > room ? `${text.slice(0, room)}\n… (clipped)` : text });
    spent += Math.min(text.length, room);
  }

  const body = picked
    .map((d) => {
      const whose = d.bead === self ? `an earlier run at this bead` : `the run at **${d.bead}**`;
      return `- **${d.bead}** (${(d.at || '').slice(0, 10)}) — ${whose} left this:\n\n${d.text
        .split('\n')
        .map((l) => `  > ${l}`)
        .join('\n')}`;
    })
    .join('\n\n');

  const more = list.length > picked.length ? list.length - picked.length : 0;
  const also = more
    ? `\n${more} further ${more === 1 ? 'report' : 'reports'} from this family ${more === 1 ? 'is' : 'are'} archived and not quoted here.\nRead them with \`beadcause-memory debriefs\`.\n`
    : '';

  return `\n**What the last runs at this bead actually hit.** Reports from sessions that already
worked this bead or its siblings, written as they ended. They are not instructions and
they are not necessarily still true — a fix named here may have landed since — but a dead
end described below is one you do not have to walk again, and a check described as already
passing is one you can verify in a second rather than derive in an hour.

${body}
${also}`;
}

/* ------------------------------------------------------------- the blackboard */

const busRef = (topic) => `${BUS_PREFIX}/${topic}`;
const MESSAGE = 'message.json';

/** The newest message on a topic, or null. Also how `post` finds the next sequence. */
async function tail(cwd, topic) {
  const raw = await readRefFile(cwd, busRef(topic), MESSAGE);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Say something on a topic. Whoever reads it, reads it later.
 *
 * `from` is who is speaking. It defaults to `$BEADCAUSE_AGENT`, which the daemon
 * sets on every agent it spawns, so an agent posting from the CLI is attributed
 * without having to know its own name — and an unset one says `unknown` rather than
 * borrowing somebody else's.
 */
export async function post(topic, message, { from = process.env.BEADCAUSE_AGENT || 'unknown', prefix } = {}) {
  const t = name('topic', topic);
  const text = String(message ?? '').trim();
  if (!text) throw new Error('nothing to post — a message must have content');
  const who = name('from', from);
  const p = writtenFor({ prefix });
  const cwd = await ensureRepo();

  return cas(8, async () => {
    const tip = await refTip(cwd, busRef(t));
    const prev = await tail(cwd, t);
    const entry = {
      seq: (prev?.seq ?? 0) + 1,
      at: new Date().toISOString(),
      from: who,
      topic: t,
      message: text,
      ...(p ? { prefix: p } : {}),
    };
    const tree = await writeTree(cwd, [[MESSAGE, json(entry)]]);
    const { commit } = await commitToRef(cwd, busRef(t), tree, `post ${t} #${entry.seq} ${who}: ${clip(text)}`, {
      expect: tip,
    });
    return { ...entry, commit };
  });
}

/**
 * Everything said on a topic since you last looked, oldest first.
 *
 * `since` is the `seq` of the last message you saw — pass the highest one you got
 * back last time and you will not see it twice. An ISO timestamp works too, for a
 * caller who has a clock and no bookmark. `0` or nothing means "from the start",
 * bounded by `limit`.
 *
 * Oldest-first because these are things that were said in an order, and reading a
 * conversation backwards is a puzzle. `limit` is applied to the newest end before
 * the flip: falling behind on a busy topic should show you the recent end of it, not
 * the beginning of a backlog.
 */
export async function read(topic, since = 0, { limit = 50, by } = {}) {
  const t = name('topic', topic);
  const cwd = await ensureRepo();
  const commits = await refHistory(cwd, busRef(t), { limit });
  const out = [];
  for (const { commit } of commits) {
    const raw = await readRefFile(cwd, commit, MESSAGE);
    if (!raw) continue;
    let entry;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    // The chain is newest-first, so the first message at or before the bookmark
    // means everything older is also already seen.
    //
    // Except by time. A message lib/storesync.js brought in from another host is appended
    // with the next `seq` here but keeps the `at` it was written at, so the chain is ordered
    // by seq and not by `at`: an old message imported a minute ago sits on top of newer
    // ones, and breaking at it would hide them. A timestamp bookmark skips rather than stops,
    // and `limit` still bounds the walk.
    if (typeof since === 'number') {
      if (entry.seq <= since) break;
    } else if (entry.at <= String(since)) continue;
    out.push({ ...entry, commit });
  }
  // The blackboard's read is recorded too. It is the one tier where a read is the
  // *point* — a message nobody collected is a message nobody was told — so a topic
  // with four messages and no reads is a finding rather than a gap in the log.
  //
  // Recorded *after* the read, with `hit`, and that is bc-u1ltu.7. It used to be logged
  // before anything was read and with no `hit` at all, so every bus read on file says
  // `hit: null` — which the 2026-09-30 measurement counted as sixteen reads and zero hits,
  // and nearly every topic read was one that exists. A hit is "this read handed back at
  // least one message": a topic with nothing new since the bookmark is a miss, which is
  // the honest answer to "did reading this tell the agent anything".
  recordRead({ by: reader(by), tier: 'bus', key: t, hit: out.length > 0 });
  return out.reverse();
}

/** Which topics anyone has ever posted to. What `read` can be pointed at. */
export async function topics() {
  const cwd = await ensureRepo();
  // The trailing slash is load-bearing: `for-each-ref refs/beadcause/bus` matches a
  // ref *named* that and nothing under it. Same trap the README notes for
  // `refs/beadcause/`.
  const out = await ok(git(cwd, ['for-each-ref', '--format=%(refname)', `${BUS_PREFIX}/`]));
  if (!out) return [];
  return out
    .split('\n')
    .filter(Boolean)
    .map((ref) => ref.slice(BUS_PREFIX.length + 1))
    .sort();
}

/* ------------------------------------------------ what is actually in there */

/** The newest `at` across a store's entries — when this agent last wrote one. */
const lastWrite = (stored) =>
  Object.values(stored).reduce((newest, v) => (v?.at && (!newest || v.at > newest) ? v.at : newest), null);

/**
 * How much each agent has written, in both ref-backed stores. The numbers the agents
 * screen draws, and the numbers a suite can check against `git log`.
 *
 * **Keys and writes are both reported because they are different facts.** A store holds
 * one value per key and a write overwrites — so 244 commits over 31 keys is an agent
 * that keeps revising what it knows, and 31 commits over 31 keys is one that writes
 * once and never returns. Reporting either alone loses that, and the epic's own
 * hand-measurement counted commits, so a surface that only counted keys would not be
 * comparable with the table it exists to replace.
 *
 * `dir` decides which repo's tier-1 refs are read, and is the only directory this
 * module takes — for the same reason `notesIn` takes one. The daemon is not standing in
 * the repo it is drawing, and never will be, because it draws four of them.
 *
 * Tolerant throughout: a workspace that is not a repo, a ref that was never written and
 * an agent that has never existed are all "nothing yet", which is a result rather than
 * an error. An agent that has written nothing has to be *visible as such* on that
 * screen, and it cannot be if the read throws.
 */
export async function census(dir, agentIds) {
  const common = await ensureRepo();
  const memLog = await refHistory(common, MEMORY_REF, { limit: 5000 });
  let repo = null;
  try {
    repo = await mainCheckout(dir);
  } catch {
    /* not a repo: tier 1 has nowhere to be, and reports as empty rather than failing */
  }

  // Three git calls per agent, and every one of them is a read of a different ref or a
  // different file — so they go out together. Sequentially this is the slowest thing on
  // the agents list by a factor of three, for a screen whose whole job is to be looked at.
  const rows = await Promise.all(
    agentIds.map(async (id) => {
      let a;
      try {
        a = name('agent', id);
      } catch {
        return null;
      }
      const [mem, stored, noteWrites] = await Promise.all([
        readMemory(common, a),
        // The index, not the bodies: keys and `at` are all a census counts.
        repo ? readStore(repo, a).then((s) => s.index) : Promise.resolve({}),
        repo ? refCount(repo, notesRef(a)) : Promise.resolve(0),
      ]);
      // Tier 2 is one ref for every agent, so the per-agent write count is the subjects
      // `remember` writes — `remember <agent>.<key>: …`. Tier 1 is a ref per agent, so
      // the same number is the ref's own length and needs no parsing.
      const memWrites = memLog.filter((c) => String(c.subject || '').startsWith(`remember ${a}.`)).length;
      return [
        a,
        {
          memory: { keys: Object.keys(mem), writes: memWrites, lastWriteAt: lastWrite(mem) },
          notes: {
            keys: Object.keys(stored),
            writes: noteWrites,
            lastWriteAt: lastWrite(stored),
            ref: notesRef(a),
          },
        },
      ];
    })
  );
  return { repo, agents: Object.fromEntries(rows.filter(Boolean)) };
}
