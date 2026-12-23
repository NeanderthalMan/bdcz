---
name: merge-conflicts
description: Merge, rebase or downmerge trouble — list every conflict hunk with both sides and resolve named hunks, see what another worktree is adding to the same file, find out before merging whether a branch and a sibling will merge cleanly and still pass, learn why a file keeps conflicting, and land a branch that never reached main. Use on a conflicted merge, before downmerging main into a branch, when two worktrees touch one file, or when an old branch needs relanding.
---

# Conflicts — resolve them, or see them coming

| When | Run |
|---|---|
| Every conflict hunk in the tree, addressable, both sides | `b7e-hunks` · `b7e-hunks <file>#<n>` to print one |
| Take one side for named hunks, then stage what's clean | `b7e-hunks --take ours\|theirs <file>#<n>...` · `b7e-hunks --stage` |
| What is that other worktree adding to this file? | `b7e-peek <worktree-or-branch> <path>` |
| Will this branch and a sibling merge, and does the result pass? | `b7e-premerge` (`--against <branch>`) |
| Why did this file's merges conflict? | `b7e-hotspot <file>` · `b7e-hotspots` for the repo |
| Is this branch based on current main, and what landed since? | `b7e-base` |
| Land a branch that never reached main onto today's main | `b7e-reland <branch> --dry-run`, then `--how merge\|squash\|pick` |
| Where does this exist, if not on main? | `b7e-unlanded <symbol-or-path>` · `b7e-trace <bead-id>` |

A clean merge with a green suite can still hide a rename the other side made: grep for what
it renamed before calling it done.

**Before downmerging main into a branch, give the branch main's `.gitattributes`.** Git
uses the merging tree's copy, so a stale one applies `union` to files main took off that
list and quietly keeps what main deleted (bc-wxdro). When the branch never edited the file:

```sh
git diff --quiet origin/main...HEAD -- .gitattributes && git checkout origin/main -- .gitattributes
git diff --cached --quiet -- .gitattributes || git commit -m "seed .gitattributes from origin/main before the downmerge (bc-wxdro)" -- .gitattributes
```

`b7e-remerge --merge` does this for you (lib/seedattrs.js).

For anything not in this table: `b7e-which "<your question in plain words>"`.
