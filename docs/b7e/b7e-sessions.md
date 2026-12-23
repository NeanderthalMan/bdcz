### Every Claude Code session this Mac knows about, and what the last boot did to it — `b7e-sessions`

`bc-5to5r.3`, from Adam's request on 2026-10-11: "beadcause should open a terminal to present
the status list of all current sessions upon startup". After a reboot the daemon brings back
the windows the machine took (`lib/rebootresume.js`), and until this existed the only record
of what it decided — which came back, which it declined and why — was a handful of
`[reboot]` lines in `~/Library/Logs/beadcause.log`, which is not where anyone looks on a
Monday morning with half their windows missing. The daemon now writes the decision down as
`rebootReport` in the app state, and this prints it beside the live session list and the
register `lib/sessionregister.js` keeps while the Mac is up.

```
b7e-sessions           name · where · bead · status · last transcript write, one row per session
b7e-sessions --json    the same rows as one object
b7e-sessions --watch   the live view, `beadcause-top` (bc-5to5r.7): busy/idle, context, cpu, memory, redrawn until q
```

The header says when this Mac booted, whether the reboot pass has run for *this* boot and
what it did (`2 reopened, 1 skipped`), and when the register was last polled. Then one row
per session, in this order:

| status | meaning |
|---|---|
| `live` | a process is answering right now — with `(reopened at boot)` when the pass is how it got there |
| `reopened` | the pass brought it back with `claude --resume`; no process yet, or one that has not written its record |
| `parked for its advocate` | a daemon window; its advocate resumes it through the dispatch seam, never the pass |
| `alive at shutdown, not yet brought back` | in the register from before the boot, and no pass has decided about it — a daemon that came up too late, or has not come up |
| `skipped — <why>` | the pass declined: its transcript grew since the boot (already back), its directory is gone (a retired worktree — reported, never resumed somewhere else), it is parked already, over the cap of 12 |
| `could not reopen — <why>` | the pass tried and iTerm or the shell said no |

**Where** is the directory said short: a worktree as `repo ⟶ worktree`, anything else by its
basename. **Bead** is the daemon's own record of what the window holds where there is one,
and otherwise a bead or JIRA key read off the window's `<project> - <task>` name — advisory,
and conservative (`re-run` is a word, `bc-5to5r` is a bead). **Last write** is the age of the
transcript's last line, which for a window that has not come back is when it last said
anything.

**Only this boot's report counts.** Last week's "reopened" says nothing about a window
today, so a report stamped with an earlier boot is not shown as status. The two readings of
the boot are compared with slack, because `os.uptime()` is whole seconds and the daemon and
this command read it up to a second apart.

**After a boot the daemon opens one window on this.** Only after a real boot — the pass
says `fresh`, which a hot swap at 3pm never does — and only when the pass had at least one
session to decide about, because a window announcing that nothing was open is noise on every
cold start. The window runs this command and leaves the shell at a prompt, the opposite of
every other tab beadcause opens, because a status window that closed the moment it had
printed would be read by nobody.

Reads the session records under `~/.claude/sessions`, `sessions.json` and `state.json`
under the config directory, and `stat`s one transcript per row. It writes nothing, opens
nothing and needs no token or daemon. `@grant read`.

## Searching the archive of earlier sessions (bc-ll2ic.1)

```
b7e-sessions bc-y3qk.4                   the archived sessions of that bead, its parent, siblings and children
b7e-sessions grep stuck sync bc-y3qk     git-grep every archived session.log / memory.md; bead ids rank first
  --before <iso>     only archives written before this time (default now) — replay "as of" a past run
  --from <host[:path]>   read another machine's archive instead of this one's (repeatable); --no-fetch uses the cached copy
  --limit N          grep: rows shown; bead: sibling and child sessions shown (default 12)
  --json
```

bc-ll2ic measured plain keyword search over `refs/beadcause/sessions/*` against the four
re-derivation cases `lib/prior.js` names: it found the earlier session in three, and every hit
came from the bead id or the family prefix (`/bc-y3qk\.[0-9]/`), never topic words. The fourth
lived in a pull request body, which `b7e-prior` reads. So this is those two lookups and no
model (`lib/sessiongrep.js`). A bead query prints each archived attempt — outcome, branch,
commits, the pull request its log or debrief named, the head of `memory.md`, and the
`git cat-file` line that reads the whole log. A word query ranks the bead's own sessions, then
its family's, then sessions whose text names the id or family, then prose-only. The `grep`
verb always searches text: `b7e-sessions grep bc-y3qk.4` lists the lines naming that id, where a
bare `b7e-sessions bc-y3qk.4` is the bead lookup.

**The archive is per machine, and the output says whose it read.** Its first line is
`archive searched: <host> — N refs, M sessions, <oldest> … <newest>; written before <time>`.
Only this machine's is searched unless `--from laptop` (or `host:path`) is given; that fetches
just the session refs into `~/.cache/beadcause/session-archive/<host>.git` and searches the copy.
Without `--from` the output ends by saying other hosts were not searched.
With `--from`, each `read it:` line carries `git -C <that archive>`, because the commit lives only
in that repo.

**It stays cheap for a wide family, and it says when it failed** (bc-ll2ic.2). A bead lookup always
shows every attempt of the bead and its parent. It shows only the `--limit` newest sibling and
child sessions and counts the rest, because the brief has every worker run it and a child of a
wide epic can have hundreds of siblings. A session's pull request is the github `/pull/N` URL
that deliver.js printed into its log. A `PR #N` in its debrief counts only when the log names
none. Word search takes the first matching line of each file (`git grep --max-count=1`). A
`git grep` that fails (a timeout, an unreadable blob) prints `! git grep failed …` under the
archive line, so its missing hits are not read as "no matches".

Replayed against the Mac archive as of 2026-08-18T16:32Z (`--from laptop --before 2026-08-18T16:32:00Z`):
`bc-zjab.1` prints its unfinished first attempt with its branch and two commits;
`bc-y3qk.4` prints bc-y3qk.5's PR #408.
