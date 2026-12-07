---
name: endorse
description: Endorse beads an agent filed — take the `unendorsed` marker off, through the beadcause daemon, so the endorsement queue drops them on every device at the same moment and the advocates may queue the work. Use when Adam says "/endorse", "endorse it", "endorse bc-x and bc-y", "yes, work on those", "take the hold off", or answers yes to beads a session has just put to him. Takes one or more bead ids; never a filter and never "all".
---

# /endorse — say yes to beads an agent filed

**This is the one act that makes unreviewed work runnable.** A bead an agent filed
arrives carrying `unendorsed`, and while it does, nothing can open a session on it: it is
out of every advocate queue, and the launcher refuses it even handed the id directly.
Taking the marker off does not schedule anything by itself — what it does is make the
bead ordinary work, so an advocate queues it on its next tick and, minutes later, an
unattended agent session opens on it.

So the question this skill answers is never "is this bead tidy". It is **should an agent
spend an hour on this, unwatched, starting shortly.**

Use it when the decision is being made *here* — Adam reading beads a session has just put
to him, and saying yes — instead of sending him to `/endorse` on the phone to press a
button about beads he has already read.

## The one command

```bash
beadcause-endorse bc-1kwl.7 bc-1kwl.8     # the beads, named
beadcause-endorse -n bc-1kwl.7            # say what it would do, write nothing
beadcause-endorse -w sorrel sp-abc        # a workspace this checkout is not in
```

`npm run install-service` puts `beadcause-endorse` on PATH (a shim in `~/.local/bin`,
`lib/binshims.js`), on macOS and Linux alike. If it says `command not found`, the install
step was skipped or the shell predates it — do not give up after the decision has been
made: run the same file directly, `node <checkout>/bin/endorse.js …`, where `<checkout>`
is the beadcause checkout this skill is linked from (`readlink ~/.claude/skills/endorse`
names `<checkout>/skills/endorse`), and tell Adam to re-run `node scripts/bin-shims.mjs`
there.

It works out the workspace from the directory it runs in — the same rule beadcause uses
to map a checkout to its tracker, so a worktree resolves to its parent repo's. Pass
`-w` for a bead that lives somewhere else.

## What to do

1. **Take the ids from Adam.** He names the beads, or says yes to beads this session
   named to him a moment ago. If what he said maps to more than one plausible set of
   beads, list them and ask which — never widen.
2. **Say what each one is** before running anything: id, title, and one line on what it
   proposes. He is authorising an unattended session on each, so a bead that is going to
   be endorsed is a bead that has been read out loud. `-n` prints the roster the command
   itself would act on and writes nothing, which is the cheap way to do this for more
   than two or three.
3. **Run it.** It names every bead again, then posts, then prints one line per bead:
   - `endorsed bc-x — <title>` — the marker came off.
   - `already endorsed bc-x — <title>` — somebody or something got there first, which with
     many sessions sharing one tracker is ordinary.
   - `REFUSED bc-x — <why>` on stderr, and **nothing at all was written**. One refused
     bead refuses the whole run, so fix the list and run it again.
4. **Repeat any notes it printed.** `↳ also carries human` and `↳ bd calls it blocked`
   both mean the endorsement was real and the bead still will not be picked up. Somebody
   who is not told that comes back in an hour asking why nothing started.
5. **Say what happens next, briefly:** the advocate queues it on its next tick and opens
   a session when it has room. Do **not** poll for it, and do not open the session
   yourself.

## What not to do

- **Never endorse on your own initiative.** Not the beads that are obviously fine, not
  the ones blocking you, not "while I am here", and above all not the beads *you* filed.
  The marker exists so that a person looks at agent-filed work before an agent runs on
  it, and a session that clears its own filings unasked has removed the only step that
  was ever going to catch it. If work is blocked behind an unendorsed bead, say so and
  name the bead — that is the whole of your part.

  **The rule is about initiative, not identity** (`bc-1f5o`). Once Adam has named the
  ids, you may run it on any of them, *including beads this session filed* — he has read
  them, so the review the marker exists to force has already happened and you are
  carrying out his decision rather than making one. In his words: **"you're the hand, not
  the judge."** Do not decline on the grounds that you filed the work; decline only when
  he has not asked.
- **Never endorse a list you cannot read out.** There is no `--all` and no filter, on
  purpose. The one recorded accident here is a single "Endorse all" press that cleared
  twenty-five ship beads, and it happened because the press acted on a list nothing had
  named. If Adam says "endorse them all", turn it into the actual ids, show him those,
  and run it on those.
- **Do not take the label off with `bd`.** `bd label remove <id> unendorsed` leaves the
  bead endorsed and every other device still drawing it as held until a cache turns over,
  because the cache drop and the bus event live behind the route. Use the command.
- **Do not offer to undo one.** There is no un-endorse. `revoke` is a different verdict
  and it *closes* the bead; re-adding the label does not put things back. If an
  endorsement was a mistake, say so plainly and let Adam decide between revoking the bead
  and leaving it.
- **Endorsing an epic does not endorse its children,** and endorsing a child does not
  endorse its parent. Each bead is its own decision. Name them individually.

## What it refuses, and why

The command reads every bead before it moves any, and refuses the whole run if any of
these is in the list:

- **A bead the tracker has never heard of** — a typo, and the next thing a typo does on a
  shared tracker is endorse somebody else's bead.
- **A closed bead that still carries the marker.** The marker is deliberately left on a
  revoked bead so `bd list --label unendorsed` stays the honest record of what was filed
  and never worked. Endorsing one erases that and starts nothing. Note this shape is
  common and is not always a revoke — a closed bead can carry the marker simply because a
  session working next door fixed the thing and closed it.
- **A `ship` bead.** It is not a proposal, only a deploy closes one, and endorsing it
  means nothing.

An **already-endorsed** bead is not a refusal — it is reported and skipped, and the beads
beside it are still endorsed.

## Who may run this — decided

**`bc-1f5o`, answered by Adam on 2026-08-17: Adam-invoked only, and no code refusal.**
The rule above *is* the guard, and it is binding rather than advisory: nothing in
`bin/endorse.js` enforces it, on purpose.

He was offered a code refusal — the command hard-refusing when the session that filed the
bead is the session clearing it — and chose the lighter option, because the signal it
would key on is weak (`agent-filed` does not name *which* agent filed a bead) and there
is no evidence yet that prose is not enough. If that turns out to be wrong, the failure
will look like a session endorsing its own filings without being asked, and *that* is
when the refusal goes in.

`autoEndorse` (a per-workspace config) is the separate lever for a different question:
not "may this session endorse" but "does this workspace want the gate at all". If Adam is
tired of endorsing a particular repo's discoveries, that is the answer, not a standing
exception here.

## Where the machinery is

- `bin/endorse.js` — the command. Its header says why it posts rather than writes.
- `lib/endorsecli.js` — the preflight: what is refused and what is merely nothing to do.
- `lib/endorse.js` — `unendorsed` itself, `QUEUE_EXCLUDED`, and the two-layer hold. Read
  its header before arguing with any of the above.
- `lib/verdict.js` — the four verdicts (endorse, revoke, adjust, ask for changes) and
  what each one leaves behind. `/endorse` on the phone is the same four.
- `test/endorsecli.mjs` — the edges, including the ones that look wrong until you read
  why.
