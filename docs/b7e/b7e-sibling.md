### Make a fresh, locked worktree in a sibling service repo — `b7e-sibling`

`cl-rg87.4`. A session rooted in `architecture` usually has its code in another Northwind
service repo, which `EnterWorktree` cannot reach, so the worktree is made by hand. Six
sessions did (cl-rg87, cl-2yae, cl-13gt, cl-7su.8, cl-7su.6, cl-7339.6) and no two spelled it
alike: two named the local branch after the PR branch, which makes every later `git checkout`
of it elsewhere fail; one used `git worktree add -f` because a dead worktree held the PR
branch; whether it was locked, and which ref it started from, varied.

```
b7e-sibling <repo> <slug>                       from origin/main
b7e-sibling <repo> <slug> --at <PR branch>      from origin/<PR branch>; push target HEAD:<PR branch>
b7e-sibling <repo> <slug> --at <sha|tag>        from any other ref
  --bead <id>   recorded in the lock reason     --json   machine-readable
  --no-fetch    skip `git fetch origin`          --root <dir>   parent of the repos (default ~/northwind.dev)
```

It prints the worktree path, the branch, HEAD and subject, the push target, whether HEAD is
behind `origin/main`, and the lock. Exit `0` created, `2` refused (bad usage, not a checkout,
unresolvable `--at`; nothing created), `1` git failed part-way.

**The branch is always `worktree-<slug>-<tag>`, never the PR branch's name** — so the PR
branch is never "already checked out" and `-f` is never needed, even while a dead worktree
holds it. For `--at <PR branch>` the new branch's upstream is set to `origin/<PR branch>`, so
a plain `git push` lands there (`push.default=upstream`). Without `--at` it is created
`--no-track`, so a plain push can never aim at `main`.
