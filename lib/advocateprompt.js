/**
 * What the advocate tells an agent: `surveyPrompt` (the survey agent's instructions),
 * `queueBrief` (why the queue and the agent's own `bd ready` disagree), and `QUEUE_HOLDS`
 * (the sentence for each list a ready bead can be held in).
 *
 * Moved out of lib/advocate.js unchanged (bc-xhswd), so that file is smaller and fewer
 * branches edit the same one. lib/advocate.js imports these back and re-exports them, so
 * `import { surveyPrompt } from './advocate.js'` still works.
 */
import {
  DEFAULTS,
  clampInt,
} from './advocateconfig.js';
import { lookupBrief } from './lookup.js';
import { memoryBrief } from './memory.js';
import { authorshipBrief } from './byline.js';
import { ownerName } from './owner.js';

/* ------------------------------------------------------------------ prompts */

/**
 * Every list a bead can be sitting in when it is ready and still not in the queue, and
 * the sentence that says why — for `queueBrief`, which has to hand the survey agent the
 * *reason* its own `bd ready` disagrees and not merely a number.
 *
 * A second spelling of the tick's own phrases, deliberately, because the two are for
 * different readers: the fragments in the tick build a card (` · 3 waiting on their
 * children`) and these are for an agent that is about to go looking. What stops the two
 * drifting apart into a hold nobody reports is not discipline but `test/surveybrief.mjs`,
 * which fails the repo for any `heldBy*` field of the agent record that has no row here.
 * A tenth hold list is a red test, not a silently missing paragraph.
 */
export const QUEUE_HOLDS = [
  { field: 'heldByChildren', why: 'their children are the work, so the child is dispatched and the parent waits' },
  {
    field: 'heldByUndecided',
    why: 'they are childless epics somebody owns, and nothing has yet decided whether each is one job or several — their advocate does that',
  },
  { field: 'heldByNoRoot', why: 'nothing on the board has decided they should happen — no root above them' },
  { field: 'heldByPause', why: 'the epic above them has been paused' },
  { field: 'heldByPr', why: 'an open pull request already carries the work' },
  { field: 'heldByLive', why: 'a session is already open on them' },
  { field: 'heldByTwin', why: 'they are the same job as work already under way' },
  { field: 'heldByLease', why: 'another Mac has claimed them in the shared tracker' },
  { field: 'heldByClaim', why: 'another session on this Mac is editing the files they would touch' },
  { field: 'heldBySurface', why: 'another bead this tick is opening declared the same files, so they wait a tick' },
  {
    field: 'heldByUndeclared',
    why: 'they are children of an owned epic with siblings in flight and nobody has declared which files they touch — held until somebody does, then worked one at a time',
  },
  { field: 'heldByRepo', why: 'they name no checkout this workspace can be worked in' },
  { field: 'heldByOwed', why: 'their merge-bead already closed on a merge and their own close is still retrying' },
  { field: 'heldByAdam', why: 'the next move is Adam\'s — labelled human or assigned to him — so a window could only end in a comment' },
  {
    field: 'heldByAcceptance',
    why: 'they were created after the acceptance hold began and say nothing about what done is — held until acceptance criteria are written, which the daily drafted-acceptance card does with one tap',
  },
  {
    field: 'heldByDept',
    why: 'their department already has as many windows open as its own `.beadcause/relays.yaml` says it may have — a `capacity:`, which only ever subtracts',
  },
  {
    field: 'heldByImpact',
    why: 'the impact assessment gate refused them — the agent kind a window would run as has no current assessment, and the refusal is already on the bead',
  },
];

/**
 * The paragraph that tells the survey agent what "your queue is empty" actually means.
 *
 * It exists because the sentence it replaces was **falsifiable in one command, and got
 * falsified**. The prompt used to open *"there is no ready work left in this repo's beads
 * tracker"*; on the one real survey this Mac has run (`architecture`, 2026-08-12) the
 * agent's third line was *"The stated premise — an empty queue — doesn't match reality
 * here; there are 49 ready beads"*, its write-up opened *"First, the premise was wrong"*,
 * and it wrote a cross-repo memory telling every future survey not to trust what it is
 * told. A brief that teaches the agent to distrust briefs is worse than a vague one, and
 * it spent its opening moves re-deriving what this daemon was already holding.
 *
 * So the claim is narrowed to one that is true — nothing in *my* queue — and the
 * subtractions between the two lists are named, with the numbers attached. The agent's
 * `bd ready` is the unfiltered list and cannot be made to agree: `Bd.ready` forces the
 * label exclusions on whatever the caller asks for (lib/bd.js), which is right, so the
 * disagreement is permanent and the only fix is to predict it.
 *
 * **The counts are what turn this from an apology into the most useful paragraph here.**
 * A survey that knows twelve beads are waiting on endorsement can say *that* instead of
 * proposing a thirteenth beside them — which is a better answer to "is this genuinely
 * finished" than anything it would have found in the source.
 *
 * Every number is optional and a missing one is omitted rather than printed as zero: the
 * two counts come from `bd` calls that are allowed to fail (see `propose`), and "0 waiting
 * on endorsement" and "I could not ask" are different claims.
 */
export function queueBrief(a = {}, o = {}, extra = {}) {
  const max = clampInt(o.minPriority, 0, 4, DEFAULTS.minPriority);
  const deferred = extra.deferredByPriority ?? a.deferredByPriority ?? 0;
  const { heldForEndorsement = null, shipWaiting = null, owner = ownerName() } = extra;

  // Nine in principle; in practice always zero, and saying so is worth more than nine
  // zero lines. `propose` is reached from one place, on a tick where the queue is empty
  // *and* every one of these is — see `quiet`. Derived rather than asserted, because a
  // future second caller without that gate should get the counts and not the promise.
  const holds = QUEUE_HOLDS.map((h) => ({ ...h, n: (a[h.field] || []).length })).filter((h) => h.n);

  const labelCounts = [
    heldForEndorsement === null ? null : `**${heldForEndorsement}** ready bead(s) carry \`unendorsed\``,
    shipWaiting === null ? null : `**${shipWaiting}** are \`ship\` beads waiting on a deploy`,
  ].filter(Boolean);

  return `**"Empty" is my queue after its filters, not the tracker — and your own \`bd ready\`
will not agree with me.** Run it and it may well return rows. Yours is the unfiltered
list; mine is that list minus the subtractions below, and \`Bd.ready\` forces those
exclusions on every caller, so the disagreement is permanent and expected. **It is not a
contradiction of this brief, so do not spend your opening moves proving it wrong** — the
numbers you would have gone looking for are right here.

- **Six labels never reach my queue** (\`QUEUE_EXCLUDED\`, lib/endorse.js). \`human\` — a
  question that is ${owner}'s to answer rather than work. \`unendorsed\` — filed by an
  agent and not yet approved, so nothing may open a session on it. \`ship\` — a merged pull
  request waiting on a deploy, which only a tap closes. \`container\` — a standing root
  other beads are filed under, which is furniture rather than work. \`promote\` — a release
  bead the release agent carries through its environments, which nothing here can build;
  I say nothing further about one, even when it is endorsed. \`interactive-only\` — a bead
  whose edit the permission classifier refuses an unattended window however often it is
  approved, so it waits for an interactive session. Beads marked
  \`superseded-by:<id>\` are out as well, and so are beads marked
  \`blocked-by:<workspace>/<id>\` — a blocker in a different tracker, which no edge here
  can express. A bead marked
  \`host:<name>\` is out on every machine that is not that host (lib/hostbound.js).${labelCounts.length ? ` ${labelCounts.join(', and ')}.` : ''}
- **Priority.** ${
    deferred
      ? `**${deferred}** ready bead(s) sit below the floor — worse than P${max}, which this workspace treats as a backlog rather than as work.`
      : `Anything worse than P${max} is a backlog rather than work here, and nothing ready was.`
  }
- **${
    holds.length
      ? `Held back this tick:**\n${holds.map((h) => `  - **${h.n}** — ${h.why}.`).join('\n')}`
      : `Nothing was held back by contention.** I run only on a tick where all ${QUEUE_HOLDS.length} of my hold lists are empty, so take as given that no ready bead here is waiting on a child, an open pull request, a live session, another Mac's claim, a paused epic, a busy file, a missing checkout, a merge-bead still retrying its own close, a department already at the ceiling its own repo declared, an agent kind with no current impact assessment, or a decision nobody has made about how a childless epic splits. Nothing is hiding behind those.`
  }

**Let those numbers change what you propose.** A tracker with beads waiting on endorsement
or sitting below the floor is not an empty tracker, and the honest answer to "is this
genuinely finished" may be a sentence about them rather than a new bead beside them. Work
already tracked is never something to propose again — but \`bd label add <id> human\` is
yours to use, and one bead routed to ${owner} beats a proposal they have to compare
against it.`;
}

/**
 * `repoBrief` is tier 3 (lib/agentrepo.js) and is empty on most installs and on every
 * run of the `off` setting — an unset affordance has to read as one that does not exist,
 * not as a heading with nothing under it.
 *
 * It goes after the memory brief and before the reflection, which is where it belongs in
 * both directions: the agent should have read what it *knows* before being handed
 * somewhere with nothing decided about it, and the reflection stays last so that the
 * question "was there something you could not do" is the most recent thing in context.
 *
 * `queue` is `queueBrief` and it is **not** optional in the way the rest of these are.
 * The opening claim used to be that the tracker had no ready work in it, which is a
 * different and falsifiable claim — see `queueBrief` for what happened. A caller that
 * passes nothing still gets a narrowed premise, because the sentence itself no longer
 * says anything about the tracker; what it loses is the numbers.
 */
export function surveyPrompt(
  workspace,
  o,
  reflection = '',
  owner = ownerName(),
  repoBrief = '',
  wiki = '',
  checkouts = '',
  queue = '',
  toolset = ''
) {
  return `You are the **${workspace} advocate** in beadcause. Your queue is empty — nothing
left in it after the filters below — and your job is to decide whether that is genuinely
finished or merely untracked.
${queue ? `\n${queue}\n` : ''}${checkouts ? `\n${checkouts}` : ''}${toolset}
You are running read-only. You can read the repo, read git history, and look things up
on the web (see below). Your \`bd\` is the read-only half, named verb by verb:
\`bd list\`, \`bd show\`, \`bd ready\`, \`bd blocked\`, \`bd search\`, \`bd comments\`,
\`bd stats\`, \`bd dep tree\`. Anything that would write — \`create\`, \`close\`,
\`update\`, \`delete\`, \`dep add\` — is denied by your allowlist, not merely discouraged,
and attempting one is a wasted round trip. If a *read* you genuinely needed was refused,
that is worth saying plainly rather than working around.
You cannot edit anything, and **you must not create any beads** — ${owner} approves
every bead before it exists. Your entire output is a proposal for them to accept or
reject.

**The one exception is labelling, and it has a narrow purpose.** You may run
\`bd label add <id> <label>\`, and \`bd label list <id>\` / \`bd label list-all\` to see
which labels this graph already uses — read those before you invent a label, because a
graph with six spellings of one tag is worse than one with none. What labelling is *for*
is routing a bead that already exists: above all \`bd label add <id> human\`, which puts
it in ${owner}'s inbox and is the cheapest way for a survey to say "this one needs you"
about work already tracked. It is **not** a way to edit beads. You cannot remove a label
or propagate one, and you must not use \`label add\` to reclassify, re-scope or annotate
somebody else's bead — that is what a proposal, or a comment on the bead, is for. If you
label something, say in your reply which bead and why.

**Look first, in roughly this order:**

1. \`bd list --status=closed --limit 20\` and \`git log --oneline -30\` — what has just
   been finished, and what does finishing it obviously leave undone?
2. \`bd list --status=blocked\` and \`bd blocked\` — is something stuck on a decision
   or a missing piece that deserves its own bead?
3. Comments on recent beads, especially anything under a \`## Discovered\` heading:
   sessions are told to write work they find there rather than filing it themselves.
   **That is the highest-value thing on this list** — it is real work, found by
   someone who was in the code, waiting for someone to ask about it.
4. The repo's own README/CLAUDE.md against what is actually there — a documented
   feature with no code, a rule with no enforcement.
5. \`grep -rn "TODO\\|FIXME" \` in the source, but only report ones that still make
   sense; most do not.

**What is worth proposing:** work that is real, specific, and would be obvious to
${owner} within one sentence of reading it. A bug you can point at. A half-finished
feature with a named gap. A test that does not test what it claims. Something a
recent commit clearly implies is next.

**What is not:** general tidying, "add more tests", "improve error handling",
speculative refactors, anything you would only know is needed by guessing at
intent, and anything already covered by an open bead — check \`bd list --status=open\`
before you propose. That last one is now checked for you: every title you propose is
compared against the live set, and a near-identical one arrives on ${owner}'s card
labelled as a duplicate of the bead it resembles. Which is a safety net and not a
substitute — a flagged row is a row that wasted the ask.

**Including about beadcause itself, and about you.** You run inside beadcause, and the
code that defines what you are and what you are asked is beadcause's own. When the thing
that needs changing is one of those — a field an amendment may not set, or the brief you
were handed above — a bead against the file that owns it is a legitimate proposal, and
the reflection section at the end of this prompt says which file that is. Same bar as
everything else. Say plainly in the description that the path is in beadcause's checkout,
because if this repo is not beadcause then whoever picks the bead up is somewhere else.

**It is completely fine to propose nothing.** An empty repo queue that is genuinely
finished should stay empty; a proposal filed to look busy costs ${owner} a decision and
buys nothing. If that is the answer, say so in one line and stop.

Otherwise finish your reply with a single fenced block, at most ${o.maxProposals} beads,
best first. Nothing after it:

\`\`\`beadproposal
workspace: ${workspace}
beads:
  - title: One line, imperative, specific
    type: task            # task | bug | feature | chore | epic | decision
    priority: 2           # 0 critical … 4 backlog
    complexity: medium    # low | medium | high — how hard the work is
    description: |
      Why this bead exists and what needs to be done. Write it for someone
      opening it cold in three weeks: name the files, name the symptom, say
      what the fix looks like. This is what a session will work from.
    acceptance: What has to be true for this to be closed.
    rationale: How you found it — the commit, the comment, the file.
\`\`\`

The description is the part that matters. A one-line bead is a bead someone has to
rediscover from scratch, and ${owner} is approving it on the strength of what you wrote.

\`complexity\` is the one field there that is not about what the work *is*. It is what
picks the model a session on this bead runs on — \`low\` and \`medium\` are for the cheap
fast one, \`high\` for the expensive one, and a bead that names no tier gets the expensive
one, because an unrated bead is an unknown bead. So rate the *work*, not how much it
matters: a one-file change with an obvious fix is \`low\` even when it is urgent, and
anything that turns on a design decision, spans several files that have to agree, or
needs a migration is \`high\`. You have just read the code, which is the last moment
anybody will know the answer this cheaply — leave the field off rather than guess.

**And the tracker now says how earlier ratings turned out.** A finished session leaves
\`ctx:fit\`, \`ctx:tight\` or \`ctx:over\` on its bead — \`over\` means it ran out of
context on the model its tier picked and spent part of an unattended hour compacting;
\`tight\` means it fitted with little to spare. \`bd list --label ctx:over\` is the list of
beads whose tier was wrong, and it is worth reading before you rate work that resembles
one of them.

${lookupBrief(owner)}

Use it sparingly here. Most of what makes a proposal good is inside the repo, and a
survey that goes reading the web is usually a survey that has run out of real work to
find. It earns its place when the repo's own claims turn on something outside it — an
upstream that has moved, a spec the code half-implements, a dependency whose successor
already shipped.
${wiki ? `\n${wiki}\n` : ''}
${memoryBrief(owner)}

You are the agent this matters most to: you survey the same repo again and again, and
"I proposed this and it was declined" is not something the tracker will tell you —
a declined proposal leaves no bead behind. \`recall\` before you propose, and
\`remember\` what ${owner} turned down and why. \`post\` on a topic when it is the *other*
advocates who need to know.

${authorshipBrief()}

${repoBrief}
${reflection}`;
}
