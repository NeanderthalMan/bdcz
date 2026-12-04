### Remove a command, its docs page and its registrations in one change — `b7e-retire`

`bc-ip8t0.43`, split from `bc-ip8t0.17`. Retiring a `b7e-*` command meant finding by hand
everything that names it: `bin/<cmd>`, `docs/b7e/<cmd>.md`, its `package.json` and
`package-lock.json` `bin` lines, and the test that spawns it. This is the inverse of what
`b7e-scaffold` and `b7e-register` write.

```
b7e-retire b7e-thing             what would go, and what blocks it (a dry run)
b7e-retire b7e-thing --apply     do it in the working tree
b7e-retire b7e-thing --commit    do it and make the one commit (on a branch, never main)
```

It removes `bin/<cmd>` (or `.js`), `docs/b7e/<cmd>.md`, the test files that spawn it and
nothing else, and the command's line in both `bin` maps. The `~/.local/bin` shim is
generated from `package.json` (`lib/binshims.js`), so the next `npm run install-service`
removes it; the grant list is derived from each tool's own header (`lib/tooldecl.js`), so
deleting the file deletes the declaration.

**It refuses (exit 2) while any other file in `bin/`, `lib/`, `skills/`, `test/`, `scripts/`
or `public/` still names the command** — a spawn, a doc pointer or a comment all count.
Files under `docs/` and the README that mention it are listed as `mention` and do not
block. A paired `lib/` module is left alone, since it may have other users. `--commit`
refuses on `main` and on a dirty tree, so the commit is one change.
