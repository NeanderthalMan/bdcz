### Which delivery checks this machine cannot satisfy, before the gate — `b7e-hostcan`

`bc-1kwl.46` is the audit finding: three sessions (`bc-1kwl.41`, `bc-ip8t0.21`,
`bc-1kwl.17`) each learned the host had no Chrome only after the work was done — by a
failing `b7e-eyeball`, a hand-run `find` for a browser, a `scripts/*-check.mjs` that could
not start — and the first two then ran the full gate before deliver.js refused at exit 8
for missing phone-width screenshots.

```
b7e-hostcan [--dir <worktree>] [--base <branch>] [--json]
```

It diffs the checkout against the base (default `origin/main`, plus uncommitted paths) and
prints one line per host-dependent need: `public/` changed (the shots deliver.js demands —
`visualFiles` / `pictureEvidence` in `lib/shotevidence.js`) and `scripts/*-check.mjs`
touched. Each line says `Chrome: ok` or `Chrome: missing`, found by the rule the checks
launch by (`findChrome` in `lib/chromebin.js`: `CHROME_PATH`, the system installs,
Playwright's Chromium) and naming what it tried. A missing line also names the label:
put `host:mac` on the bead and stop, rather than run the gate. It never starts a browser.

Exit `0`: everything the diff needs is satisfiable here. `1`: at least one is missing.
`2`: bad usage. Note that a Linux box with Playwright's Chromium (studio, since
`bc-p4xiy`) answers `ok`; it is a statement about this host, not about Linux.

`b7e-deliverplan` now also lists the exit-8 screenshot refusal (it calls
`pictureEvidence` on the same diff), and takes `--no-picture <why>` as deliver.js does.
`lib/hostcan.js` is the logic; `test/hostcan.mjs` pins it with an injected env.
