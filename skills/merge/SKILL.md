---
name: merge
description: Approve a pull request and hand it to the beadcause merge queue — records Adam's approval on the pull request itself and on its bead, then the MergeAdvocate downmerges it, judges its checks against what the base is already failing, merges it, and closes the work bead. Use when Adam says "/merge", "merge it", "this is approved, merge it", "put it on the merge queue", "queue this PR", or approves a delivery card / a PR the queue handed back. Takes an optional PR number, PR URL or bead id; with none it uses the pull request for the current branch.
---

# /merge — approve a pull request into the merge queue

**This does not merge anything, and calling it *is* the approval.** Adam invoking this
skill is the decision — there is no separate approve step to wait for. It records that
approval in two places, on the pull request itself and on the pull request's bead, and
puts it where the beadcause merge queue will pick it up — a minute or two, since the
queue's cheap "is anything waiting" read is a cached one. The queue then brings the base
into the branch, judges the checks against whatever the base is *already* failing, merges
one pull request per repo at a time, and closes the work bead and the queue entry
together. Every gate still applies: a check this branch broke, or a conflict, comes back
as a card in the inbox with the approval still on it.

Use it instead of `gh pr merge` and instead of the phone's **Merge** button whenever the
decision is being made here, in the session that has the diff in front of it.

## The one command

```bash
beadcause-merge                      # the PR for this checkout's branch
beadcause-merge 349                  # by number, in this checkout's repo
beadcause-merge https://github.com/…/pull/349
beadcause-merge -b bc-okja           # by the work bead it carries
beadcause-merge -w architecture 12   # a repo whose checkout is elsewhere
beadcause-merge --dry-run            # (-n) say what it would do, write nothing
```

`npm run install-service` puts `beadcause-merge` on PATH (a shim in `~/.local/bin`,
`lib/binshims.js`), on macOS and Linux alike. If it says `command not found`, the install
step was skipped or the shell predates it — do not give up after the decision has been
made: run the same file directly, `node <checkout>/bin/merge.js …`, where `<checkout>` is
the beadcause checkout this skill is linked from (`readlink ~/.claude/skills/merge` names
`<checkout>/skills/merge`), and tell Adam to re-run `node scripts/bin-shims.mjs` there.

It works out the workspace from the checkout it is run in, so run it **inside the repo the
pull request belongs to** (a worktree is fine) or pass `-w`. `--dir <checkout>` names one
without cd-ing.

## What to do

1. **Know which pull request.** Take it from what Adam typed — a number, a URL, a bead id.
   With nothing given, it is the pull request for the branch of the checkout you are in;
   say which one that is before acting on it, because a session in the wrong worktree
   would otherwise approve somebody else's branch.
2. **Say what it is.** One line: number, title, and whether the checks are green
   (`gh pr view <n> --json title,statusCheckRollup,mergeStateStatus`). Adam has approved
   the change, not necessarily the state of CI, and a red check is worth naming *before*
   the queue refuses it — the approval is still worth recording, the merge just will not
   happen yet.
3. **Run it.** Read the line it prints:
   - `queued #N <url> <bead>` — it is on the queue.
   - `approved #N <url> <bead>` — it was already on the queue and moving; the approval is
     recorded and nothing was moved.
   - `already merged #N …` — nothing to do.
   - a `beadcause-merge:` line on stderr naming other open beads about the same pull
     request — repeat it to Adam, those need closing or superseding.
4. **Record the approval on the pull request.** The bead is what the queue reads, but
   the decision belongs where the diff is, so post it as a review on the pull request:

   ```bash
   gh pr review <n> -R <owner/repo> -c -b "Approved by Adam via \`/merge\` — handed to the beadcause merge queue as <bead>.

   The queue brings the base into the branch, judges the checks against what the base is already failing, and merges; it closes the work bead when the merge lands."
   ```

   Use the bead id the command in step 3 just printed, so the pull request and the tracker
   name each other. **A review comment (`-c`), never `--approve`** — the reason is under
   *What not to do*, and it is a hard GitHub refusal rather than a preference.

   **Only once.** On the `approved #N` and `already merged #N` paths, check for one of
   these already on the pull request (`gh pr view <n> --json reviews`) and do not post a
   second — a queue that was already moving does not need re-approving out loud.

   **If it fails, say so and carry on.** The approval that governs the merge is the one on
   the bead, and the queue never reads GitHub reviews. A failed comment is a missing
   record, not a missing approval, and it must not be reported as a failed `/merge`.

5. **Say what happens next**, briefly: the queue picks it up on its next tick, merges if
   the gates pass, and closes the work bead; if the gates refuse it, the bead comes back
   to the inbox as a card saying why. Do **not** poll for it.

## What not to do

- **Do not merge it yourself.** No `gh pr merge`, no `/api/pr/merge`. The queue exists so
  that one thing at a time goes into `main`, with the base's own failures accounted for —
  a merge made beside it is the position bc-r941 removed. If Adam explicitly asks for the
  merge *now* rather than for the queue, say plainly that this skill queues it, and let
  him choose.
- **Do not use `gh pr review --approve`.** GitHub refuses to let an account approve a pull
  request it opened, and `gh` usually authenticates as the same account that opened the
  pull request (beadcause's sessions open them with your own `gh` login — on Adam's
  machines that is `mordam`) — so `--approve` returns **422**, at the point where the
  decision has already been made. `-c` is what a self-authored pull request accepts, which
  is why step 4 posts a review *comment* and why upgrading it to `--approve` breaks it.
  Verified 2026-08-19: `gh api user` is `mordam`, as is the author of #502, #500, #488,
  #487 and #486.
- **Do not treat GitHub's green *Approved* as the thing that gates a merge here.** `main`
  has no branch protection, so no review is required and none is consulted. The approval
  the merge actually turns on is `approved`/`approvedBy` in the merge-bead's notes, read by
  `gateVerdict`; the pull request comment is the human-readable record beside it, not a
  second gate.
- **Do not file a bead by hand** when the command says it filed one — and never file a
  second bead about a pull request that already has one. One pull request, one blocker on
  the work bead; two is a work bead that cannot close.

## When it says it filed a new merge-bead

That is the case where nothing in the tracker was about the pull request — usually one
Adam opened himself. If the work it carries *does* have a bead, pass `-b <bead>` so the
merge closes it; without one, the queue merges the pull request and closes only its own
entry.

## Where the machinery is

- `lib/mergeadmit.js` — decides which bead is admitted and how (the inverse of
  `lib/mergeraise.js`, which is what handed it back).
- `lib/mergequeue.js` / `lib/mergeadvocate.js` — the queue and its gate.
- The approval lives in the merge-bead's own `notes` block as `approved`/`approvedBy`, and
  `gateVerdict` takes it in place of a GitHub review.
