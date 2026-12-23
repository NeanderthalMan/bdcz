---
name: delivering
description: Committing, opening a pull request, or ending a run on a bead — check the branch is based on current main and what it actually ships, commit the house way, turn gate evidence into the --tests line, check the delivery call before it fires, and end the run (delivered or not) the way the next tick expects. Use when work is done and about to be committed or delivered, when asked "ship this bead", "open the PR", "sign off", or when giving up on a run that delivered nothing.
---

# Delivering — from a finished diff to an ended run

| When | Run |
|---|---|
| Is my worktree's base current, and what will land? | `b7e-fresh` (`--reset` to fast-forward a clean tree) |
| What does this branch ship, and will the delivery be refused? | `b7e-shipcheck` |
| What does it deliver against its own merge base? | `b7e-diff` |
| Commit, written the house way | `b7e-commit -w <ws> -b <id>` |
| Turn what actually ran into the `--tests` line | `b7e-verified` |
| Prove the new regression check fails without the fix, before it goes in `--tests` | `b7e-counterproof --dir <worktree> <fixed-path>... -- <suite>...` (not a hand `git stash`/`sed`) |
| Does that gate run still describe the tree I'm delivering? | `b7e-gated` |
| Check the delivery call against the branch before it fires | `b7e-vouch -w <ws> -b <id> --body <file> -- <deliver args>` |
| End a run that delivered | `b7e-signoff -w <ws> -b <id> --summary <f> --debrief <f>` (`--dry` first) |
| End a run that delivered nothing | `b7e-handback -w <ws> -b <id> --note <file>` |

Prose (summaries, debriefs, notes) always goes in a **file**, never a shell argument; see the
`tracker-io` skill.

For anything not in this table: `b7e-which "<your question in plain words>"`.
