### Which vitest failures are mine — `b7e-testdelta`

```sh
b7e-testdelta                                    # the checkout cwd is in, base origin/main
b7e-testdelta --dir ../wt --base origin/main     # another worktree
b7e-testdelta --json
b7e-testdelta -- src/pbac                        # everything after -- goes to vitest
```

`bc-dgx7.213`, from Northwind's `cl-7339.1` and six more sessions. Each ran vitest in a
worktree with borrowed or symlinked `node_modules`, got a red exit, and classified the red
by hand — four different ways: grepping a scratch log for `FAIL`, comparing against a
remembered baseline (34/658 vs 33/618), re-running the whole suite with `origin/main`'s
versions of the changed files (which doubled the run and disturbed the tree), or reading a
`Failed to load url fast-json-stable-stringify` and calling it environmental by eye. One
of them found vitest's exit code came from failing to `mkdir` its cache through a dangling
symlink (`ENOTDIR`) while all 564 tests passed.

It runs vitest once with the JSON reporter writing to a temp file. If anything failed, it
re-runs **only the failing files** at the base ref in a throwaway detached worktree
(`node_modules` linked in, removed afterwards), so the working tree is never written to;
`git status` is compared before and after and the report says so. Every failure gets one
label: **NEW** (passes at the base or does not exist there), **ALREADY-RED** (fails at the
base too), **LOAD-ERROR** (the file could not import a module, with the package named —
the borrowed-`node_modules` case; environmental whatever the base says). A non-zero vitest
exit with no failing test is traced to its cause (`ENOTDIR`/`ENOENT`/`EACCES` on a path) and
reported as the environment, not as a test failure. If the base cannot be checked out,
failures are called NEW with the reason, never silently dropped.

Exit codes: `0` no NEW failure. `1` at least one NEW. `2` bad usage, or no vitest to run
(a dangling `node_modules` symlink is named). `3` vitest produced no report, or exited
non-zero for a reason that is neither a failing test nor a recognised environmental cause.
Classification is `lib/testdelta.js`; `test/testdelta.mjs` drives it with a fake vitest.
