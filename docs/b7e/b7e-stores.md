### Are this host's learning stores the same as the other hosts', and where does each one live — `b7e-stores`

When the personal daemon moved to studio on 2026-11-17, every `refs/beadcause/*` store
stayed on the laptop that wrote it: bc-ip8t0.1 counted 1,172 session archives there against
70 on studio, 323 staged debriefs against 11, 1,226 worker notes against 21. A studio worker's
`b7e-context` was drawing on about 2% of what earlier sessions had learned, and the outcome
rollup read every week before 2026-11-18 as missing. `b7e-stores` and the daemon sweep behind
it (lib/storesync.js, bc-ip8t0.35) replicate those stores through one hub on the tailnet.

```
b7e-stores                 sync once, now (the daemon does this every stores.seconds)
b7e-stores --check         compare every replicated ref with the hub; exit 1 if any differ
b7e-stores --init          create the hub as a bare repo — a local path, on the hub's host
b7e-stores --hub <url>     another hub for this run only
b7e-stores --json          the machine-readable form
```

**Setting it up.** On the hub host (studio): `b7e-stores --hub ~/.local/share/beadcause/stores.git --init`,
then `"stores": { "hub": "/home/<you>/.local/share/beadcause/stores.git" }` in its config. On
every other host: the same key as an ssh url to that path over the tailnet
(`"hub": "neo-studio:.local/share/beadcause/stores.git"`), with that host's ssh key in
the hub host's `authorized_keys`. The first sync on a new host pulls everything; the first sync
of a host that already has stores merges them with what the hub holds.

**Where each family lives, and why.**

| Family | Travels? | Why |
|---|---|---|
| `sessions/<bead>` | yes, unless the bead is cl- | a whole snapshot per commit; a diverged chain is replayed, so every run is on it once |
| `debrief/<bead>` | yes, unless the bead is cl- | union of entries; a debrief consumed on one host is deleted on the others |
| `agents/<kind>`, `agents-archive/<kind>` | yes, per checkout | three-way per note key; both changed, the newer `at` wins |
| `audits`, `curator` | yes, per checkout | the cumulative `state.json` merged field by field, runs counted once |
| `outcomes/<ws>`, `skillchecks/<ws>` | yes, unless the workspace is cl- | derived; the newer copy wins and the next recompute rebuilds it |
| `agentlogs` | **records only** | the chain mixes every workspace, so it is never pushed: run records of a cleared workspace and bead are projected onto a hub chain of their own and appended to the other host's chain. cl- runs and every disposal stay home, and bodies never travel — an imported run says `present: false` and names the `host` holding its body |
| `memory`, `bus/*` (common repo) | **records only** | the same projection, onto `refs/storeshared/*` on the hub. An entry or message travels only if it carries a cleared bead `prefix`, which lib/memory.js stamps from `BEADCAUSE_BEAD` since bc-ip8t0.51 — older entries and writes made without a bead have none and stay home. Memory: newest `at` per agent and key wins. Bus: a message arrives with the receiving topic's next `seq`. A topic named for a cl- workspace stays home whole |
| everything else under `refs/beadcause` | no | per-host or derived from the tracker each host reads itself |

**The Northwind boundary.** Any workspace whose bead prefix is `cl` (or that `stores.keepLocal`
names) is never synced, nor is any checkout it shares with another workspace; inside a synced
checkout a `cl-` session, debrief or rollup is never pushed and never imported. A workspace whose
prefix cannot be read is skipped rather than assumed clean. A record in a mixed chain travels only
when the workspace or bead prefix it names is one this host serves and has placed — a prefix
nobody here can place stays home. The hub itself is refused if it is on
GitHub or any public host, over http(s), or one of the checkout's own remotes — `refs/beadcause/*`
never goes to origin.

**The check fails loudly.** `--check` exits 1 when any replicated ref differs from the hub
(`only-here`, `only-on-hub`, `ahead`, `behind`, `diverged`) or a projected chain has records not yet
on the other side (`unsynced`), when a checkout cannot be compared,
or when a host's heartbeat on the hub (`refs/storehosts/<host>`, counts only) is over seven days
old. The daemon logs the first failure per checkout and the recovery.
