---
name: testing-gate
description: Running tests or a gate in beadcause or a bead-tracked repo, or reading why one failed — pick the suites a diff actually touches, start a long gate detached so it survives the call, watch it, read a failure's output from the run record, and tell your own failure from one already red on main or a flaky one. Use whenever about to run npm test / a suite / the gate, when a suite fails, or when asked "run the tests", "is this red on main", "is it flaky".
---

# Testing — the gate, and reading what it said

**Start a long gate with `b7e-detach`, not `run_in_background`.** A gate run inside one Bash
call dies with it; `b7e-detach` gives it a session of its own and returns a run id.

| When | Run |
|---|---|
| Which suites cover my diff? | `b7e-affected` (`--why` for the reason each matched) |
| Run them | `b7e-detach` (the narrowed gate) · `b7e-gate --only <suite>` for a short one in-call |
| A couple of named suites, in one call the worktree guard allows | `b7e-suite` |
| How far has it got, what's red? | `b7e-watch` · `b7e-watch --wait` |
| What did the failing suite actually print? | `b7e-why` — read this **before** re-running anything |
| Did the gate really run this suite? | `b7e-ran <suite>` · `b7e-ran --missing` |
| Is this failure mine, or already red on main? | `b7e-stillred <suite>` · `b7e-blame <suite>` |
| Does it fail only sometimes? | `b7e-flake <suite> --runs 10` |
| Does it pass on Linux (CI)? | `b7e-linux` |

**In a worktree, run the worktree's own copy.** A bare `b7e-affected` on PATH is the main
checkout's and reads the main checkout's diff ("no changed files"). Pass
`--dir <worktree>`, or run `node bin/b7e-<name>` from the worktree.

The full run record is in `.claude/gate-runs/<run-id>.jsonl`; `b7e-why` reads it for you.

For anything not in this table: `b7e-which "<your question in plain words>"`.
