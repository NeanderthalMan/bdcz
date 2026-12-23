# Installing beadcause

## Install

It runs on **macOS** (a launchd agent that drives iTerm2) and on **Ubuntu/Debian Linux**
(a systemd user unit that drives tmux — see [On Linux](#on-linux--a-server-with-tmux-for-a-terminal)).
The rest of this section is written for the Mac; the Linux differences are collected in
that one place.

**You need:** [Homebrew](https://brew.sh). The installer uses it to install whatever else
is missing — Node 20+, the [`bd`](https://github.com/steveyegge/beads) CLI (upgraded if
older than **1.2.1**), `gh`, `jq`, iTerm2 and Claude Code; `--no-deps` makes it only
check. Sign `claude` in once in a terminal. Workspaces are read from `~/beads/<name>/.beads`
or wherever [`workspaceRoots`](config.md#where-trackers-live--workspaceroots-and-the-two-shapes-a-root-can-have) points.

**On Ubuntu/Debian** there is no Homebrew step: the installer uses `apt-get` (through
`sudo -n`, so with no passwordless sudo it prints the command instead of prompting) for `gh`,
`jq`, `tmux`, `git`, `curl`, `expect` and `zsh` — every agent session starts as `/bin/zsh -lic`,
so without zsh none can open; a home with no zsh startup file gets a one-comment `~/.zshrc`,
or zsh's new-user menu would open in every agent window; downloads `bd` from its GitHub release (checksum
verified) into `~/.local/bin`; and installs Claude Code with npm into `~/.local`. tmux
replaces iTerm2. Node comes from apt only if apt's is 20+ — Ubuntu 24.04's is 18, so use
[NodeSource](https://github.com/nodesource/distributions) or nvm first. Tailscale is
named, not installed.

**Phone support is off by default** — beadcause answers on `http://127.0.0.1:4318`, on this
machine only. Turn it on later with `npm run install-service -- --phone`: that installs
[Tailscale](https://tailscale.com) (from a terminal — its installer wants an admin password),
listens on the tailnet address too, and prints the pairing QR. Sign Tailscale in on the Mac
and the phone as the same user first.

**It adds beadcause to the Claude Code status line** — the line under the prompt — when
you have no status line of your own:

```
🔖 bc-x1y · 🎫 JIRA-6721  |  ● ⏳3 (1 stuck) · #312 Gate tests 14m · ✋7 · ⚙16
```

The session's bead and its JIRA ticket (when the bead's `external_ref` names one), then
the daemon: a light (green healthy, amber stale build or a red base, red down), the merge
queue and anything stuck in it, the pull request it is on and for how long, beads asking
you, and live sessions. Each piece ⌘-clicks through to the bead, the ticket, the app, the
PRs board or the pull request. Every warning is a link too: each repo named after
**main red** opens its hold bead, else the failing run or the commit's checks on GitHub;
**stale build** opens the releases page; **(N stuck)** opens the PRs board. A status line you already have is never replaced; the
installer prints the one line to paste into it instead. `--no-statusline` skips the step,
`BEADCAUSE_STATUSLINE=0` blanks the segment, and `scripts/statusline.sh` has the details.

Around it, the status line draws the session's own lines too (all in `scripts/statusline.sh`,
bc-5req8): 📌 the session name, 📁 the working directory (a worktree as `repo ⑂ name`), 👤
the signed-in account; then the model, 💰 this turn's and this session's cost, 🧩 context
used against the window with a compact-soon / compact-now / start-fresh alert, and ⏱ the
session's time; and last, 💬 the last prompt you typed (or 💤 idle time, with a Stop hook
that writes `$TMPDIR/claude-idle-<session_id>`). Same on macOS and Linux.
`BEADCAUSE_STATUSLINE_SESSION=0` goes back to the segment alone.

**It wires beadcause's Claude Code hooks** into `~/.claude/settings.json` (and
`$CLAUDE_CONFIG_DIR/settings.json`, when that is a different file), on macOS and Linux
alike:

- `scripts/claim-guard.sh guard` on `PreToolUse` for `Write|Edit|NotebookEdit`, and
  `scripts/claim-guard.sh release` on `SessionEnd` — the only writers of the file-claim
  register, which is how a session learns that another one is already editing a file and
  how the advocate holds back a bead whose files are taken.
- `scripts/bash-guard.sh` on `PreToolUse` for `Bash` — refuses the shell commands this
  setup forbids (`gh auth switch`, `bd init` over a CLAUDE.md, a `git reset --hard` that
  does not name its checkout with `-C`, a `pkill` of every session's gate, …). Every rule
  in it is a mistake an unattended session makes, so a host that runs workers needs it most.
- `scripts/worktree-guard.sh guard` on `PreToolUse` for `Write|Edit|NotebookEdit` — in a
  repo whose main checkout has a `.claude/worktrees/` folder, denies an edit in that main
  checkout (`.claude/**`, `CLAUDE.md` and `.gitignore` excepted) and in a worktree whose
  lock names another *live* session. `scripts/worktree-guard.sh report` on `SessionStart`
  says which of those the session is standing in before its first edit.
- `scripts/worktree-branch-release.sh detach` on `SessionStart` — in the background,
  renames the branch of a `.claude/worktrees/` worktree nobody has touched for a day, and
  that no live session has locked, to `worktree-<dir>`, so the name can be checked out
  elsewhere. A branch whose same-named upstream still exists and is not yet merged into the
  remote's main is kept: that name is its open pull request's. Same commit, same upstream; each rename is logged in
  `~/.claude/logs/worktree-branch-release.log`. It sweeps the repos beside this checkout,
  or the folders named in `BEADCAUSE_WORKTREE_ROOTS` (colon-separated).
- `scripts/bd-create-claim-nudge.sh` on `PostToolUse` for `Bash` — after a `bd create`
  that printed ids, tells the session to claim with `bin/claim.js` any bead it will work
  itself, before the advocate dispatches a worker onto it.
- `bd prime --hook-json` on `SessionStart` — bd's own workflow context. Not added where
  some other `bd prime` is already on `SessionStart` (what `bd setup claude` writes).
- `scripts/prompt-clock.sh` on `UserPromptSubmit` — adds one line of context with the current
  local and UTC time and the session's name. `BEADCAUSE_PROMPT_CLOCK=0` turns it off.
- `scripts/turn-meter.sh` on `PostToolUse` for every tool — in a session beadcause
  launched (`BEADCAUSE_AGENT` set), hands the model one line about itself, at most once a
  minute or whenever its context crosses into a new tenth of the window:
  `Meter: context 142k of 1.00M (14%) · 3.21M tokens, 96% cached · ≈$4.87 · 23m elapsed · 41 turns`.
  The cost is estimated from list prices in `lib/turnmeter.js`. A window opened by hand
  gets nothing unless `BEADCAUSE_TURN_METER=1`; `=0` turns it off everywhere, and
  `BEADCAUSE_TURN_METER_EVERY=<seconds>` changes the minute (`0` = after every tool).

All of them fail open: with the daemon down, or `jq` missing, they say nothing and the edit
goes ahead. That is also why a missing hook used to go unnoticed — so the daemon now says so:
when sessions are live on this host and the claim hook is not in settings, or no edit has
reached the register for 45 minutes, the Work page's health line carries a ⚠ clause.
A re-run changes nothing, every other key in settings.json is kept, a hook of your own is
never touched, and one of ours pointing at an old checkout is pointed at this one. So is a
hand-made copy of one of these scripts in `~/.claude/hooks/` — the worktree guard, the
branch release and the nudge lived there on one Mac before they shipped here — re-pointed
in place rather than run twice (`~/.claude/hooks/bash-guard.sh` excepted: it is left
running beside ours).
**An update finishes this step itself.** A merge deploys through a router swap, not
through the installer, so a host installed before a hook existed would never get it. The
backend therefore adds any of these hooks that is missing each time it is promoted — from
the installed main checkout only, additions only (a hook already wired is never re-pointed
or removed), never under a suite, and `BEADCAUSE_HOOK_REFRESH=off` turns it off. A second
promotion writes nothing.
`npm run uninstall-service` takes ours out. `node scripts/claude-hooks.mjs
[--dry-run|--uninstall]` runs the step on its own. Rules: `lib/claudehooks.js`.

**It links beadcause's Claude Code skills** from `skills/` in the checkout into
`~/.claude/skills` (and `$CLAUDE_CONFIG_DIR/skills`, when that is a different folder):

- **`/bdcz <anything>`** files a bead in the beadcause tracker from any session in any repo.
  It is ordinary, ready work, not an agent-filed `unendorsed` one.
- **`/handoff`** writes the session's handoff bead and opens its successor.
- **`/merge`** approves a pull request into the merge queue (`beadcause-merge`).
- **`/endorse`** takes the `unendorsed` hold off beads an agent filed (`beadcause-endorse`).

They are links, so a `git pull` updates them. A skill of your own with the same name is
never replaced; the installer says so, and `node scripts/claude-skills.mjs --replace`
moves yours into `~/.config/beadcause/replaced-skills/` and links beadcause's.
`npm run uninstall-service` removes only the links it made. Rules: `lib/claudeskills.js`.

**It makes every Claude Code session load beadcause's workflow rules.** The rules sessions
here follow — a new worktree via `EnterWorktree` before the first edit, rename the session
every turn, claim a bead you create with `beadcause-claim`, how beads and the memory dir
divide the work, run the `humanizer` skill on new prose — ship as
`claude/beadcause-rules.md`. The installer appends two marked lines to `~/.claude/CLAUDE.md` (and `$CLAUDE_CONFIG_DIR/CLAUDE.md`), creating the file if
there is none: a comment saying what they are, and an `@`-import of that file by this
checkout's absolute path, so it resolves on any machine and a `git pull` updates the rules.
Nothing else in the file is touched; it stays yours, for what is true of you and of that
one machine. A backend promotion adds the import where it is missing, so a host installed
before the rules shipped gets them with the merge. `npm run uninstall-service` removes only
those two lines (and the file, if install created it and nothing else is left).
`node scripts/claude-md.mjs [--dry-run|--uninstall]` runs the step on its own. Rules:
`lib/claudemd.js`.

**It puts every beadcause command on PATH** — each `"bin"` entry in package.json
(`beadcause-merge`, `beadcause-file`, `beadcause-endorse`, `b7e-gate`, …) gets a small
shim in `~/.local/bin`, the same folder on macOS and Linux, so the skills above and any
shell can call them from any directory. Each shim is marked as beadcause's (its second
line is `# beadcause-shim: <checkout>`); a file of your own with a command's name is never
replaced, only reported. If `~/.local/bin` is not already on your PATH, a marked
`# >>> beadcause bin >>>` block adds it in `~/.zshrc` / `~/.bashrc` (open a new shell to
pick it up). A re-run changes nothing and drops shims for commands package.json no
longer has; `npm run uninstall-service` removes the shims and the block it wrote.
`node scripts/bin-shims.mjs [--dry-run|--uninstall]` runs the step on its own, and
`BEADCAUSE_BIN_DIR` puts the shims somewhere else. Rules: `lib/binshims.js`.

```bash
git clone <this repo> beadcause && cd beadcause
npm run install-service
```

That installs anything missing, installs dependencies, **points this machine at the team's
tracker if there is one**, **asks you the handful of things that can't be guessed**,
generates a launchd plist for *your* home directory and node binary, starts the service,
waits for it to answer, and — with `--phone` — prints the pairing QR. It's re-runnable — run it again after
pulling. Joining a tracker somebody else already has needs one file and no questions at
all: [installing against a team's tracker](#installing-against-a-teams-tracker).

**Simple or customized.** Every setting has a default, so setup opens by showing all of
them and offering two ways through: **1 — simple installation**, which saves those
defaults as they are, or **2 — customized installation**, which walks through each
question below. The defaults shown are the conservative choice on a first install and
what is already configured on a re-run, so choosing simple again never undoes an earlier
answer. Skip the choice with `npm run install-service -- --simple` (or
`npm run configure -- --simple`, which needs no terminal), or go straight to the
questions with `npm run configure -- --custom`. A machine where no tracker is found goes
straight to the first question, because where your workspaces live is the one thing a
default cannot know there.

**Changing one setting later.** Once `config.json` exists, `npm run configure` opens on a
numbered menu of the settings with their current values instead (bc-cqjil). Type a
number — or several, comma-separated — to answer just those questions; everything else
is left as it is. `a` walks every question, and `q` (the default) quits changing
nothing. `npm run configure -- --only signin` does the same without the menu; the ids
are `roots, name, shared, spaces, code, shell, ntfy, slack, dispatch, console,
advocates, repos, confluence, signin`.

The questions, all with a safe default on Enter: **where your workspaces live** (the
directories discovery reads, `~/beads` unless you say otherwise), **what the agents should call you**
(the name every prompt, pull request body and bead note uses — guessed from your git
identity), which workspaces are **shared with
other people** (those get a contentless push and no unattended agents), where your
**code lives** (so a question can show you files from it), whether your shell
**derives `BEADS_DIR` from the working directory**, whether to use **ntfy**,
which **[Slack channel](integrations.md#slack--the-same-decision-in-a-channel)** questions should also
be posted to, whether commenting should **spawn an agent** to answer you, whether to open
the **[activity monitor](operations.md#the-monitor--what-it-is-doing-right-now)** at login, and the two
sets of credentials — **[Confluence](integrations.md#setting-it-up-without-opening-the-file)** and
**[signing in with Google](integrations.md#signing-in-with-google)**. A workspace
holding **more than one repo** is asked one more: which of the checkouts under it are
[approved](config.md#many-repos-one-workspace--the-approved-list-and-the-token-that-names-each),
printed with the service token each one declares — an install where every workspace is one
repo is asked nothing about it. Re-run them any time with `npm run configure`; nothing is
written until the last answer — not even the two credentials, which go to files of their
own — so Ctrl+C is always safe. The one exception is a machine where the first question
finds no tracker at all: the roots you just named are saved before it stops, because they
are what the run was worth and `bd bootstrap` is the next step, not another typing of the
same path.

**Nothing to answer? Say so.** `npm run install-service -- --non-interactive` (or
`SKIP_CONFIGURE=1`) prints the configuration on file and changes none of it. An agent
session or CI is assumed to mean that already — `--interactive` asks anyway. The
questions are read from `/dev/tty` rather than stdin, because `npm run` pipes stdin;
but `/dev/tty` is the *controlling terminal*, not a person, so in an agent session
they are asked of nobody and the install waits forever on the first one. Working
around that by dropping the terminal (`setsid`) leaves the GUI session too, and
`launchctl bootstrap gui/<uid>` then fails — after the bootout, so the daemon ends up
unloaded. The flag exists so neither workaround is needed.

Relatedly, a load that fails now puts back what it replaced. The installer bootstraps
a job that does nothing before it boots the real one out, so a session that cannot
load launchd jobs at all is found out while the service is still running rather than
after it has been stopped; and a plist launchd refuses is set aside as
`n12n.beadcause.plist.rejected` while the previous one is restored and loaded again.
It still exits non-zero — it just never exits with nothing running.

```bash
npm run monitor              # live view of what the daemon is doing
npm run onboard              # is this machine pointed at the team's tracker? (--dry-run to ask)
npm run check                # the checks around the agent log — safe with the daemon up
                             # (also run inside `npm test`, as test/agentlog.mjs)
npm run secrets              # has a secret ever reached the config repo's history?
npm run scrub -- --out <dir> # a public snapshot of HEAD, scrubbed by scrub.json, then gated
                             # (--commit to commit it, --check <dir> to gate one; never pushes;
                             #  needs TruffleHog — see "TruffleHog, for publishing a snapshot")
                             # (published by hand to github.com/NeanderthalMan/bdcz)
npm run semgrep              # beadcause's own Semgrep rules (semgrep/) over its own code
                             # (CI runs it on every pull request; needs Semgrep — see "Semgrep")
npm run agentrepo            # is the tier 3 experiment actually running, and in both arms?
npm run swap:status          # which build is answering the port, and the certificate on it
npm run uninstall-service    # remove the service (keeps your config and token)
tail -f ~/Library/Logs/beadcause.log
launchctl kickstart -k gui/$(id -u)/n12n.beadcause   # only for bin/router.js itself
```

**You do not restart it after editing `lib/`.** What launchd runs is
[the router](operations.md#the-router--why-you-never-restart-it), which swaps a fresh backend in
under the port a few seconds after the files settle.

The plist is generated, never committed: a checked-in one cannot work on a second
machine, because `node` alone moves between `/opt/homebrew/bin`, `/usr/local/bin`
and any number of nvm paths. Kill any hand-started instance before installing — a
second one can't bind the port, and it exits 1 rather than lingering, because
otherwise its poller would keep firing notifications with no listener behind them.

**The menu bar icon.** On a Mac, `scripts/tray.sh` builds `macos/BeadcauseTray.swift` with
`swiftc` (from the Xcode Command Line Tools) into
`~/Library/Application Support/beadcause/Beadcause.app` and loads it as a third LaunchAgent,
`n12n.beadcause.tray`. **You never build it by hand.** The installer runs it, and so does the
daemon: whenever launchd starts the router and finds no icon installed (which is what a
deploy's restart does), `lib/tray.js` installs it. After that it keeps itself current. When
a deploy changes the Swift file, the running icon notices, exits, and the launchd job, which
runs `tray.sh run` rather than the binary, rebuilds it and starts the new one. The icon shows whether the daemon is answering and how many beads are
asking you — the same `/api/health`, `/api/spaces` and `/api/questions` the Claude Code status
line reads — and its menu opens the app, the endorsement and merge queues, the docket and the
advocate console, and starts, stops or restarts the daemon through `scripts/service.mjs`, the
way `npm start | stop | restart` does. **Right-click** (or ⌃/⌥-click) the icon for that menu.
**A left click opens the activity HUD**, a popover that shows what is happening right now on
the daemon the icon follows: each advocate worker and the bead it is on, which interactive
sessions are busy, what each advocate picks up next and why it is holding off, and the merge
and release queues. It reads `/api/work` and `/api/queues`, and a click on a row opens that
bead, raises that session or opens that pull request. It is live: the icon long-polls each
daemon's `/api/poll` and refreshes the moment its bus moves, with a 4s poll while the HUD is
open as the floor. Each running worker shows its phase and its last tool call (read from its
transcript with `/api/session-log?peek=1`), and one that is on a second attempt, idle for ten
minutes or running past 45 is tinted amber with a **log** link to its session page. With
more than one daemon, the stacked-squares button (or **Every machine in one list** in the
menu) merges them into one list, each row tagged with its host. While anything is being
worked, the icon carries a hammer and a count ahead of the asking count.

**Notifications.** The icon tells you when a worker finishes or delivers to the merge
queue, starts another attempt or looks stuck, and when a pull request hits conflicts or
failing checks, merges, or goes live; clicking one opens the bead or the pull request. The
bell in the HUD (or **Notify me about activity** in the menu) turns them off. That is
when macOS lets the icon notify — and macOS 27 does not: the icon is built on your Mac
and ad-hoc signed, and such an app is refused before macOS ever asks you, so it never
appears under System Settings ▸ Notifications to be turned on. The web app posts the same
notifications instead: open beadcause from Chrome (installed as an app, or a tab) and turn
on **Settings ▸ Notifications ▸ Desktop notifications**; Chrome asks once. A click opens
the bead, the session or the pull request. One open window posts them, however many are
open. (The icon used to fall back to `osascript`, which macOS credits to Script Editor —
a click on one opened Script Editor — so it no longer does.)

`BEADCAUSE_TRAY_DUMP=1` prints the HUD as text after the menu, and adding
`BEADCAUSE_TRAY_HUD_PNG=<path>` renders it to an image, so it can be checked over ssh.
`BEADCAUSE_TRAY_SELFTEST=1` runs the parse and notification checks against canned payloads
and exits non-zero on a failure.
**Quit** keeps it gone until the next login; a crash
brings it back. It is compiled on your Mac rather than shipped built, so there is nothing to
sign or notarise and no Gatekeeper prompt. `--no-tray` removes it and records
`tray.enabled: false` in config.json so the daemon does not put it back; `--tray` turns it on
again. A missing `swiftc` or a failed compile is a warning, never a failed install, and a
source that won't compile leaves the last good icon running.

### On Linux — a server with tmux for a terminal

Written for Ubuntu 24.04; any Debian-family distribution with systemd and `apt-get` is the
same. The installer is the same command, and it picks the Linux half by itself
(`uname -s`); `BEADCAUSE_SERVICE_MANAGER=systemd` forces it, which is how the suite runs it on a Mac.

**Before you start.** Node 20+ is the one thing apt cannot give you on 24.04 (its `nodejs`
is 18): install it from [NodeSource](https://github.com/nodesource/distributions) or nvm
first, or the installer stops with *node not found*. Log in over **ssh** (or at the console)
as the user that will own the service — `su` and a bare cron job have no systemd user
manager, and the installer checks for one before it changes anything and says so if
there isn't one. Passwordless `sudo` lets the installer run `apt-get` itself; without it
the installer prints the `sudo apt-get install -y …` line for each package instead of
prompting. Sign `claude` in once in a terminal, as on a Mac.

```bash
git clone <this repo> beadcause && cd beadcause
npm run install-service
```

What that does differently from the Mac:

- **Packages.** `gh`, `jq`, `tmux`, `git`, `curl` and `expect` from apt; `bd` from its GitHub
  release into `~/.local/bin` (checksum verified); Claude Code with npm into `~/.local`.
  Make sure `~/.local/bin` is on your `PATH`. `--no-deps` only checks.
- **The service is a systemd user unit**, `~/.config/systemd/user/beadcause.service`,
  generated for your home directory and node binary (never committed, for the reason the
  plist isn't). It runs `bin/router.js`, so [editing `lib/` still needs no restart](operations.md#the-router--why-you-never-restart-it).
  It is enabled and restarted for you, and the log is `~/.local/state/beadcause/beadcause.log`
  (or under `$XDG_STATE_HOME`) rather than `~/Library/Logs`.
- **Lingering, so it survives a reboot with nobody logged in.** The installer runs
  `loginctl enable-linger` for you. If polkit refuses, it prints
  `sudo loginctl enable-linger <you>` — run that once, because without it the service stops
  when your last ssh session closes. `uninstall-service` leaves lingering as it found it.
- **No "console at login" window.** That is a macOS LaunchAgent; open
  `http://127.0.0.1:4318/monitor` yourself.
- **An interactive `claude` you type runs inside tmux** (bc-60iyf). The installer adds a
  `claude` function to `~/.bashrc` / `~/.zshrc` (whichever exist) that opens it as a new window
  of the workspace's tmux session, `bc-<repo>`, and attaches you through a viewer session that
  goes away when you detach. So it shows in the menu bar icon's *Live sessions*, a Mac can
  attach to it, and a dropped ssh leaves it running. Inside tmux, piped, `-p`, `--version` and
  subcommands like `claude mcp` run as plain `claude`. `--no-claude-tmux` leaves the shell alone
  (and takes the function out again); `BEADCAUSE_NO_CLAUDE_TMUX=1` skips it for one shell.
- **On the Mac, a `claude` typed in a remote workspace opens on that host** (bc-1jws0).
  `bash scripts/claude-studio.sh install` adds a `claude` function to the Mac's `~/.zshrc`. In a
  repo whose `remoteWorkspaces.<repo>` entry has an `ssh` host, it runs `ssh -t <host>` into the
  same path under the remote `$HOME` (the repo root there if it lacks that directory), and the
  host's own `claude` function above puts it in `bc-<repo>`. Everything else stays local,
  including every repo with no `ssh`, `-p`, subcommands, `-r`/`-c` resumes, a host that does not
  answer, and the windows the daemon and `open-handoff` start themselves. It warns when the
  laptop checkout has uncommitted or unpushed work, because the remote clone does not have it.
  `BEADCAUSE_CLAUDE_LOCAL=1 claude` keeps one session local. `… claude-studio.sh remove` undoes it.

```bash
systemctl --user status beadcause.service     # is it up?
systemctl --user restart beadcause.service    # only for bin/router.js itself
tail -f ~/.local/state/beadcause/beadcause.log
npm run uninstall-service                     # disables and removes the unit; keeps config
```

**tmux replaces iTerm2, and nothing needs configuring for it.** With no `terminalBackend`
set, Linux selects `tmux` and a Mac selects `iterm`; set `terminalBackend` to `"tmux"` or
`"iterm"` in `~/.config/beadcause/config.json` to override (any other value is refused
with the list of backends). The shape:

- **One tmux session per workspace**, named `bc-<workspace>` (anything outside
  `A-Za-z0-9_-` becomes `_`, since tmux reserves `.` and `:`), and **one tmux window per
  agent**, titled with its bead id — that title is how the reaper knows a window is still
  working a bead, so it is pinned against renaming.
- **It uses the default tmux server**, so `tmux attach` on the box shows the agents, and a
  `claude` you started in your own tmux is visible to beadcause. To give beadcause a server
  of its own, set `tmuxSocket` in config.json (or `BEADCAUSE_TMUX_SOCKET` in the environment,
  which wins): a bare name is `tmux -L <name>`, a value containing `/` is `tmux -S <path>`.
  Then add the same `-L` / `-S` to the commands below.
- **There is no focus, layout or empty-window sweep** — no screen to raise a window on, and
  a tmux window ends with its last pane. Windows whose command exits at once close with
  nothing left to read.

**Watching the agents from your Mac: `tmux -CC`.** tmux's control mode makes iTerm2 draw the
remote tmux windows as its own native tabs and splits, so the server's agents look like the
agents on your Mac did:

```bash
ssh -t <box> tmux -CC attach -t bc-<workspace>      # e.g. bc-beadcause
```

iTerm2 only (Terminal.app and other emulators print the control protocol as text). Each
agent window becomes a tab named for its bead. Closing the iTerm2 window detaches; the
agents keep running on the box. `tmux -CC new -A -s bc-<workspace>` also works but would
*create* the session if the daemon has not opened it yet — use `attach`, and list what
exists with `ssh <box> tmux ls`. A new session only exists once an agent has opened a
window in that workspace. Without iTerm2, plain `ssh -t <box> tmux attach -t bc-<workspace>`
works anywhere (switch windows with `Ctrl-b n` / `Ctrl-b w`).

The menu bar icon does this for you. **Live sessions ▸ Watch workspace** opens the watch,
and clicking one remote session, or a handoff that is waiting on you, brings its tab to the
front of that same window (opening the watch first if needed), so there is one iTerm window
per workspace rather than one per session (bc-su2xm). **Talk to the advocate ▸ <workspace>**
opens a new `claude` under that workspace's advocate, in its tmux session on the box, and
shows it there as a tab. Set iTerm2 ▸ Settings ▸ General ▸ tmux ▸ *Tabs in a new window* so
the tabs land together.

**Phone from a server.** Same two parts as the Mac, with these differences:

1. **Install and sign in Tailscale yourself.** The installer never installs it on Linux
   (its installer is a script to pipe into a shell); it names
   [tailscale.com/download/linux](https://tailscale.com/download/linux). Then
   `sudo tailscale up`, and sign the phone in as the same user. Check `tailscale status`.
   The daemon finds the package's `/usr/bin/tailscale` itself — no symlink, and no PATH
   lookup (a systemd unit's PATH is not your shell's).
2. `npm run install-service -- --phone`, then `npm run qr` (or `node bin/beadcause.js --url`
   for the link as text, which is easier to copy out of an ssh session than a QR is to scan
   from one — the QR renders in any terminal wide enough for it). Pair as under
   [Pairing a phone](#pairing-a-phone).
3. **Push needs ntfy, and a server has no browser to subscribe in.** Either use the
   Android app, which needs nothing else, or install the ntfy app on the phone, subscribe it
   to the topic in `ntfy.topic` of `~/.config/beadcause/config.json`, and set
   `"ntfy": { "enabled": true }` there. A topic on the public `ntfy.sh` is readable by
   anyone who guesses it — see [what leaves the machine](config.md) for `minimalWorkspaces`,
   or point `ntfy.server` at one you host.

### Installing against a team's tracker

Everything above was written for somebody setting up their own laptop, and for the
**second** person onward almost every step of it quietly does nothing useful. This is the
half that gets a new machine to the point where [a shared tracker](operations.md#a-tracker-two-macs-share)
means anything, and it is one file plus one command.

Three things are wrong on a fresh clone, and none of them looks wrong:

- **The workspace does not exist.** `~/beads/<name>/.beads` was made once, by hand, on
  somebody else's Mac. Here, `~/beads` is readdir'd, nothing is found, `npm run configure`
  prints *No beads workspaces found* and exits 0, and the daemon comes up perfectly,
  serving an empty inbox.
- **A plain `git clone` fetches no beads.** Dolt data rides `refs/dolt/data`, which git
  does not pull, so even with the workspace in place the tracker stays empty until
  somebody runs `bd bootstrap`.
- **The questions get six different answers.** The one that matters is *which workspaces
  are shared*: it decides where an unattended agent may comment on a graph the whole team
  reads, and it must not depend on who read the question carefully.

**`team.json`, in the checkout, committed.** The shared half of the answer stops being a
question and becomes a file everybody already has a copy of; changing it is a pull request
rather than six conversations.

```json
{
  "note": "the tracker is on refs/dolt/data in the architecture repo — see #eng-tools",
  "trackers": [
    {
      "workspace": "acme",
      "remote": "git+ssh://git@github.com/acme/architecture.git"
    }
  ],
  "policy": { "sync": { "seconds": 120 } }
}
```

That is the whole file. `dir` may be given when the workspace does not live under
`~/beads/<workspace>` — Northwind's lives inside the `architecture` checkout, because that
is the repo the team already clones — and `shared` may be set to `false`, though a tracker
with a remote is by definition one somebody else reads, so it defaults to `true`. `note`
exists because JSON has none, and a file the whole team edits with nowhere to say why
accumulates changes nobody can date.

**A tracker inside a checkout is somewhere different on every Mac.** Where somebody clones
`architecture` is theirs to decide, so a fixed `dir` is right on the Mac that wrote it and
wrong on the next one. Set `"checkout": true` and `dir` becomes only the suggestion:

```json
{ "workspace": "northwind", "remote": "git+ssh://git@github.com/northwind/architecture.git",
  "checkout": true, "dir": "~/northwind.dev/architecture" }
```

Onboarding then looks for a clone of the remote's repo — by its git remotes, not its name —
at `dir`, then at `~/*/architecture` and `~/*/*/architecture`, and asks *"Where is your
clone of github.com/northwind/architecture?"* with what it found as the default. An answer
that is not a clone of that repo is asked again. The answer goes into this machine's
[`workspaceDirs`](config.md), which is also what the daemon reads to find the workspace, so
it is asked once — unless that name is `null` there, a retired tracker, which an install
never brings back. Without a terminal, or whenever the installer would not ask its setup
questions (`--non-interactive`, `SKIP_CONFIGURE`, an agent session, CI — `--interactive`
overrides), the clone it found is the answer; `npm run onboard -- --dir northwind=<path>`
says it outright. If there is no clone at all, or what it settled on is not one and nobody
named it, the install **stops** (exit 1) rather than making `.beads` in an empty directory
beside wherever your real clone is.

**Then, on the new Mac, the whole of it:**

```bash
git clone <this repo> beadcause && cd beadcause
npm run install-service -- --non-interactive     # set it up the way the team has it
```

`--non-interactive` is the answer to "how do I get what everyone else has": the policy
comes from the committed profile, and everything it is *not* allowed to carry is guessed
per machine — your name from your git identity, a fresh token, a fresh ntfy topic. Run it
without the flag and you get the same thing plus the questions, whose defaults are now
what the team decided rather than a blank.

The installer does the tracker **before** the questions, because on a fresh Mac there is
no workspace for them to be about. For each tracker it writes `sync.remote` into
`.beads/config.yaml` — bd's own file, comments and all — and runs `bd bootstrap`, which
reads that line and clones. You can run it on its own at any time, and ask what it would
do without doing it:

```bash
npm run onboard                  # create and bootstrap what is missing
npm run onboard -- --dry-run     # print the plan and change nothing
```

**What a profile may not contain, enforced rather than documented.** `owner`, `me`, the
token, the ntfy topic, `baseUrl`, `port`, `assetRoots`, `projectRoot`, `advocates`, and
both sets of credentials. Those are already per-machine and already right, and a file that
set them would make six Macs claim to be the same person — one topic is six phones buzzing
for one question, and one `me` is [an addressee](operations.md#who-a-question-is-for--me-and-the-for-label)
that means nothing. A key not on the allowlist is a **refusal, not an ignored line**: a
setting silently dropped from a file the whole team reviewed is a policy they all believe
they have. `policy` is the same allowlist from the other end, and it has one key today —
a setting belongs there only if having it different on two machines changes how the
*shared graph* behaves, which is true of the sync interval (the collision window is only
as narrow as the slowest machine's) and not true of `autoDispatch`, whose global flag
governs your own private workspaces.

What the shared trackers *do* set, without anybody being asked, is the three protections
that used to depend on question 3: no unattended agent comments on them
(`autoDispatchExclude`), their questions push a contentless nudge rather than the text
(`ntfy.minimalWorkspaces`), and beads an agent files itself keep waiting for a tap
(`autoEndorsePerWorkspace`). All three are additive — a name you added yourself is never
removed.

**Two states are refused rather than repaired, and this is the part worth reading before
you improvise.** If a beads database already sits where the team's tracker goes — you ran
`bd init` first, or `bd-newws`, or the workspace is somebody's private one — the install
stops, at exit 1, before anything has been loaded or unloaded. It is not fixable from
there: `bd bootstrap` will not clone over a database that exists (`can't create database
beads; database exists`), so the team's history never arrives, and the first `bd dolt pull`
of the sync tick is then asked to merge two unrelated histories. That is the one outcome
[nothing retries its way out of](operations.md#a-sync-that-stopped-is-loud-and-a-conflict-is-louder): a
conflict, on every tick, until a person sorts it out. Move the local one aside and onboard
into the empty space, or give the team's tracker a `dir` of its own. The same refusal
covers a workspace already wired to a *different* remote, which nothing here rewrites.

The order is the whole thing: **bootstrap before the workspace has ever been written to.**

**An empty tracker is said out loud rather than left to look like a broken install.** The
onboarding prints the bead count it ended up with, and when that is zero it says what zero
means — the remote genuinely has none yet, or somebody pushed somewhere else. A step that
*fails* (no network, ssh locked) only warns and the install carries on, because the
daemon's own sync banner keeps saying so until it works, and `npm run onboard` picks up
where it stopped.

`BEADCAUSE_TEAM_FILE` points at a profile somewhere else, for trying one before six people
clone it. With no `team.json` at all, none of this happens: one line, exit 0, and every
solo install behaves exactly as it always did.

### Pairing a phone

1. **Both devices on the tailnet.** `tailscale status` should list them both.
2. **Scan the QR** from `npm run qr` (or `node bin/beadcause.js --url` for the same
   link as text). It carries the token, which is captured into localStorage and
   stripped from the address bar on first load. `npm run qr` prints **two** codes —
   the pairing link, then the APK with its size and build time, whenever one has
   been published; `npm run android` ends with the same install code, because a
   build ends where the install begins and nobody should thumb a tailnet name, a port
   and a path into a phone. The link is `https://<host>.<tailnet>.ts.net:4318` once
   the tailnet can issue certificates, and the Tailscale address over plain http until
   then — see [the URL you are given](operations.md#the-url-you-are-given-and-what-happens-to-a-phone-that-already-has-one).
   The http one pairs a browser and not the Android app, and `npm run qr`
   [says so on the spot](operations.md#npm-run-qr-says-when-the-link-is-a-browser-only-one) rather
   than leaving you to find out with the phone in your hand.
   Every device needs this once — a
   notification opened on an unpaired phone lands on the token prompt, or on the
   [sign-in screen](integrations.md#signing-in-with-google) if you have configured Google, which either
   way is the tell. **A phone paired before the URL moved needs it a second time**, because the
   token is stored per origin and the name is a different origin from the address.
3. **Share → Add to Home Screen**, and it installs as a standalone app. Android
   users can instead install the native app — see [The Android app](android.md#the-android-app).
4. **Push:** the Android app posts its own notifications over the tailnet and needs
   nothing else. For the PWA, install [ntfy](https://ntfy.sh) and subscribe to the
   topic printed at startup, then set `ntfy.enabled: true` in the config.

### Optional: iTerm2's Python API, for Consolidate that moves tabs live

The advocates view's **Consolidate** button (bc-4olsx.3) moves a workspace's tabs into
its home window. Without this setup it still works, by closing each idle tab and
resuming it with `claude --resume` — which loses the tab's scrollback and skips busy
sessions. With it, the tabs are moved as they are, busy ones included:

1. **iTerm2 → Settings → General → Magic → Enable Python API** (check with
   `defaults read com.googlecode.iterm2 EnableAPIServer` — `1` is on).
2. **The `iterm2` package, in a venv inside the checkout** — never installed globally:

   ```sh
   cd <beadcause checkout>
   python3 -m venv .venv-iterm
   .venv-iterm/bin/pip install iterm2
   ```

   `.venv-iterm` is gitignored. The daemon uses `.venv-iterm/bin/python3` when it
   exists and plain `python3` otherwise, and detects a missing package itself — the
   press then answers `method: "park-resume"` with the reason.
3. Nothing else: the daemon asks iTerm for an API cookie over AppleScript (`request
   cookie and key for app named "beadcause"`), using the Automation permission it
   already has for opening tabs.

### TruffleHog, for publishing a snapshot

`npm run scrub` (build or `--check` a public snapshot for github.com/NeanderthalMan/bdcz)
gates every snapshot on a [TruffleHog](https://github.com/trufflesecurity/trufflehog)
secret scan as well as its own deny list (bc-3q2rp). Without TruffleHog it stops at exit
2 before building anything, so only a machine that cuts snapshots needs it — the daemon
and `npm test` do not (the test uses a fake).

It is pinned to **3.100.1** (`TRUFFLEHOG_VERSION` in `scripts/scrub-snapshot.mjs`). Any
other version still runs, with a warning; move the pin and this line together.

- **macOS:** `brew install trufflehog` (Homebrew carries only the latest; check
  `trufflehog --version` and bump the pin in a pull request if it has moved on).
- **Linux:** the release binary, checked against its published checksums:

  ```sh
  v=3.100.1; cd "$(mktemp -d)"
  gh release download v$v -R trufflesecurity/trufflehog \
    -p "trufflehog_${v}_linux_amd64.tar.gz" -p "trufflehog_${v}_checksums.txt"
  grep linux_amd64.tar.gz trufflehog_${v}_checksums.txt | sha256sum -c -
  tar xzf trufflehog_${v}_linux_amd64.tar.gz trufflehog
  install -m 755 trufflehog ~/.local/bin/trufflehog
  ```

`BEADCAUSE_TRUFFLEHOG=<path>` points the gate at a binary not on `PATH`. The scan asks
for `--results=verified,unknown` — a secret TruffleHog confirmed live, or could not check
— and prints file, line and detector, never the secret. A verified-live finding means
**rotate that credential**: a recut drops it from the snapshot, but not from the
published history or anybody's clone of it.

### Semgrep, for the house rules

`npm run semgrep` runs the rules in `semgrep/` — unquoted shell interpolation, markdown
HTML that skips DOMPurify, an `/api/` route above the token gate, a WebSocket upgrade
with no token check (bc-8d44l) — first against their own fixtures, then over lib/,
scripts/, public/ and bin/. A finding passes only when `semgrep/allowlist.json` names it
with a reason. CI installs Semgrep and runs it on every pull request, so a machine needs
it only to run the check before pushing; `npm test` runs without it and says what it
skipped.

It is pinned to **1.189.0** (`SEMGREP_VERSION` in `scripts/semgrep.mjs`, and the
`semgrep==` in `.github/workflows/test.yml`); move all three together. It needs Python
3.10 or newer:

```sh
python3 -m venv ~/.local/share/semgrep-venv
~/.local/share/semgrep-venv/bin/pip install semgrep==1.189.0
ln -sf ~/.local/share/semgrep-venv/bin/semgrep ~/.local/bin/semgrep
```

`BEADCAUSE_SEMGREP=<path>` points the check at a binary not on `PATH`. It runs with
metrics and the version check off, so it does not phone anywhere.

### Worth knowing before you rely on it

- **`~/.config/beadcause/config.json` is written on first run** and holds the shared
  token. Everything below is tunable there; see [Config](config.md#config--configbeadcauseconfigjson).
- **`assetRoots`** is what a question may show you — images, documents and audio clips outside it
  are refused. Setup asks for your code directory; add more later.
- **Sessions open in `~/beads/<workspace>` by default**, which always works. Setup
  asks whether your shell derives `BEADS_DIR` from the working directory; see
  [Discussing a question on the Mac](android.md#discussing-a-question-on-the-mac).
- **The trackers an advocate works get their own Dolt server**, and the rest stay on
  the embedded engine. `bd` reads a workspace four to seven times faster through a
  per-project `dolt sql-server` — measured on the real trackers, loremia's 1560 issues
  answer a `bd list` in 111ms on a server where sorrel's 398 take 526ms embedded — which
  is worth having where an agent makes thousands of those calls and not worth ~90-400MB
  of resident memory where nobody is reading. Setup asks; [`doltServer`](config.md) is
  `advocated` (the default), `all` or `off`; `npm run dolt-mode` applies it and
  `npm run dolt-mode -- --revert <workspace>` is the way back. Nothing is supervised —
  bd starts each server itself on the first call and a tracker nobody touches never
  runs one. A tracker whose `.beads/metadata.json` is committed (a team's in-repo
  graph) is not changed unless you pass `--force`. With it, the file is written in a form
  that is safe to commit: its data dir is relative, so one commit puts every clone on its
  own server. See [Every clone on its own Dolt server](operations.md#every-clone-on-its-own-dolt-server-bc-1c03d)
  and `lib/doltmode.js`.
- **Nothing is exposed beyond the tailnet.** The router binds `127.0.0.1` and your
  Tailscale IP, never `0.0.0.0`; the backends behind it bind loopback only.
- **The tailnet address is HTTPS**, with a real certificate for your MagicDNS name and
  a TLS 1.2 floor — once *HTTPS Certificates* is enabled for the tailnet. Until then it
  logs why, serves plain http, and keeps asking: a certificate that turns up later goes
  onto the socket it is already holding, with no restart. Loopback is plain http on
  purpose. The daemon [renews the certificate under itself](operations.md#renewing-it-before-it-expires)
  and pushes to your phone if it ever cannot, and the **Admin screen** turns it on, says
  what it will cost and hands you the new pairing code — see
  [the switch on the Admin screen](operations.md#the-switch-on-the-admin-screen) and
  [HTTPS on the tailnet name](operations.md#https-on-the-tailnet-name).
- **Two credentials, and the token is not going anywhere.** Everything that is not a
  browser uses the shared token, exactly as it always did. A browser can *also* sign in
  with Google against an allowlist of addresses, once you configure one — see
  [Signing in with Google](integrations.md#signing-in-with-google). Configure nothing and nothing
  changes.
- **Editing `lib/` needs no restart.** The router swaps a fresh backend in under the
  port a few seconds later — see [The router](operations.md#the-router--why-you-never-restart-it)
  for what it will and will not do for you.
- **`npm run check` is one suite of the gate, not a second gate.** It is one file —
  `scripts/check-agent-log.js`, the contract the
  [session log](agents.md#watching-it-work--the-session-log) rests on — kept as its own command
  because it runs against a throwaway config directory on an ephemeral port and never
  touches `bd`, so it is safe to run with the daemon up and it answers *did I break the
  pane?* in a fifth of a second. It is **also** inside `npm test`, as
  [`test/agentlog.mjs`](development.md#the-session-log-contract-is-inside-the-gate--testagentlogmjs), so
  forgetting to type it is no longer the same as not having it. The suite proper is
  `npm test`, and the browser checks it deliberately leaves out — they want a Chrome —
  are `npm run checks`, all of them, four at a time, with a list of which failed. See
  [`npm run checks`](development.md#npm-run-checks--the-browser-half-and-why-npm-test-can-still-see-it-rot),
  including the static selector audit that runs inside `npm test` and is the reason a
  removed chip no longer breaks a check in silence.
