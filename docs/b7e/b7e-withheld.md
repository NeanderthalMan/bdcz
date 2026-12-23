### Why isn't the advocate opening a window on this bead — `b7e-withheld`

`bc-ip8t0.89`: on 2026-12-21, `bd ready` listed 212 Delmar beads while that workspace's
advocate said "nothing ready" and had launched nothing for 39 hours. `bd ready` cannot see
the advocate's own rules (not under an epic, no acceptance, waiting on children and the
rest), so a session that used it to check whether a bead was queued got the wrong answer.

```
b7e-withheld -w <workspace>                 the advocate's tick note, its queue, each hold with its count and fix
b7e-withheld -w <workspace> -b <bead>       and why that bead is queued, withheld or absent
b7e-withheld -w <workspace> --json          the machine-readable form
```

The daemon writes each advocate's note, queue, last launch and per-bead hold reason to
`withheld.json` in its config directory, rewriting it only when something changes. The
command reads that file and never calls `bd`. A bead comes back in one of three states:
`queued`, with its place; `withheld`, with the rule, its fix and the advocate's own
sentence; or `absent`. Absent means no rule holds it and it is not queued, so it was
filtered out before the hold rules ran: closed, blocked, deferred, or carrying a label such
as `human` or `unendorsed`.

A summary more than ten minutes old is flagged as stale. Exit codes: `0` printed, `2` bad
usage, `4` no summary for that workspace.

The same counts feed the daily withheld-work card (`advocates.withheldReportHours`,
lib/withheld.js). Read-only, `@grant read`.
