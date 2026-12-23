### Why does a shipped command keep being done by hand — grant, mentions, ledger misses — `b7e-missed`

`bc-xl7n.473`, filed by the session audit against six sessions (`bc-xl7n.466`, `.467`,
`.468`, `bc-tnd4y.52`, `bc-khoe.72`, `.73`) that each worked a "`b7e-X` keeps being done by
hand" bead. Each one ran the same diagnosis from scratch: `sed -n` over the command's
header for its `@grant`, a grep of `lib/toolbelt.js`, `lib/session.js` and the skills for a
mention, a `node -e` over `refs/beadcause/audits:state.json` to pull the command's misses
(four different ways between them), and `git log -S` to date the mention against the miss.
The last step is the one that decides the bead, and `bc-xl7n.467` handed back because doing
it by hand left it unsure.

```
b7e-missed <command>               grant, mentions, ledger misses
b7e-missed <command> --sessions    also what each cited session ran instead
b7e-missed <command> --dir <root>  another checkout — this is how it is tested
b7e-missed <command> --json        the report as one object
```

It prints the command's `@grant` and whether `DEFAULT_TOOL_LIST` carries it; every file
among `skills/*/SKILL.md`, `lib/session.js` and `docs/` that names it, each with the commit
and date the name first landed there; and every miss row the audit ledger holds for it, each
marked `before` or `after` the newest mention, with the days since the last miss. A command
nothing names prints `never named`, and its misses are marked `unmentioned`.

**What the sides mean.** A miss before the newest mention says nothing about the mention:
the worker had nothing to find. A miss after it is the evidence that workers do not find it
where it is written. The command's own page, `docs/b7e/<command>.md`, is not counted as a
mention, because no worker reads it unprompted. `--sessions` adds, for each cited session
that still has an archived log, the first few Bash commands it ran that did not name the
command.

**Not a verdict.** It does not decide whether 30 days have passed clean; it prints the
dates and the day count and leaves the call to whoever is reading.

Read-only: files, `git log -S` and `git cat-file` over refs.
