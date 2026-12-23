### Rename this session, on any host — `b7e-rename`

`bc-xl7n.296`, from the session audit. `b7e-signoff`'s rename step shelled out to
`~/.claude/rename-session.sh`, which the studio box does not have. Six sessions in a row
(`bc-3kcmf`, `bc-irzp7.2`, `bc-irzp7.4`, `bc-irzp7`, `bc-ip8t0.20`, `bc-ip8t0.80`) each read
`lib/retitle.js`, worked out their own pid and session id a different way, and hand-wrote a
`node -e` calling `retitle()` — some twice, once for the opening name and once for `QUEUED-`.

```
b7e-rename "<title>"            set the name, whole
b7e-rename --queued             prepend QUEUED- to the current name (what b7e-signoff does)
b7e-rename --bead <id> [title]  'Beadcause - <id> <title>'; the title comes from bd unless given (-w <workspace>)
b7e-rename --show               print the current name, write nothing
                                (--pid <n> names another session instead of the calling one)
```

The calling session is found the way the shell script found it, by walking up from this
process to the first ancestor with a `~/.claude/sessions/<pid>.json` (`ownClaudePid`). The
write is `retitle` in `lib/retitle.js`, to both stores: the record's `name` and a
`custom-title` line appended to the transcript, which `/resume` labels the conversation with.

It prints one line, `renamed <old> -> <new> (record ✓ transcript ✓)`, with ✗ for a store
not written. `--queued` on a name already saying `QUEUED-`/`DONE-` writes nothing and prints
`already <name>`. Exit `1` when neither store was written or no session was found; `2` for
bad usage.

Since bc-tnd4y.2 the script itself ships as `scripts/rename-session.sh` (with
`scripts/session-title.sh`), runs on Linux, and is linked to `~/.claude/` by
`npm run install-service` and by the daemon's promotion after a merge — so the studio box has
it too. `b7e-rename` stays: `--queued` and `--bead` are its own.

`b7e-signoff` uses `~/.claude/rename-session.sh` only where it exists (or `--rename-script`
names one) and `b7e-rename` everywhere else, so `--ending queued` renames on the studio box
with no flag.
