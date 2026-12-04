---
name: deploy
description: Invoked as /deploy (it was /ship until 2026-11-23, when Claude Code's bundled /ship took that name). End a worktree session — downmerge main, commit, merge to main, push to origin/main, deploy (sorrel.ca via Fly; beadcause via `npm run restart` (launchd or systemd) and an APK rebuild — see beadcause.md), prune finished worktrees, soft-delete the session's own worktree into .claude/worktrees-retired/ (resumable), then mark the session `done-` in /resume. Use when asked to "ship it", "downmerge", "merge and deploy", "wrap this up and push it live", "clean up the worktrees", "deploy the latest", "rebuild the APK", or at the end of any session that edited files in a .claude/worktrees/ worktree. Also use when only part of that is wanted (just the downmerge, just the push, just the deploy, just the prune, just the QRs, just the 2-day sweep of .claude/worktrees-retired/ — "empty the attic", "prune the retired worktrees").
---

# Shipping a worktree session

> **This skill ships from beadcause** (bc-tnd4y.5): it is `skills/deploy/` in that repo,
> and `~/.claude/skills/deploy` is a link to it made by `scripts/claude-skills.mjs`. Edit
> it there, on a branch, never through the link in `~/.claude`.
>
> **This skill is `/deploy`, not `/ship`.** Claude Code 2.1.330 bundled its own `/ship` (a
> pull-request flow) and reserves that name, so a personal skill called `ship` is no longer
> loaded. Where this file, a memory or a repo says "the `ship` skill" or "a ship", it means
> this one.

Nine steps, in this order. They exist because several sessions edit this repo at once
and `fly deploy` ships the working *directory*, not a commit — so the three ways to lose
work here are committing someone else's files, deploying someone's half-finished edit, and
deleting a worktree that still held something.

```bash
git merge main                # 1. downmerge: main has moved, and it always has
# resolve, then
PYTHONPATH=. .venv/bin/python -m unittest discover -s tests -q   # 2. gate on EXIT CODE
git commit <paths> -F -       # 3. by pathspec, never `git add -A`
git -C <main-checkout> merge --ff-only <branch>                  # 4. only if it is clean
git -C <main-checkout> push origin main                          # 5. get it off this laptop
# 6. deploy from a THROWAWAY detached worktree, then remove it
# 7. prune worktrees under .claude/worktrees/ that are unlocked AND clean AND merged
#    AND unclaimed by a handoff, then sweep the attic:
beadcause-attic <main-checkout> # 7b. retired >2d, same gates
# 8. ExitWorktree(keep) then `git worktree move` it to .claude/worktrees-retired/ —
#    the session's OWN worktree, last. A SOFT delete: resumable, just out of the way.
~/.claude/rename-session.sh --done   # 9. prefix the session title so /resume shows it shipped
```

`.venv` lives in the **main checkout**, not the worktree — use its absolute path.

> **Shipping `beadcause`? Read [beadcause.md](beadcause.md) alongside this.** The nine
> steps hold, but four of them are a different command there: the gate is `npm test`
> plus seven headless-Chrome checks that are *not* in it, `main` moves too often for
> `--ff-only` so the merge takes a merge commit, the deploy is `npm run restart`
> of a local daemon (launchd on the Mac, systemd on studio) rather than Fly, and a change under `android/` also means
> rebuilding and republishing the APK. Everything below that says `.venv`, `unittest`,
> `deploy.sh`, `fly` or `sorrel.ca` is sorrel-only.

## 1. Downmerge first, always

Never merge a stale branch into main. `main` moves under you mid-session: it moved twice
during one three-hour session, and the branch point was 18 commits back by the end.

```bash
git log --oneline <branch-point>..main     # what landed while you worked
git merge main
```

**The conflicts are nearly always the same shape:** another session added an argument to a
function you also added an argument to, or renamed a constant you referenced. Keep BOTH
sides — take their rename, add your parameter to their signature. If a conflict looks like
a genuine disagreement about behaviour rather than two additions, stop and ask; that is
someone else's design decision, not a merge artifact.

After resolving, re-run the suite. A downmerge that compiles is not a downmerge that works:
their change and yours have never run together before.

## 2. The test gate

*beadcause: `npm test`, and the browser checks it deliberately leaves out — see
[beadcause.md](beadcause.md#step-2--the-test-gate).*

```bash
PYTHONPATH=. /path/to/main-checkout/.venv/bin/python -m unittest discover -s tests -q
echo "EXIT=$?"
```

**Gate on the exit code.** `unittest` writes everything to stderr including `OK`, and the
suite prints `ERROR:sorrel...` lines and a `ValueError: I/O operation on closed file`
traceback *while passing*. Never grep the output. There is no CI — this command and
`deploy.sh` are the only gates that exist.

Also worth running for a front-end change: `node --check webapp/static/<file>.js`.

## 3. Commit — by pathspec

Adam edits **inside the agent's worktree**, not just in his own checkout. So:

```bash
git status --short                       # look first, every time
git add path/one path/two                # never `git add -A`
git commit path/one path/two -F -        # pathspec: commits ONLY these, whatever else is staged
```

`git commit` without paths commits the whole *index*, and a concurrent session can stage
into that index between your `add` and your `commit` — that is how a 10-file commit went
in as 37 files and ~13,900 insertions under the wrong message.

Re-check `git rev-parse --abbrev-ref HEAD` before committing; the branch has moved
under a session before.

## 4. Merge to main

*beadcause: `main` moves too often for this to hold — expect a merge commit, and
re-gate in the main checkout before committing it. See
[beadcause.md](beadcause.md#step-4--main-moves-under-you-and---ff-only-usually-cannot-apply).*

The branch now contains main, so this is a fast-forward:

```bash
git merge-base --is-ancestor main HEAD && echo "ff possible"
cd <main-checkout> && test -z "$(git status --porcelain)" && git merge --ff-only <branch>
```

The `test -z` guard is the point: if Adam has uncommitted work in his checkout, **stop and
ask** rather than merging over it. `--ff-only` can produce no conflicts and no merge commit,
so his tree ends up byte-identical to the commit that ships.

If main moved again between the downmerge and here, go back to step 1. Don't force it.

## 5. Push main to origin

Nothing up to here has left this laptop. When this step was written (2026-08-03) `main` was
**25 commits ahead of `origin/main`** — weeks of work in exactly one place, because the skill
had no push in it at all and `deploy.sh` does not push either (Fly gets the working directory,
never a commit, so nothing in the deploy path ever touches a remote).

```bash
MAIN=<main-checkout>
git -C "$MAIN" fetch origin                    # did origin move under you?
git -C "$MAIN" push --dry-run origin main      # prints the range that would go
git -C "$MAIN" push origin main
```

**From the main checkout, naming both the remote and `main`.** Step 4 fast-forwarded `main`
*there*, and the session worktree has a `worktree-*` branch checked out. With `push.default =
simple` and no upstream on that branch, a bare `git push` inside the worktree does not push the
wrong thing — it fails outright with *"has no upstream branch"*. The trap is the obvious fix for
that error: `git push --set-upstream origin HEAD` publishes the worktree branch, exits 0, looks
like a successful push, and leaves `main` exactly as unpushed as before.

**Push `main` only.** The `worktree-*` branches are local labels on a thread's commits — step 7
keeps them for exactly that reason — and after the ff-merge `main` already contains every commit
they point at. Pushing them all would leave dozens of dead heads on origin for no reader's
benefit.

### Which account

`origin` is `git@github-personal:NeanderthalMan/sorrel.git`, and the account is chosen by the
**`github-personal`** host alias in `~/.ssh/config` — nothing git itself knows about:

| ssh host | key | GitHub account |
|---|---|---|
| `github.com` | `id_ed25519` | `mordam` — the **work** account |
| `github-personal` | `id_ed25519_personal` | `NeanderthalMan` — **this repo** |

So never "tidy" the remote URL to `github.com`. That silently swings the push to the work
account, which has no access to this repo, and the refusal reads as a permissions problem on a
repository that plainly exists.

```bash
ssh -T git@github-personal      # "Hi NeanderthalMan!" — the only direct check
```

**`gh auth status` will mislead you here.** It reports the *active* account as `mordam`, because
`gh`'s account switcher has nothing to do with which SSH key `git push` presents. Both accounts
are logged in simultaneously; the host alias decides which one this push is. Verify with
`ssh -T`, never with `gh`.

**Commits are authored with the work email.** `user.email` is the work address globally,
so commits land on the *personal* repo attributed to an address that may not be registered on
`NeanderthalMan` — GitHub then shows the author name with no profile link. `sorrel` is private
(verified 2026-08-03: unauthenticated `github.com/NeanderthalMan/sorrel` → 404), so today that is
cosmetic; it stops being cosmetic if the repo is ever made public, because commit metadata is
history and publishing it publishes every author address in it.

**Not a thing to change mid-ship.** `user.email` is set globally, so touching it reaches every
commit in every repo on this machine. If it should differ here, set it per-repo
(`git -C "$MAIN" config user.email …`) as its own deliberate change — and note that it does not
retroactively re-attribute the commits already made.

### When the push is rejected

`! [rejected] main -> main (fetch first)` means origin moved — another machine, or an edit made
in the GitHub web UI. **Never `--force`, never `--force-with-lease`.** Go back to step 1 and
downmerge the fetched `origin/main`: the entire reason step 1 exists is that this repo's `main`
moves under you, and a remote is just one more place it moves from.

### This step is unconditional

Unlike the deploy, it always applies. `tests/`, `docs/` and the render tooling are outside the
Dockerfile `COPY` surface (see *What does not ship*), so a tests-only or docs-only ship
legitimately skips step 6 — and still has to be pushed. "No deploy needed" is never "nothing
left to do", and that combination is precisely how unpushed commits accumulate unnoticed.

## 6. Deploy from a throwaway worktree

*beadcause has no Fly, no image and no `deploy.sh`: the deploy is
`npm run restart` in the main checkout (launchd on macOS, systemd on Linux — the
command picks), verified over the tailnet, plus an APK rebuild when `android/` changed
and the QRs that go with it. Skip this whole step and read
[beadcause.md](beadcause.md#step-6--deploy-is-a-service-restart).*

`fly deploy` ships the working directory — `.git/` is in `.dockerignore`, so Fly never sees
a commit. `./deploy.sh` refuses a dirty tree for exactly that reason and tags the image with
the SHA. Deploy from a **detached worktree at the merged commit**, so what ships cannot
include anyone's in-flight edit:

```bash
SHA=$(git rev-parse --short main); MAIN=<main-checkout>; D=/tmp/sorrel-deploy-$SHA
git worktree add --detach "$D" "$SHA"

# TWO things live only in the main checkout because they are gitignored, and a fresh
# worktree therefore does not have them. Both fail SILENTLY — the deploy goes green.
# Do them BEFORE the first ./deploy.sh; discovering them afterwards means a second deploy.
mkdir "$D/.venv" && for f in "$MAIN/.venv"/*; do ln -s "$f" "$D/.venv/"; done
mkdir -p "$D/webapp/static/plans" && cp "$MAIN"/webapp/static/plans/*.pdf "$D/webapp/static/plans/"

"$D/.venv/bin/python" -c "import fastapi"   # prove the test gate can run at all
cd "$D" && git status --short             # must be empty (both dirs above are gitignored)
./deploy.sh                              # NOT `fly deploy`
```

- **The venv.** `deploy.sh`'s own test gate runs `.venv/bin/python` *inside the tree being
  deployed*, and refuses to deploy without it. It must be a real `.venv/` **directory** of
  symlinks: `.gitignore` has `.venv/` with a trailing slash, so a bare `ln -s` of the whole
  venv shows up as `?? .venv` and `deploy.sh` refuses the now-dirty tree. A lone
  `bin/python` symlink is worse — gitignored and silent, but with no `pyvenv.cfg`/`lib`,
  `sys.prefix` misses site-packages and every import fails.
- **The PDFs.** `webapp/static/plans/*.pdf` are gitignored (`*.pdf`) but *un*-ignored in
  `.dockerignore`, so they exist only in the main checkout. Without them the free heat-pump
  plan and both commercial sell sheets 404 in production. This has now shipped broken three
  times; each time the deploy verified its own change and nothing else.

`deploy.sh` prints `Live image label: sha-<sha>`. A "not listening on the expected address"
warning during rollout is normal here — the health checks are what matter, and they run
after it.

### Verify live, then clean up

```bash
curl -s https://sorrel.ca/api/config | head -c 200        # or an endpoint your change touched
curl -s https://sorrel.ca/<page> | grep -c <marker>       # prove the change is actually live
fly status --app sorrel | grep -i image                   # label must match the SHA you shipped
# what the throwaway tree is apt to have LEFT OUT — check every time, not just your change
for u in /plan/heat-pump-sorrel.pdf /static/plans/roofphab-commercial-sheet.pdf \
         /static/plans/sorrel-commercial-sheet.pdf; do
  printf '%-46s %s\n' "$u" "$(curl -s -o /dev/null -w '%{http_code}' https://sorrel.ca$u)"
done
rm -rf /tmp/sorrel-deploy-$SHA/.venv /tmp/sorrel-deploy-$SHA/webapp/static/plans
cd <main-checkout> && git worktree remove /tmp/sorrel-deploy-$SHA
```

Verify something **your change** added, not just that the site is up. A green deploy of the
previous image looks identical from the outside — and a green deploy of *your* feature says
nothing about what the throwaway tree omitted, which is the failure that keeps recurring.

### Tidy what this session created

- Remove the throwaway deploy worktree (above).
- Kill any local server you started (`pkill -f "uvicorn webapp.server:app.*<port>"`).
- `out/` is gitignored, so it survives step 8's **move** but dies with any hard
  `git worktree remove` — including a sibling session's prune of an unlocked worktree, which
  you do not control. Anything that must outlive the directory goes to `webapp/static/img/` or
  outside the worktree; handoffs go in the **main repo's** `.claude/handoffs/`.
- Your own session worktree gets retired too — see step 8. Do not leave it for session end.

## 7. Prune finished worktrees

Worktrees accumulate — a dozen is normal by mid-day, most of them finished. Audit them all,
then remove the ones that can no longer be holding anything:

```bash
cd <main-checkout>
WTDIR="$(pwd)/.claude/worktrees/"; RTDIR="$(pwd)/.claude/worktrees-retired/"
git worktree prune     # drops registrations whose directory is already gone
git worktree list --porcelain | awk '/^worktree /{w=$2} /^branch /{b=$2} /^locked/{l=1} \
  /^$/{if(w){print w"|"b"|"(l?"LOCKED":"unlocked"); w=b="";l=0}} \
  END{if(w)print w"|"b"|"(l?"LOCKED":"unlocked")}' | while IFS='|' read -r wt br lk; do
  s=${br#refs/heads/}; m=no; loc=in-tree
  [ -n "$s" ] && git merge-base --is-ancestor "$s" main 2>/dev/null && m=MERGED
  # Squash-merged PRs are never ancestors of main — ask GitHub (see "merged" below).
  [ "$m" = no ] && [ -n "$s" ] && [ "$(gh pr view "$s" --json state -q .state 2>/dev/null)" = MERGED ] && m=MERGED
  case "$wt" in "$RTDIR"*) loc=RETIRED ;; "$WTDIR"*) ;; *) loc=OUTSIDE ;; esac
  printf "%-34s %-38s %-9s %-7s %-8s dirty=%s\n" "$(basename "$wt")" "$s" "$lk" "$m" "$loc" \
    "$(git -C "$wt" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
done
```

The loop **lists** everything outside `worktrees/` rather than filtering it out, and
distinguishes two kinds of outsider — because only one of them is a surprise:

- **`RETIRED`** — soft-deleted by step 8, in `.claude/worktrees-retired/`. Expected and
  resumable, and this loop never touches it: the attic has its own sweep with its own age
  gate, step 7b below. Report the count, not a row each, unless Adam asks.
- **`OUTSIDE`** — anywhere else: a forgotten `/tmp/sorrel-deploy-*` from a crashed deploy,
  someone's scratch checkout. Report each as *"skipped — outside `.claude/worktrees/`"* and let
  Adam decide.

The first row is always the **main checkout**, and it reads `unlocked MERGED dirty=0` — it
passes every state condition there is. `git worktree remove` happens to refuse the main
working tree, but that is git saving you, not the gate working.

Remove a worktree only when **all five** hold. Any one failing means leave it and say so.
Your **own** worktree fails the `unlocked` test and so drops out of this step by design — it
is step 8's job, and it goes last because this step still has to run inside it:

| Condition | Why |
|---|---|
| **inside `.claude/worktrees/`** | anything elsewhere is not a session worktree — it is someone's scratch, a deploy worktree mid-deploy, or a checkout you don't own. Path is the only reliable signal: `mainchk` (2026-07-26) was detached, clean, unlocked and at a commit in `main` — it passed every state test — and it was a live scratch checkout inside another session's scratchpad dir |
| **unlocked** | a lock means a live session is in it — including your own |
| **clean** | uncommitted files in someone else's worktree are the one thing here that exists nowhere else |
| **merged into main** | `git merge-base --is-ancestor <branch> main`, **or** `gh pr view <branch>` says `MERGED`. The second test is the usual one: a squash merge (every Northwind PR, and every PR the merge queue lands) puts a *new* commit on main, so the branch is never an ancestor and the first test says "unmerged" forever — 103 delivered worktrees, ~66 GB, piled up that way by 2026-10-01. A `CLOSED` PR is **not** merged. `gh` must run as an account that can see the repo; a wrong account answers nothing, which reads as unmerged — the safe direction |
| **not needed by a handoff** | see below |

The first condition is the only one that classifies by **location**; the other four classify
by *state*, and state alone cannot tell a finished worktree from a live scratch checkout that
happens to be sitting still.

```bash
git worktree remove <path>          # refuses on dirty/locked anyway — belt and braces
```

**Keep the branch.** Deleting the directory costs a session `git worktree add` to get back;
deleting the branch throws away the only human-readable label on that thread's commits. Prune
directories, leave refs.

### The handoff check

A handoff tells the *next* session where to pick up, so grep the live ones before removing
anything — and read the hit rather than treating it as a veto:

```bash
grep -rn "<worktree-name>" <main-checkout>/.claude/handoffs/ --exclude-dir=archive
```

Handoffs say both kinds of thing. One on 2026-07-26 read *"Four worktrees are kept on disk
with merged commits, safe to delete"* and listed five by name — a mention that **authorizes**
removal. A "continue in `worktree-x`" mention forbids it. `archive/` is spent by definition;
only live handoffs count.

If a handoff names a worktree and you cannot tell which kind of mention it is, leave it. An
extra directory costs nothing; the session that comes looking for one that isn't there loses
its thread.

## 7b. Sweep the attic — retired worktrees expire after 2 days

Step 8's retirement is a *soft* delete, and for a while nothing ever hardened it: the attic
reached 51 directories and 1.0 GB before anyone counted. A retired worktree is kept because
it is resumable, so the honest expiry is the point at which nobody is going to resume it.
Adam set that at **2 days** (2026-08-09). Run this every ship, from the main checkout:

```bash
beadcause-attic <main-checkout>            # the sweep
beadcause-attic <main-checkout> --dry-run  # see it first
```

**The sweep lives in beadcause now** (bc-uytt), not in this skill. It was 210 lines of bash
here, versioned by nothing and tested by nothing, and it drifted from the daemon that fills
the attic — see [Why the sweep moved](#why-the-sweep-moved) below, which is worth reading
once. `prune-retired.sh` is no longer here either (bc-8ls7): it is `scripts/prune-retired.sh`
in the repo, and the file at this path is a **symlink** to it. It still works, and it still
forwards to the command above — but it is now versioned, reviewed and covered by
`test/pruneshim.mjs`, which fails if anybody replaces the symlink with a copy.

**`beadcause-attic` is `bin/attic.js` by name** — install puts every package.json `bin`
entry on PATH (lib/binshims.js). *"command not found"* means install has not run on this
machine: `npm run install-service` in a beadcause checkout. It runs the copy in the main
checkout, which can be behind `origin/main` for a while after a merge lands at GitHub.

It is repo-agnostic on purpose — beadcause and sorrel share the retirement convention, so
they share the sweep, and it takes any repo's main checkout as its argument. Useful flags:
`--days N` (override the expiry; `0` keeps everything), `--dry-run`, `--backfill` (see
below), `--quiet` (print nothing when there is nothing to say), `--no-pr` (do not ask
GitHub about squash-merged branches — faster, and offline).

**It is the same five conditions as step 7, plus age.** Age alone is emphatically not
enough — on the day this was written exactly one retiree, `launcher-repo-tabs-jin`, was not
an ancestor of `main`, and pruning it on age would have destroyed the only copy of its
commits. So each entry is re-checked at prune time: old enough, unlocked, no *tracked*
modifications, contained in `origin/main` (or merged as a pull request GitHub says merged),
and unnamed by a live handoff. Anything failing is kept with the reason printed. Removal is
`git worktree remove` — never `rm -rf`, which leaves a dangling registration only
`git worktree prune` clears — and the **branch is kept**, exactly as in step 7.

The report is one line plus a row per exception, because the common case is boring:

```
attic sweep (>2d): removed 2, kept 52
  removed   prune-selftest-shipfmt   5.0d  removed (worktree-prune-selftest-shipfmt kept)
  SKIPPED   launcher-repo-tabs-jin   4.0d  not merged into main — removing it destroys its only copy
  SKIPPED   in-app-terminal-49g      2.2d  2 uncommitted tracked files
  (young)   49 entries under the 2d line
```

**A zero-removal run is the normal, correct result** most days — the attic fills faster
than it expires. Never lower `--days` to make a run "do something"; test with a synthetic
old `.note` on a throwaway worktree instead, which is how this was verified.

**Two writers fill the attic and they disagree on precision.** Step 8 shells out to
`date -u +%FT%TZ` and writes whole seconds; beadcause's daemon retires worktrees on its own
(`lib/tidy.js`, `advocates.tidyWorktrees`, default on) via `toISOString()` and writes
milliseconds. Same one-line shape, same meaning — the sweep strips the fractional part. If
you ever add a third writer, keep the first field an ISO-8601 UTC stamp and nothing else.

Entries predating the `.note` convention have no stamp. `--backfill` writes one from the
directory mtime, which is a *late* proxy — mtime tracks the last content change, never
anything earlier than the retirement — so a backfilled entry can only linger longer than it
should, never be pruned sooner. The three that needed it in beadcause were backfilled
2026-08-09; a stray directory that is not a registered worktree, or a `.note` whose
directory is gone, is reported as `STRAY` and never deleted. `--dry-run --backfill` proposes
the stamps without writing them, so the sweep in the same run still reports those entries as
stampless — run it again without `--dry-run` to actually give them one. The daemon never
backfills: guessing an age from an mtime is a person's call, with `--dry-run` in the other
hand.

The sweep always exits 0 when it ran, even having skipped things. A ship must not fail
because the attic held something unmergeable. Exit **2** means a bad invocation — no
directory, not a repo, a worktree rather than the main checkout, `--days` that is not a
number — and is worth reading rather than ignoring.

**beadcause also sweeps its own attic now**, on the daemon's 15-minute tick
(`expireRetired` in `lib/tidy.js`, `advocates.tidyAtticDays`, default 2, `0` to switch it
off). Same gates, same expiry. So on that repo a ship's sweep will usually find nothing left
to do, which is correct and not a sign it stopped working. sorrel has no daemon, so there
the command above is still the only thing that empties the attic.

### Why the sweep moved

Because a second implementation of the same gates is how both of its bugs happened, and
neither was findable from the output.

`prune-retired.sh` was 210 lines of bash, run by every ship, with nothing between it and
the person reading it. **bc-bcdp** is what that cost: one line —
`git worktree list --porcelain | grep -qx "worktree $dir"` under `set -o pipefail`, where
`grep -q` exits at the first match, git takes SIGPIPE while still walking the rest, and
pipefail reports the *successful* match as a failure — reported 68 of 85 healthy attic
entries as unregistered strays, with the count moving run to run. A session read that,
believed it, and filed a bug describing a hand-`mv` that never happened and a name
collision that did not exist.

Porting it to `lib/attic.js` found a second one the same way. `grep -rlq -- "$n" "$dir"
--exclude-dir=archive` puts the flag **after the `--`**, and `--` ends option parsing, so
`--exclude-dir=archive` was a *filename*: it does not exist, grep warned to stderr where
`2>/dev/null` swallowed it, and `archive/` was searched anyway. So every *spent* handoff
went on protecting its attic entry forever.

**The rule is `--`, not flag order** — bc-2mpr filed this as "grep here is ugrep, which
only honours flags before the path", and that turned out to be wrong in the direction that
matters. Measured on this laptop against a tree with a hit in `keep/` and a hit in
`archive/`: `grep -rl "needle" dir --exclude-dir=archive` excludes correctly under **both**
ugrep 7.5 and `/usr/bin/grep`, and so does the flag written between the pattern and the
path. Only the `--` form searches `archive/`, and it does so on every grep ever written,
GNU included — Guideline 10 is the one piece of syntax they all agree on. So never "move
the flag earlier because of ugrep"; move the `--` to the end, or drop it.

Worth knowing while you are here, because it bit the sweep that found this: `grep` inside
a Claude Code Bash call is a shell **function** wrapping ugrep, and a function does not
survive into `bash prune-retired.sh` — scripts get `/usr/bin/grep`. The two differ, and
`bc-0p49` is one way they do: ugrep 7.5 silently returns **zero** matches for an ERE that
alternates `^` with a negated class before a literal of four characters or more
(`grep -E '(^|[^a-z])grep'` → 0 hits where BSD grep finds 3). No error, exit 1, reads
exactly like "there are none". Use `-P`, or `\b`, when you need that shape.

`test/grepargs.mjs` in beadcause is the regression check for the `--` form, and its
`--dir <tree>` sweeps a tree outside the repo — `node test/grepargs.mjs --dir ~/.claude`
is how the skills and hooks here were cleared.

The gates are now `expireRetired` in `lib/tidy.js` — beside `sweepWorktrees`, the writer
they mirror — and both are under `npm test`, with `lib/attic.js` adding what a person needs
on top: strays, this report, and `--backfill`. There is one set of gates, and changing them
means changing one place and running the suite.

## 8. Retire the session's own worktree — a soft delete

A ship is what makes the worktree finished, so end the ship by getting it out of the working
set. Do not leave it for `ExitWorktree`'s session-end prompt: sessions stay open for hours
after their work is live, and what accumulates is a directory nobody can tell from a live one
— which is how a dozen stale worktrees come up for audit in step 7 every time.

**Retire it, do not delete it.** `git worktree move` it to `.claude/worktrees-retired/`:

```bash
# 1. leave it FIRST — this releases the git lock and gets the shell out of the directory
#    ExitWorktree(action: "keep")     <- the tool, not a shell command
# 2. then, from the main checkout:
MAIN=<main-checkout>; N=<worktree-name>
mkdir -p "$MAIN/.claude/worktrees-retired"
git -C "$MAIN" worktree move ".claude/worktrees/$N" ".claude/worktrees-retired/$N"
printf '%s  retired after shipping %s\n' "$(date -u +%FT%TZ)" "$(git -C "$MAIN" rev-parse --short main)" \
  > "$MAIN/.claude/worktrees-retired/$N.note"
git -C "$MAIN" worktree list | grep "$N"    # registration follows the move
```

Why a move and not a removal:

- **It is resumable with the files intact.** `git worktree remove` takes the untracked and
  *ignored* files with it — `out/` renders, scratch scripts, a local `.venv`. None of that is
  in the branch, so a "clean, merged" tree is not an empty one. A move keeps every byte, and
  the worktree stays registered and immediately usable at the new path.
- **It is out of the working set.** `.claude/worktrees-retired/` is a **sibling** of
  `worktrees/`, so step 7's `"$WTDIR"*` prefix test does not match it and that loop can never
  remove it; the `SessionStart` hook lists live worktrees from the same directory. Already
  gitignored — `.gitignore` has `.claude/*`, so no ignore change is needed.
- The sidecar `.note` records when it was retired and what SHA was live. That stamp is not
  documentation — it is the input to step 7b, which hard-removes the entry once it is two
  days old. Write it, and keep the first field an ISO-8601 UTC stamp; an entry with no
  parseable `.note` is skipped by the sweep and sits in the attic forever.

**Order matters, and so does the lock.** Leave the worktree *before* moving it:

- `git worktree move` **refuses a locked tree** — `fatal: cannot move a locked working tree`.
  That refusal is a feature: a lock means a live session is in there. **Never `move -f`** past
  it. If it refuses, the lock was not released — find out why instead of forcing.
- Never `git worktree remove` or `mv` your **own** directory. Deleting the directory a session
  is standing in leaves the shell with no cwd; the next command dies with *"Working directory
  … was deleted; shell cwd recovered to $HOME"*, and every relative path after that
  resolves somewhere else.

### Resuming a retired worktree

Move it back, then enter it — `EnterWorktree` expects session worktrees under
`.claude/worktrees/`, so restore the path first rather than entering it in place:

```bash
git -C <main-checkout> worktree move ".claude/worktrees-retired/$N" ".claude/worktrees/$N"
rm -f "<main-checkout>/.claude/worktrees-retired/$N.note"
# then EnterWorktree(path: "<main-checkout>/.claude/worktrees/$N")
```

Round-trips with untracked and ignored files intact — verified 2026-08-03.

### What gates it

The step 7 conditions still apply; this is the one worktree step 7 deliberately skips (your
own is locked), not an exception to the rules. A retirement is cheap and reversible, so the
bar is lower than for a hard prune — but not zero:

- **merged** — `git merge-base --is-ancestor HEAD main`. After a successful step 4 this holds
  by construction; check it anyway, because a partial ship (deploy-only, downmerge-only) never
  reaches step 4 and its worktree stays in the working set.
- **committed** — `git status --porcelain` empty of *tracked* modifications. Adam edits inside
  the agent's worktree, so a stray tracked edit may be his; leave the worktree where it is and
  say so. Untracked/ignored files are fine — carrying them along is the point.
- **no live handoff claims it** — a handoff written *this* session naming this worktree as
  where to continue outranks the cleanup. Retire it anyway only if you update the handoff to
  say where it went.

**Keep the branch**, exactly as in step 7. The directory is a checkout; the ref is the only
readable label on the thread's commits.

A sibling session may have hard-pruned it first — an unlocked, clean, merged worktree under
`worktrees/` is legitimately prunable, and entering one by path (`EnterWorktree(path:)`) does
not lock it. Finding it already gone is an expected outcome, not a failure: confirm the branch
is still an ancestor of `main` and say the cleanup already happened.

### Emptying the attic

**This rule changed on 2026-08-09.** It used to read *"retired worktrees are never removed
automatically — that is the whole point"*, and nothing ever emptied the attic; it reached 51
directories and 1.0 GB. Adam set a 2-day expiry, so the sweep is now automatic and lives in
step 7b. Retirement is still soft — it just is not permanent.

What did not change: the gates. The sweep re-checks unlocked, clean, merged and unclaimed on
every entry at prune time, so an old-but-unmerged worktree is still never removed, and a
hard removal of something inside the window is still only ever an explicit request
(`--days N`).

## 9. Mark the session `done-` for /resume

A shipped session still sits in `/resume` looking exactly like one that stalled halfway.
Prefix its title so the list reads at a glance:

```bash
~/.claude/rename-session.sh --done
```

Last, and only on a **full** ship — a partial one (push-only, deploy-only, downmerge-only, or a
step 4 that never ran) is not done, so leave its title alone. Idempotent: a second `--done` does not
double the prefix, and `--undone` takes it back off.

Needs no working directory, so it is safe after step 8 has moved the tree out from under the
shell. It writes the title to both places a name is read from — the live registry
(`~/.claude/sessions/<pid>.json`, which the status line reads and which dies with the process)
and a `{"type":"custom-title"}` line appended to the session transcript, which is the only one
`/resume` reads. Titles are append-only and last-wins, so a wrong one is corrected by writing
another: `rename-session.sh "<title>" <session-uuid>`. Never rewrite a transcript to fix one.

## What does not ship

`tests/` and `docs/` are not in the Dockerfile `COPY` surface, and neither is most of the
render tooling (`*_render.py`, `blender_kit.py`). A tests-only or docs-only commit
legitimately leaves HEAD ahead of the live image — that is not a missed deploy, and it is
not a reason to redeploy.

**`end_wall.py` DOES ship** — corrected 2026-08-28. This section listed it as render
tooling, and it is named explicitly on line 36 of the Dockerfile, beside `plan_set.py`,
`engineering_set.py`, `fea_report.py`, `stress_analysis.py` and `costing.py`. It has to:
`plan_set.build_plan_set` draws the E1–E9 sheets on the server for every purchase. Reading
it as not-shipping is how a change to the paid drawing set gets pushed and never deployed,
with the live PDF silently stale. **Check the Dockerfile rather than this list** — it is
five `COPY` lines and it is the authority:

```bash
grep -n '^COPY\|^ADD' <main-checkout>/Dockerfile
```

It is still a reason to **push**. Step 5 has no such exemption: what does not ship still has to
leave the laptop, and "this change does not need a deploy" is the case where the push is easiest
to forget.
