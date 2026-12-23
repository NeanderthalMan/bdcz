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
main checkout and `scripts/vendor.js` is run in the new tree, then the tree is locked. The
lock names the calling session's `claude` process: `b7e-branch pid <pid>`. Run with no
claude ancestor (from a person's terminal, or by the daemon) it names the parent process
instead, and says so: `b7e-branch shell pid <pid>`. The main checkout is never written to,
so its `git status` is byte-identical before and after.

It prints the path, the branch and the sha it started from, one per line. If the bead
already owns a branch or worktree (`lib/prior.js` `branchesFor`, plus the `<bead>-*`
branches this command makes), it returns that one instead and adds a fourth line saying
whether a session is live in it (`b7e-onbead`) or it is a dead earlier attempt. A branch
with no tree is re-attached at the same path.

A reused tree is locked too. An unlocked one gets our lock. An existing lock is replaced
(`lib/branch.js` `staleLock`) only when it no longer holds:

- its pid is gone, whatever the reason's shape, or
- it is `b7e-branch pid <pid>` and that pid is alive but is not a `claude` process. That is
  the per-call Bash wrapper that every lock written before `bc-tnd4y.13` named, or a pid
  the kernel has since reused.

Everything else is a claim and is left alone. That covers a live claude session's lock, a
reason with no pid, a resolver's `resolver pid <pid> #<pr>`, and a live
`b7e-branch shell pid <pid>`, which is a hand-run or daemon claim and is judged by
liveness alone.

When a lock is replaced, stderr says `relocked: the old lock (<reason>) named a gone or
non-claude pid`. The new lock is read back from git rather than assumed. If the
unlock or the lock did not take, stderr says `relock failed: …` with what the tree is
locked with now, or that it was left unlocked. The reuse still succeeds (exit `3`), since the
tree is no worse off than before.

Exit `0` created, `3` reused, `2` refused (bad usage, unknown workspace or bead, a failed
fetch, a `--from` that is not a commit, a path already in the way). `--from` skips the
fetch. The work is in `lib/branch.js`; `test/b7ebranch.mjs` replays the acceptance case
against a throwaway repo with a dirty, parked main.
