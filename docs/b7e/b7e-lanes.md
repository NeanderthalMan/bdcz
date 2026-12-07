### Which sibling bead owns this file — `b7e-lanes`

`dv-5i2.183` wrote `scripts/b7e_lanes.py` in delmar: for a bead, its siblings (same parent,
or `--label`), each one's unmerged branch, the files it *claims* (named in its prose) and
*touches* (changed on its branch), and for each PATH given who owns it — claimed, touched,
unclaimed or contested. `dv-5i2.185` makes it a command, because a worker session's
permission list has `Bash(b7e-lanes:*)` and not `python3 scripts/…`.

```
b7e-lanes dv-5i2.171                          siblings, branches, claims, touches
b7e-lanes dv-5i2.171 reference/SPECIES_GUIDE.md   and who owns that file
b7e-lanes dv-5i2.171 --label entry-279 --closed --json
b7e-lanes --dir <checkout> dv-5i2.171         look for the script in another checkout
```

It adds nothing: arguments go to the script verbatim, and its output and exit status come
back unchanged. The script is looked for in the checkout cwd is in, then that repo's main
checkout (a worktree on a branch that predates the script still works); neither has one,
exit `4`. Read-only — `bd --json` and `git` reads — so it is `@grant read`.
