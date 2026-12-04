# Shipping beadcause

`SKILL.md` is written against **sorrel** — Fly, a `.venv`, `unittest`, `deploy.sh`.
None of that exists in this repo. The nine steps still hold;
four of them mean something different here. This file is the difference, step by
step. Read it *with* `SKILL.md`, not instead of it — steps 1, 3, 7, 7b, 8 and 9 are
unchanged, and step 7's five conditions are still the gate on removing anything.

One wrinkle in step 7b that only beadcause has: **this repo retires worktrees without a ship, and
empties the attic without one too.** `lib/tidy.js` (`advocates.tidyWorktrees`, default on)
moves merged, clean, unlocked worktrees into `.claude/worktrees-retired/` when a session
ends, so the attic fills even on days nobody runs this skill — which is why it reached
1.2 GB. Since bc-2v7k the same tick also *empties* it (`expireRetired`,
`advocates.tidyAtticDays`, default 2, `0` to switch it off), so step 7b here usually has
nothing left to do. Its `.note` stamps carry milliseconds where step 8's carry whole
seconds; both readers take either. If you change any writer, keep the first field an
ISO-8601 UTC stamp and nothing else.

**And step 7b's sweep is this repo's code** (bc-uytt): `beadcause-attic <main-checkout>` (`bin/attic.js`),
with the gates in `lib/tidy.js` and the strays, report and `--backfill` in `lib/attic.js`.
`test/attic.mjs` covers the gates and `test/atticcli.mjs` the layer above them, so a change
to either is a change with a suite behind it — which is exactly what the bash version it
replaced did not have.

| | sorrel | beadcause |
|---|---|---|
| test gate (2) | `.venv/bin/python -m unittest` | `npm test`, plus browser checks not in it |
| merge to main (4) | `--ff-only` | usually a merge commit — main moves constantly |
| push (5) | `github-personal` host alias | plain `github.com`, `mordam/beadcause` |
| deploy (6) | `./deploy.sh` to Fly | `npm run restart` a local daemon (launchd or systemd) |
| after deploy (6) | verify sorrel.ca | verify over the tailnet, **and rebuild the APK if `android/` changed** |

Issues live in `~/beads/beadcause/.beads`, prefix `bc-`, resolved from the working
directory by `_bd_set_workspace` — a worktree of this repo resolves there too.

## Before anything: a fresh worktree cannot run the tests

`node_modules/` and `public/vendor/` are both gitignored, so a new worktree has
neither, and every browser check refuses to start (*"public/vendor is missing — run
`npm run vendor` first"*). Borrow them rather than reinstalling:

```bash
ln -s ../../../node_modules node_modules      # from .claude/worktrees/<name>/
node scripts/vendor.js                        # writes public/vendor/ (7 bundles)
```

Three levels, not four: `.claude/worktrees/<name>` → `worktrees` → `.claude` → repo.

**Remove the symlink before committing.** `.gitignore` has `node_modules/` *with a
trailing slash*, which matches a directory and **not** a symlink — so the borrowed
one shows up as `?? node_modules` and rides into a `git add -A`.

**Never `npm install` in a worktree** (bc-mf9s). It works, which is the problem: it
leaves a private 160 MB dependency tree that is carried into
`.claude/worktrees-retired/` when the worktree is retired. Four of them were half of the
attic's 1.2 GB. `scripts/vendor.js` now says so when it sees one, and `slimAttic` in
lib/tidy.js drops a retired worktree's `node_modules` and `android/app/build` on the
daemon's tick — so a resumed attic entry needs the symlink and `npm run vendor` again
before its browser checks will run.

## Step 2 — the test gate

```bash
npm test; echo "EXIT=$?"
```

Seventy-odd suites, discovered from `test/*.mjs` rather than named in `package.json`, and
it takes a few minutes rather than seconds — the two slow ones are `scripts/test-swap.js`
(a real blue/green swap under load) and `test/landcheck.mjs` at ~70s, which is
`scripts/land-check.mjs` driving the real `bin/deliver.js` end to end against a scratch
`bd` workspace. Neither is hung; let them finish. Gate on the exit code as always.

**`npm test` is not the whole gate.** The checks below drive the real
`public/*.js` in headless Chrome against fixtures they serve themselves; none is in
`npm test`, because each needs Chrome:

| check | run it when you touched |
|---|---|
| `scripts/drawer-check.mjs` | the drawer, the graph, the reader, or links into either |
| `scripts/tabbar-check.mjs` | the tab bar, or any standing view's chrome |
| `scripts/prs-check.mjs` | the pull request board (`/prs`) — its lamps or its buttons |
| `scripts/advocate-ship-check.mjs` | the advocate console's Ship strip, or the release queue behind it |
| `scripts/console-check.mjs` | the bead console |
| `scripts/created-link-check.mjs` | what a just-filed bead links to |
| `scripts/scroll-check.mjs` | the inbox list, or anything that repaints under a reader |
| `scripts/wrap-check.mjs` | markdown rendering / `breaks` |
| `scripts/proposal-check.mjs` | proposals |
| `scripts/phone-check.mjs` | the graph — **needs the daemon running** |

They take ~30–60s each and print `N/N passed`. When in doubt run the lot: front-end
files here are shared by four pages, and a style.css conflict resolved wrong is
invisible until a phone opens it. Each takes `--baseline` to serve `HEAD`'s copies
instead of the working ones, which is how you prove a failure is real.

`node --check <file>` on every changed `.js` is still the cheapest gate there is.

## Step 4 — main moves under you, and `--ff-only` usually cannot apply

A dozen sessions merge into this repo's `main` daily; it moved **three times** during
one ship on 2026-08-09, twice inside a single test run. So:

- Downmerge (step 1), gate, and then **check again** whether `main` is still an
  ancestor. If it moved, downmerge again. Two rounds is normal.
- When it moves between your last downmerge and the merge itself, do not chase it
  forever. `git merge <branch>` from the main checkout, taking the **merge commit** —
  that is what this repo's history is made of (`git log` is wall-to-wall *"Merge
  branch 'worktree-…'"*), unlike sorrel where `--ff-only` is the rule.
- A merge commit means their commits and yours have never run together, so **re-run
  the gate in the main checkout before committing the merge** — `git merge
  --no-commit`, resolve, test, then commit. That is the only place the two are
  actually combined.

The conflicts are the same shape every time and nearly always **two additions to one
tail**: two sessions each appended a block to `public/style.css`, each added a
`<script>` to the same four pages, each added a file to `sw.js`'s `SHELL`. Keep
both, in a sensible order, and say so in the merge message.

### Two guards will stop you, and both are correct

- **`git -C <main-checkout> …` is refused from inside a worktree.** Call
  `ExitWorktree(action: "keep")` first, then run the merge and push from the main
  checkout. Step 8 moves the worktree afterwards, so leaving early costs nothing.
- **`Edit`/`Write` are denied in the main checkout** — including while resolving a
  merge conflict there, which is a legitimate need the hook cannot distinguish. Use
  `perl -0pi -e` / `sed` through Bash instead. To keep both sides of a two-addition
  conflict, deleting the three marker lines is usually the whole resolution:

  ```bash
  perl -i -ne 'print unless /^<<<<<<< /||/^=======$/||/^>>>>>>> /' path/to/file
  ```

  Re-read the seam afterwards (`sed -n`), because a conflict that split a `}` off its
  block leaves valid-looking CSS that closes the wrong thing.

## Step 5 — push

```bash
git fetch origin
git push --dry-run origin main
git push origin main
```

`origin` is **`git@github.com:mordam/beadcause.git`** — plain `github.com`, so the
`id_ed25519` key and the **`mordam`** account. That is deliberate and different from
sorrel: `SKILL.md` warns never to "tidy" sorrel's `github-personal` alias to
`github.com`; the mirror-image mistake here is "fixing" this one *to*
`github-personal`, which points at an account that cannot see this repo.

## Step 6 — deploy is a service restart

There is no Fly, no image, no `deploy.sh`. The daemon runs the working tree of the
**main checkout** directly, so "deploying" is restarting it — and it therefore ships
whatever is in that directory, which is why the merge and the gate come first.

Each machine runs its own daemon from its own main checkout: the Mac under launchd
(`~/Library/LaunchAgents/n12n.beadcause.plist`), studio under systemd
(`systemctl --user … beadcause.service`). `npm run restart` (scripts/service.mjs)
picks the right manager, and refuses outside the checkout the service runs from, so
run it **from the main checkout**, never the worktree. `npm run restart` restarts only
the machine you run it on; the other machine's daemon stays on its old code until its
own main checkout is pulled and restarted.

```bash
cd <main checkout> && npm run restart
node bin/beadcause.js --url          # the tailnet URL, with the token
```

Nothing is served on `0.0.0.0`; it binds `127.0.0.1` and the Tailscale IP, port 4318.

### Verify what you shipped, over the tailnet

```bash
BASE=$(node bin/beadcause.js --url | sed 's|/?t=.*||')
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/<your-new-file>.js"
curl -s "$BASE/" | grep -c '<your-new-file>.js'    # wired into the page, not just present
curl -s "$BASE/sw.js" | grep 'const CACHE'         # bumped if the shell list changed
```

Verify **your** change, not that the site is up — the daemon answers happily on the
old code. A new file in `public/` needs three things to be live: served, referenced
from the pages that use it, and listed in `sw.js`'s `SHELL` with the cache version
bumped. The version is a shared counter; a downmerge often carries someone else's
bump past yours, which is fine — check it is *ahead* of what shipped last, not that
it is the number you wrote.

### The APK — only when `android/` changed

The Android app is a **WebView shell**: it loads the pages off the daemon over the
tailnet, so a front-end change is live for it the moment the daemon restarts. Rebuild
only when something under `android/` changed (or the version):

```bash
git log -1 --format='%h %ad %s' --date=format:'%b %d %H:%M' -- android/
ls -l public/beadcause.apk        # older than that commit? rebuild.
npm run android                   # ~28 MB, builds and publishes into public/
```

It needs Homebrew's `android-commandlinetools` and `openjdk@17` (no Android Studio on
this machine), writes `android/local.properties` itself, and copies the APK to
`public/beadcause.apk`, which the daemon already serves — installing is opening a URL
on the phone. The APK is **gitignored** (`*.apk`), so it is published, never
committed, and the build ends by printing the install QR.

Since bc-jznr the build also stamps a **versionCode** (the commit count, passed to
gradle as `-PbeadcauseVersionCode`) and writes `public/beadcause.apk.json` beside the
APK — versionCode, versionName, size, sha256. That sidecar is what `/api/update` reads,
and it is how the phone decides it is behind and offers to update itself. Two
consequences for a ship: **build from a checkout with git history** (a tarball falls back
to `1`, which reads as "cannot compare" and offers nothing), and **never copy an APK into
`public/` by hand** — the sidecar would then describe a different file, which lib/update.js
detects by byte count and reports as an unknown version rather than a wrong one.

### Step 6b — the QRs

```bash
npm run qr
```

Prints two, and which one is wanted depends on what you just did:

- **Pairing** (`/?t=<token>`) — carries the access token and captures it into
  localStorage. Needed once per *device*. Not needed after a deploy, and not
  something to paste around casually.
- **Install the Android app** (`/beadcause.apk`) — with its size and build time.
  This is the one a rebuild ends with; the phone upgrades in place, provided the
  sideload keystore is used (`npm run android:key`) rather than the debug key.

If a QR belongs in a reply rather than the terminal, reproduce the block in a fenced
code block — terminal output is not reliably visible to Adam.

## What does not need a deploy

A change to `scripts/*-check.mjs`, `test/`, `README.md` or `android/` alone never
reaches the running daemon, so a restart proves nothing. Push it anyway — step 5 has
no exemption, and "no deploy needed" is exactly when an unpushed commit goes unnoticed.
