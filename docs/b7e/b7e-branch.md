### Make this bead its own worktree, off a fresh origin/main — `b7e-branch`

`bc-xl7n.282`. Done by hand in nine sessions (`bc-xl7n.278`, `bc-ip8t0.48`, `.69`, `.68`,
`bc-xl7n.271`, `bc-ip8t0.64`, `bc-xl7n.272`, `.273`, `bc-ip8t0.7`). The main checkout was
parked on another branch with uncommitted edits, so each session left it with `git
worktree add` and its own spelling of the path (`../bc-xl7n.278-wt`, absolute
`beadcause-wt-ip8t048`, `../beadcause-wt-<id-without-dots>`) and of the branch. Some ran
`git fetch` first and some did not; one hand `ln -s` failed with `node_modules/node_modules`;
one session's `git add -A` in the shared checkout committed a sibling's edits and its
sibling redid the whole fix. None of the trees was locked, and `b7e-worktree` only sets up
a tree that already exists.

```
b7e-branch -w beadcause -b bc-xyz [--slug <words>] [--from <ref>]
```

It fetches `origin` and makes `<main>/../<bead>-wt` on a new branch `<bead>-<slug>`
(the slug defaults to the bead's title) at `origin/main`. `node_modules` is linked from the
main checkout and `scripts/vendor.js` is run in the new tree, then the tree is locked with
the reason `b7e-branch pid <calling pid>`. The main checkout is never written to, so its
`git status` is byte-identical before and after.

It prints the path, the branch and the sha it started from, one per line. If the bead
already owns a branch or worktree (`lib/prior.js` `branchesFor`, plus the `<bead>-*`
branches this command makes), it returns that one instead and adds a fourth line saying
whether a session is live in it (`b7e-onbead`) or it is a dead earlier attempt. A branch
with no tree is re-attached at the same path.

Exit `0` created, `3` reused, `2` refused (bad usage, unknown workspace or bead, a failed
fetch, a `--from` that is not a commit, a path already in the way). `--from` skips the
fetch. The work is in `lib/branch.js`; `test/b7ebranch.mjs` replays the acceptance case
against a throwaway repo with a dirty, parked main.
