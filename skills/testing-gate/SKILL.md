---
name: testing-gate
description: Running tests or a gate in beadcause or a bead-tracked repo, or reading why one failed — pick the suites a diff actually touches, start the pre-delivery gate detached and wait on it without a log or a Monitor loop, read a failure's output from the run record, and tell your own failure from one already red on main or a flaky one. Use whenever about to run b7e-shipgate / npm test / a suite / the gate, when waiting on a gate in the background, when a suite fails, or when asked "run the tests", "is this red on main", "is it flaky". Also when proving a test catches a fix — a hand-run "break it, run the test, put it back" is `b7e-mutate`.
---

# Testing — the gate, and reading what it said

## The gate before delivering: two calls

    b7e-detach --dir <worktree>     # start it; prints the run id and returns at once
    b7e-watch --wait                # from the worktree, Bash timeout 600000; again until "done"

`b7e-detach` runs the same narrowed selection `b7e-shipgate` does, and delivery accepts its
green record for HEAD the same way. The gate gets a session of its own, so it outlives the
call that started it. `b7e-watch --wait` blocks for up to 570 s, then prints one line:
suites done out of total, and each red suite tagged with whether `origin/main` fails it
too. A window blocked in a call is busy, and the idle sweep never parks a busy window, so
you don't need a `Monitor` loop or `tail` on a log to stay alive. When the line says
`done`, the exit code decides: `0` means green, or red only where `origin/main` is red
too; `1` means a red suite is yours.

Sessions keep writing their own instead: `b7e-shipgate > gate.log` in the background, then
`grep` and `tail` on the log from a `Monitor`. Skip it. A grep for `fail` matches suite
names on a clean run, and the log can't tell you whether a red suite is already red on
`origin/main`.

| When | Run |
|---|---|
| Which suites cover my diff? | `b7e-affected` (`--why` for the reason each matched) |
| Run them | `b7e-detach` (the narrowed gate) · `b7e-shipgate` in-call when it will finish inside one call · `b7e-gate --only <suite>` for one suite |
| A couple of named suites, in one call the worktree guard allows | `b7e-suite` |
| How far has it got, what's red? | `b7e-watch` · `b7e-watch --wait` |
| What did the failing suite actually print? | `b7e-why` — read this **before** re-running anything |
| Did the gate really run this suite? | `b7e-ran <suite>` · `b7e-ran --missing` |
| Is this failure mine, or already red on main? | `b7e-stillred <suite>` · `b7e-blame <suite>` |
| Does it fail only sometimes? | `b7e-flake <suite> --runs 10` |
| Does it pass on Linux (CI)? | `b7e-linux` |
| I just wrote a check for a fix — is it red without the fix? | `b7e-counterproof --dir <worktree> <fixed-path>... -- <suite>...` — never `git stash` or `sed`; it restores the tree even on Ctrl-C or a timeout (not SIGKILL) |
| The file holds two fixes — does my check catch this one? | `b7e-counterproof --dir <worktree> <path>:<a>-<b> -- <suite>...` reverts only the changed blocks touching lines a-b |
| Does my test actually catch the bug? (break the line, run the test, restore) | `b7e-mutate --file <f> --from "<old>" --to "<broken>" --test "<test cmd>"` — or `--plan mutations.yaml` for several |

**In a worktree, run the worktree's own copy.** A bare `b7e-affected` on PATH is the main
checkout's and reads the main checkout's diff ("no changed files"). Pass
`--dir <worktree>`, or run `node bin/b7e-<name>` from the worktree.

The full run record is in `.claude/gate-runs/<run-id>.jsonl`; `b7e-why` reads it for you.

Do not hand-roll the backup, `sed`, test, `cp` back loop to mutation-test a change: `b7e-mutate` runs the test
unmutated first (red baseline refuses), backs the file up outside the tree, clears stale `__pycache__`, fails if
`--from` matches nothing, and restores even when killed. Exit 0 means every mutation was caught, 1 means one survived.

For anything not in this table: `b7e-which "<your question in plain words>"`.
