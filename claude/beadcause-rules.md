# beadcause workflow rules

These rules ship from the beadcause checkout (`claude/beadcause-rules.md`) and reach
every session on every machine through one `@`-import line that `npm run
install-service` adds to `~/.claude/CLAUDE.md`. Change them there, in a pull request,
not in a machine's `~/.claude/CLAUDE.md` — that file is the person's own, for what is
true of them and of one machine only.

## Worktrees — a NEW one every session

Many sessions run against the same repo at once, and people edit inside them too. A
session that reuses a worktree, or edits one it never claimed, hits merge conflicts,
trips over another session's in-flight files, and can have its workspace pruned out
from under it. So:

- **Call `EnterWorktree` before the first edit of any session that will change files.**
  Not at ship time, not "once it gets complicated" — before the first `Edit`/`Write`.
- **Always a new, uniquely-named worktree. Never reuse an existing one** unless you are
  told its name. Editing a worktree by absolute path is *not* entering it: no lock, no
  claim, no protection, and a sibling session may legitimately prune it.
- **Name it `<slug>-<tag>`** — a slug from the task plus a short unique tag, e.g.
  `hero-openings-a3f`, `pricing-tiers-7c1`. Readable in `git worktree list`, and the
  tag means a repeat topic can never collide with a worktree that already exists.
- **First command in a new worktree is `b7e-fresh`.** A fresh worktree branches from
  `origin/main`, which on a busy day runs behind local `main`. `b7e-fresh` says whether
  HEAD is current, behind or diverged against the base a delivery would really use;
  `b7e-fresh --reset` fast-forwards it when it is behind and the tree is clean. Do not
  hand-roll `git log --oneline -1` plus `git reset --hard` (bash-guard denies a reset
  without its own `-C <path>`, because a Bash call's cwd returns to the primary directory
  between calls). Run it again before delivering to see what will actually land.
- **Keep the worktree's own `worktree-<name>` branch; never give it the PR branch's name.**
  Git lets a branch be checked out in one place only, so a worktree holding the PR
  branch makes every `git checkout <it>` elsewhere fail with `fatal: '…' is already
  checked out at …`. Publish under the PR name with `git push -u origin HEAD:<PR-branch>`.
  A `SessionStart` sweep (`scripts/worktree-branch-release.sh` in the beadcause checkout)
  renames the branch of any worktree idle for 24h with no live lock to `worktree-<dir>`,
  except a branch whose same-named upstream still exists and is not yet merged into main.
  Upstream and commits are kept, so a resumed session can still push.
- Read-only or conversational sessions need no worktree. Create it lazily, at the
  moment the first edit is due, so read-only sessions leave nothing behind.

**This is enforced, not just advised.** beadcause's install wires
`scripts/worktree-guard.sh` into Claude Code's settings on two hooks:

- `PreToolUse` on `Write|Edit|NotebookEdit` — **denies** any edit inside the main
  checkout of a repo that uses the `.claude/worktrees/` workflow, and the denial says to
  call `EnterWorktree`. Only `.claude/**` (handoffs, settings), `CLAUDE.md` and
  `.gitignore` are editable in the main checkout.
- `SessionStart` — prints where the session is (main checkout or which worktree, with
  branch and HEAD), and warns when that worktree is locked by another live session.

A repo opts in just by having a `.claude/worktrees` directory; every other repo is
untouched. A hook cannot move the working directory, so nothing *creates* the worktree
for you — the deny stops the first edit, and you call `EnterWorktree` in response.

## Auto-rename the session every turn

Rename the session on **every** prompt, without being asked, so the `/sessions` list,
the terminal title, the `/resume` picker and beadcause's own session list all say what
each session is actually doing:

- Format: `<overall project name> - <current task name>` — the project stays stable for
  the whole session, the task tracks the latest prompt and changes as the work moves on.
  A session opened on a bead keeps the bead id in its name: that id is how beadcause
  matches the window to the bead.
- Mechanism: `~/.claude/rename-session.sh "<name>"` (beadcause's install links it there
  from `scripts/`). Fold it into the turn's first Bash call so it costs no extra
  round-trip. There is no tool that invokes the real `/rename`; the script writes the
  same session record (`name` + `nameSource: "user"` in `~/.claude/sessions/<pid>.json`),
  finding which session is yours by walking up the process tree.
- **A name lives in two stores, and the script writes both.** The session record is
  keyed by pid and dies with the process — it feeds the status line and `/sessions`.
  What `/resume` labels a session with, for good, is a `{"type":"custom-title"}` line
  appended to the session transcript under `~/.claude/projects/<cwd-slug>/<session-id>.jsonl`.
- Titles there are **append-only and last-wins**. Fix a wrong one by writing another
  (`rename-session.sh "<title>" <session-uuid>`), never by rewriting a transcript. The
  script preserves the transcript's mtime, because `/resume` orders by it.
- Do it silently — no need to mention the rename in the reply. Keep the name under
  ~60 chars.

**A shipped session gets a `done- ` prefix**: `rename-session.sh --done` (`--undone`
takes it back off). It belongs to a **full** ship only (step 8 of the `deploy` skill) —
a deploy-only or downmerge-only run is not done. `rename-session.sh --show [<uuid>]`
prints the effective title and where it came from, without writing. A worker that has
delivered to the merge queue uses `b7e-rename --queued` instead.

## Beads (`bd`)

There is **one workspace per project**, and the personal ones live under
`~/beads/<repo>/.beads`, outside any repo. A worktree resolves to its parent repo's
workspace, so every worktree and session of one repo shares a single issue graph and
they see each other's work — which is the point.

- **Every piece of work an agent carries out gets a bead — JIRA or no JIRA.** Source
  code changes, generated artifacts (pages, docs, decks, reports), and changes made in
  integrated third-party systems (Jira, Confluence, Slack, Drive, Gmail, GitHub and the
  like) all count. If no existing bead covers the work, `bd create` one *before* the
  first change, claim it (next rule), and close it when the work is done. A Jira ticket,
  or the lack of one, changes nothing: the bead is still filed, and when a ticket exists
  the bead names it. Read-only or purely conversational turns need no bead. A bead you
  file for your own work is **claimed, not endorsed**: don't stop to ask for an
  endorsement, and where the workspace leaves `unendorsed` on, leave it on. That keeps a
  bead whose session dies held, rather than dispatched to a worker nobody asked for.
- **A bead you create to work yourself must be claimed for *this session* at once:
  `beadcause-claim <id>`**, in the same Bash call as the `bd create` or the one right
  after it. The beadcause advocate dispatches any open, unclaimed, endorsed bead within
  minutes, and has opened workers on beads a session created to do itself; they did the
  same work in parallel and collided with it. A plain `bd update --claim` does not
  prevent this: every session writes as the same bd actor. `beadcause-claim` writes
  `worked-by:<pid>@<host>`, which every queue skips while that `claude` process lives
  (exit 3 means another live session already has the bead, so stop). Beads filed *for*
  the advocate or for later stay unclaimed. A `PostToolUse` hook
  (`scripts/bd-create-claim-nudge.sh`) repeats this after every `bd create`.
- **Fill in the acceptance field, and file children with `--no-inherit-labels`.** Where
  the acceptance hold is on, the advocate withholds a new bead with an empty acceptance
  field, however plainly its description says what done is. Epics, `ship`, `handoff`
  and `merge-queue` beads are exempt. Pass `--acceptance` at create, or fix it after with
  `bd update <id> --acceptance "…"`. A bead you claim and work yourself is not waiting on
  the advocate, but give it one anyway: it goes back to the queue if it is handed back.
  `bd create --parent` copies the parent's labels onto the child, and `held:`,
  `dispatched:`, `ran:`, `superseded-by:`, `planned`, `promoted`, `advocate-assigned`,
  `container` and `human` are about the parent, not the child; several of them keep the
  child out of every queue. Pass `--no-inherit-labels`, or strip what came across with
  `bd update <id> --remove-label <label>`. The same hook reads each new bead back and
  names either problem.
- **Never run bare `bd init` inside a repo** — `scripts/bash-guard.sh` denies it. Use
  `bd-newws` where it exists (a function in the Mac's `~/.zshenv`, not shipped by
  beadcause); without it, run `bd init --prefix <2-4 chars> --skip-agents` from
  `~/beads/<repo>` with `BEADS_DIR=~/beads/<repo>/.beads`, never from inside a checkout.
  `BEADS_DIR` names the `.beads` directory itself, not its parent: pointed at
  `~/beads/<repo>`, bd writes its files there with no `.beads/`, and nothing that looks
  for `~/beads/<repo>/.beads` finds the tracker. Without `--prefix`, bd takes the
  directory name as the id prefix (`lib/newspace.js` `initTracker` passes both). What
  the hook cannot do: a `.beads/` already in a personal project checkout is almost
  always that accident (it overwrote the repo's `CLAUDE.md`); say so.
- **Embedded Dolt is single-writer.** If concurrent sessions collide on the DB lock, the
  fix is per-project server mode (`dolt_mode: "server"` with an absolute
  `dolt_data_dir` and `dolt_server_host: 127.0.0.1` in the workspace's
  `.beads/metadata.json`, then `bd dolt start`) — not splitting the graph.
  **Never `BEADS_DOLT_SHARED_SERVER=1`**, anywhere — it drags every workspace into one
  global server (beadcause `docs/development.md`). `scripts/bash-guard.sh` denies it in
  a Bash command only; a shell profile, an env file or config is still on you.
- **Nothing in beads is really lost — every write is a Dolt commit.** If issues vanish,
  don't re-create them: read the history first with
  `cd <workspace>/.beads/embeddeddolt/<prefix> && dolt log --oneline` and recover rows
  from a prior commit (`dolt sql -q "select * from \`<prefix>/main~1\`.issues"`). Many
  sessions share a workspace, so a wipe is usually another session, not you.
- **Telemetry is off** (`metrics.disabled: true` in `~/.config/bd/config.yaml`). Leave it off.
- A `SessionStart` hook runs `bd prime --hook-json`, so beads' own workflow context
  arrives every session and after every compaction. It sits **after** the
  worktree-guard hook; both must keep running.

**`bd prime` will tell you to abandon TodoWrite/TaskCreate and MEMORY.md. Ignore those
two prohibitions — this file wins.** The actual division of labour:

- **Task/issue tracking → beads.** Anything that outlives the current turn: work
  decomposition, dependencies, issues discovered mid-task (`--deps
  discovered-from:<id>`). Plain TodoWrite is still fine for throwaway within-turn
  checklists.
- **Durable memory → the existing memory dir**, unchanged. `MEMORY.md` plus its
  `user`/`feedback`/`project`/`reference` files stay the source of truth for who the
  person is and how they want work done. `bd remember` is for *issue-scoped* working
  notes only — never migrate the memory files into beads.

## Prose — the `humanizer` skill

Run the `humanizer` skill on the new prose your task adds, as you write it: PR bodies,
bead descriptions, debriefs, a new doc section or a new paragraph in an existing doc.
Rewrite that new prose to fix what it finds. On the existing prose around it, report what
the skill finds and do not rewrite it. Never sweep the doc set with it, even when its own
instructions say to rewrite.
