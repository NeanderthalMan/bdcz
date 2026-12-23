---
name: on-a-bead
description: Starting or resuming work on a bead (bc-, cl-, dv-, sp-, any id) — get its whole context in one call, check whose move it is, whether another window is already on it, and whether the work already landed or was done elsewhere, before reading files by hand. Use at the start of any session about a bead, when handed a bead id, or when asked "pick up bc-x", "work on this bead", "what's the state of cl-y". Also when a Bash call is refused as "too complex to verify that it stays inside the worktree" — the answer is `b7e-sh`.
---

# Starting on a bead — the b7e- commands to reach for first

Run these **before** opening files or `bd show`-ing by hand. Each one replaces a hand-assembled
sequence earlier sessions kept repeating. `-w` is the workspace name (`beadcause`,
`northwind`, …), `-b` the bead id.

| When | Run |
|---|---|
| Opening on a bead — its fields, family, thread, notes, what earlier runs left | `b7e-context -w <ws> -b <id>` (or `b7e-orient` for the shorter view) |
| Working in beadcause and want the repo brief (spec index, worktree, gate, what's owed) | `b7e-brief` |
| Is this bead an agent's move or Adam's? | `b7e-turn -w <ws> -b <id>` |
| Is another live window or session already on it? | `b7e-onbead -w <ws> -b <id>` |
| Was this already done — on main, on a branch, in a sibling? | `b7e-prior -w <ws> -b <id>` · `b7e-landed <id>` |
| Is it a duplicate of something already filed (open or closed)? | `b7e-dup -w <ws> -b <id>` |
| Has Adam already ruled on this topic? | `b7e-ruled -w <ws> -b <id>` |
| A Bash call refused as "too complex to verify that it stays inside the worktree" (loops, `$$`, several `git` steps chained) | write the steps to a file, then `b7e-sh script.sh` — or `b7e-sh -c '<steps>'`; `--dry` checks it first |

`b7e-turn` saying it is Adam's move, or `b7e-onbead` showing a live session, means stop and say so
rather than start.

Do not split a refused script into many one-line calls and do not wrap it in `zsh -c`: `b7e-sh` reads the whole
script first and runs it in one call, refusing only lines that leave the worktree (`--allow <dir>` names extra roots).

For anything not in this table: `b7e-which "<your question in plain words>"` ranks every
command against it.
