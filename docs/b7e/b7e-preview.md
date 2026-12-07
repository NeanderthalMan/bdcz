### Serve a worktree's UI for a while, then stop — `b7e-preview`

`bc-lca3m.11`, out of the `bc-lca3m.2` audit. Looking at the UI a worktree's change produces
meant re-deriving a wrapper from the `preview-worktree-with-standby-daemon` memory: start
`node bin/beadcause.js --port N --standby`, find a free port for it, ping `/internal/state`
with the token every five seconds so the backend's orphan guard does not end it a minute
in, and remember to stop it. Each step fails quietly by hand — skip the ping and the page
dies after sixty seconds; skip the stop and a second backend runs all week.

```
b7e-preview [<minutes>]                serve the checkout cwd is in, default 30 min, detached
b7e-preview <minutes> --foreground     the same in front of you; Ctrl-C stops it
b7e-preview <minutes> --root <dir>     serve <dir> instead
b7e-preview <minutes> --port <n>       bind <n> instead of a free port
```

It serves the **checkout cwd is in** (`git rev-parse --show-toplevel`), never its own — a
`b7e-*` typed by name runs the main checkout's `bin/`, and previewing main from a worktree
is the wrong answer it exists to avoid. It picks a port through `lib/portclaims.js`'s
`freePort`, the same claim the router makes, so it cannot collide with a test suite's
backend. Then it starts a keeper — the same file re-run with `--supervise`, detached in its
own process group, logging to `$TMPDIR/b7e-preview-<port>.log` — that runs the checkout's
`bin/beadcause.js --port <n> --standby` and touches `/internal/state` every five seconds.
It returns once the backend answers, printing the URL (with `?t=<token>`), the build, the
time it stops and the keeper's pid.

`kill <pid>` stops it early. If the keeper is killed outright, the backend's own orphan guard
ends it within a minute, so nothing is left running either way. Up to 480 minutes.

`--standby` is the safety property, as it is for the router: no poller, advocate, reaper or
Slack connection, so a preview never acts on the tracker by itself and never pushes a second
notification. It is still a real backend on the real config — what you click in it happens.
It binds loopback only.

Exit `0` up (or, with `--foreground`, ran its time); `1` the backend never answered, with the
tail of its log; `2` bad usage, or no `bin/beadcause.js` in the checkout. `@grant excluded`:
it leaves a server process running, which is a worker's occasion, not `dispatch`'s.
