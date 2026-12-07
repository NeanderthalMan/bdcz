### What `bin/deliver.js` would do, before it does it — `b7e-deliverplan`

`bc-dgx7.214` is the audit finding behind it: nine sessions (`cl-7339.4`, `cl-7339.9`,
`cl-7339.3`, `cl-7339.6`, `cl-2yae`, `cl-7su.6`, `cl-7su.8`, `cl-13gt`, `cl-rg87`) each read
`deliver.js` before running it — to learn which repo it resolves from the cwd, which remote
branch `--branch` pushes to, whether it can force, and what it does to an already-open pull
request. Six then had to restore the PR title, because deliver.js retitles an open PR to
`prTitle(bead, --title || bead title)` and nothing said so up front.

```
b7e-deliverplan -w <workspace> -b <bead> [--dir <worktree>] [--branch <remote>] [--base <b>] [--title <t>] [--json]
```

It prints the resolved repo and how, local branch → remote branch, base and commits
ahead, the push action (`new`, `fast-forward`, `no-op`, or `rejected` — deliver.js never
forces), any existing PR (number, state, draft, base, and that its body is kept while a
comment carries the round's summary), the exact title and whether it **retitles** the open
PR, whether the delivery ends on the merge queue or a question card, and every condition
under which deliver.js would refuse (dirty tree, detached head, on the base, nothing
ahead, no resolvable repo). A PR whose base differs from the delivery's base — the stacked
case — is flagged, because deliver.js does not change a PR's base.

Exit `0` deliver.js would proceed, `1` it would refuse, `2` bad usage. Read-only: git
fetch/rev-parse and `gh pr view`; it never pushes or edits.

**Not a flag on deliver.js — yet.** `lib/deliverplan.js` calls the same helpers deliver.js
does (`baseFor`, `prTitle`, `pr.slugFor`, `pr.viewForBranch`), but the push/retitle/refuse
decisions are mirrored in `buildPlan`, not shared. If you change one of those branches in
`bin/deliver.js`, change `buildPlan` and `test/b7edeliverplan.mjs` with it.
