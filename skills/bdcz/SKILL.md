---
name: bdcz
description: File a bead in the calling session's own beads workspace (cl- from a Northwind session, bc- from beadcause, and so on), straight from Adam's words. Use when Adam types "/bdcz <anything>" — the text after the command is what the bead is about. Adam asked for it himself, so it is filed as ordinary, endorsed work, not as an agent-filed `unendorsed` bead. With no argument ("/bdcz" alone), it walks him through the human beads waiting on him instead, one at a time, until he cancels or none are left.
---

# /bdcz — file a bead in this session's workspace

`/bdcz <anything>` turns the text into **one bead in the beads workspace this session is
in** — the one `BEADS_DIR` points at. `-w <workspace>` files somewhere else.

This skill ships in the beadcause checkout (`skills/bdcz/`), and `npm run install-service`
links it into Claude Code (bc-eszkl). Edit it there, not in `~/.claude/skills`.

## The one command

```bash
node ~/.claude/skills/bdcz/file.mjs --title '<title>' --type <type> --priority <n> \
  --body-file <scratchpad>/bdcz-desc.md --acceptance '<one line: what done looks like>' \
  [--label <label>] [--dep discovered-from:bc-x] [--parent bc-y] [-w <workspace>]
```

Use the path to `file.mjs` in this skill's base directory, as shown when the skill loads.
It is a symlink into the beadcause checkout, so run it with `node` as shown.

What it does for you, so the skill doesn't have to:

- **Files into this session's workspace.** It matches `BEADS_DIR` (set per directory by
  `~/.zshenv`) against the workspaces beadcause knows on this Mac, including ones another
  Mac's daemon serves (`remoteWorkspaces` in config.json). `-w <name>` overrides. If
  `BEADS_DIR` is unset or matches nothing, it stops and lists the choices. It never
  guesses.
- **Files an owned, endorsed effort.** Every bead gets the invoking person's `owner:`
  label (scoped to the workspace, so `bc-` gets the personal handle). An owner is an
  endorsement in beadcause, so the bead is ready work the moment it exists. Don't add
  the label yourself; an `owner:` you pass explicitly wins.
- **Makes it a root effort card.** Without `--parent` it also gets the `effort` label,
  so it shows as its own card on Work even before it has children. With `--parent` it
  lives inside that parent's card.
- **Never adds `unendorsed` or `agent-filed`**, and strips them if passed. Those mark work
  an agent decided on (`beadcause-file`). Here Adam asked.
- **Flags a likely duplicate** on stderr and links the two beads instead of refusing.

It prints the new id on stdout, and on stderr which workspace it went into. Exit 2 means no
workspace could be resolved (the message names `BEADS_DIR` and the choices; rerun with `-w`).
Exit 3 means bd refused the create (the message says why, and for a workspace served by
another machine, which machine to check).

## What to do

1. **Read the argument.** That's the whole spec. If it is empty, this is not a filing at
   all: run the loop in **No argument — answer the human beads** below instead.
2. **Shape it, don't expand it.**
   - **Title:** one plain sentence that states the problem or the outcome, in the style of
     existing bc- titles (`The beadcause advocate has opened no session while work waits in
     its queue`). Keep Adam's wording where it works.
   - **Description:** what Adam said, plus whatever this session's context makes obvious
     (the file, error or bead being discussed). Don't invent requirements
     or a plan he didn't ask for. If his text is the whole story, the description is just
     his text.
   - **Acceptance:** propose **one line** saying what done observably looks like, drawn
     from his words: the behaviour, page, command or file that will show it is finished
     (`The Work page shows held beads with the reason beside each`). It restates his
     outcome as something checkable; it adds no requirement he did not state. Pass it as
     `--acceptance`. A bead filed with no acceptance is held by the advocates until one is
     written (bc-ip8t0.74), so leave it out only for an `epic`, where the children say
     what done is.
   - **Type:** `bug` if something is broken, `feature` for new behaviour, `epic` only if he
     says so, otherwise `task`.
   - **Priority:** 2 unless his words say otherwise ("urgent"/"P0" → 0, "someday" → 3 or 4).
   - **Edges:** if this session is clearly working on another bc- bead and this came out of
     it, pass `--dep discovered-from:<that id>`. If he names a parent, pass `--parent`.
3. **Write the description to a file** in the scratchpad with the Write tool, and pass it
   with `--body-file`. That keeps backticks and quotes away from the shell, where a
   backtick inside double quotes gets run as a command.
4. **Run the command once.** Single-quote the title; write a `'` inside it as `'\''`.
5. **Report** in two or three lines: the new id, the workspace it went into, title, type and
   priority, the acceptance line you proposed (so he can correct it with
   `bd update <id> --acceptance '…'`), plus any duplicate it flagged. Then stop. Don't claim it, start the work or open a session. An advocate
   picks up ready work by itself.

## Don't

- Don't refuse because a similar bead exists. File it and name the look-alike.
- Don't file more than one bead unless his text clearly lists several. If it does, run the
  command once per bead and report every id.
- Don't fall back to a bare `bd create` if the command fails. Report the error instead,
  because a bare `bd create` skips the owner label, the effort label and the duplicate check.

## No argument — answer the human beads

`/bdcz` alone walks Adam through the questions waiting on him (bc-rf9a7): the next human
bead, his answer, the next one, until he cancels or the inbox is empty. One helper does
both halves, through the beadcause daemon, so it sees the same inbox in the same order as
the Work page and answers through the same `/api/respond` (which knows what a pick that
starts work, a "not yet" and a PR's Merge each have to do):

```bash
node ~/.claude/skills/bdcz/inbox.mjs next [--skip <ws/id>,…]           # exit 10: none left
node ~/.claude/skills/bdcz/inbox.mjs answer <ws/id> --option <id> [--response '<note>']
node ~/.claude/skills/bdcz/inbox.mjs answer <ws/id> --response-file <scratchpad>/answer.md
```

`next` prints one card: key, title, how many are waiting, the question, its body and its
options as `[id] label — hint`. It leaves out cards addressed to somebody else and ones an
agent is already answering.

The loop:

1. Run `next` (with `--skip` listing every card skipped so far this loop). Exit 10 →
   tell Adam the inbox is clear (and how many he skipped), and stop.
2. Put the card to him with **AskUserQuestion**. The question text must stand on its own:
   `<ws/id> — <title>` plus the actual question in a sentence or two. Put the card's body
   in your message just before it, trimmed to what he needs to decide. Options:
   - the card's options, labels as printed (the hint is the option's description);
   - when it has more than three, show the three most likely and list the rest in your
     message, where he can pick one by name through "Other";
   - always a **Skip** option, and no "Stop" option. Cancelling the dialog is how he stops.
   For a card with no options, offer **Skip** plus one or two answers the body plainly
   suggests, if any. A typed answer comes through "Other". A proposal card says to
   answer it on the Work page; offer **Skip** only.
3. Act on the answer:
   - **Skip** → add the key to the skip list.
   - **An option** → `answer <ws/id> --option <id>`, plus `--response '<his words>'` if he
     added any. A delivery's *Request changes* needs a note, so ask for one first.
   - **Other (typed)** → if it names one of the options, treat it as that option, with
     the rest as the note. Otherwise write it to a scratchpad file and pass it with
     `--response-file`, exactly as he wrote it. Don't paraphrase his answer.
   Show the one line `answer` prints. If it exits 5 with "NOT settled", the card asks for
   a pick, so put the same card to him again with only its options. Any other failure:
   show the error, skip the card and go on.
4. Back to step 1. If he cancels a dialog or says stop, end the loop and say how many he
   answered and skipped.

Don't answer for him, don't argue with an answer, and don't open sessions or do the work
an answer commissions. The daemon hands it to an advocate.
