### How do I read files and settings off the other machine — `b7e-peer`

`bc-tnd4y.21` is the session audit of five beads (`bc-tnd4y.1`, `.2`, `.3`, `.4`, `bc-00jhc`)
that each had to look at the Mac from the studio box and each built its own way in: a
`for` loop of `scp` into a hand-made scratch directory, `ssh laptop 'cat …'` with no
timeout and no `BatchMode` (its 29KB of output was too big to show), an inline `python3`
one-liner over ssh to dump hooks, a `jq` loop that had to discover by hand that one
`settings.json` is a symlink to the other, and `pmset -g log | grep` for a display wake. An
earlier attempt had used the raw tailnet IP and was refused on host-key verification.

```
b7e-peer [<host>] <path...>                    copy the paths into the scratch dir; one line per file
b7e-peer [<host>] --settings                   statusLine + every hook, from each ~/.claude* settings.json
b7e-peer [<host>] --log pmset --since <iso> --until <iso>
                                               Sleep/Wake/Display events in the window, in UTC
  --out <dir>   scratch root (default: a per-session dir under the temp dir)
  --json        the machine-readable form
```

**Host.** An alias from `~/.ssh/config`, taken from the `peerHost` config key (default
`laptop`) when none is named. A raw address is refused (exit 2). Every call is
`ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes`, with a 90s cap.

**Paths.** `~/…` is the *peer's* home: the local shell's expansion of it is mapped back.
Symlinks are followed on copy, so the scratch file has the content; the listing line says
`size  mtime  path -> target` so the link is not a surprise. Files land under
`<scratch>/<host>/<absolute peer path>`.

**Settings.** The settings files are copied and parsed here, not on the peer, so nothing
needs `python3` or `jq` there. One row per hook command, `dir kind event matcher command`;
a `settings.json` that is a symlink is marked `[settings.json -> target]`.

**Failures** each have their own line and exit 3: `unreachable`, `host-key`, `auth`,
`timeout`, `ssh-failed`, `remote-failed`, `copy-failed`. Exit 4 means a named path does not
exist on the peer. The peer is only ever read: `find`, `stat`, `readlink`, `wc`, `tar -c`,
`pmset -g log`.

The seam for tests is `B7E_PEER_SSH`, naming another program in place of `ssh`
(`test/b7epeer.mjs` runs the real remote script against a fixture home).
