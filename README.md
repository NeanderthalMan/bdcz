# Beadcause

Answer `bd human` questions from your phone — with the diagram, the images and
the links that make the decision answerable, not just a line of text and two
buttons.

A Node daemon on the Mac reads every beads workspace under `~/beads/`, serves a
mobile-first PWA over Tailscale, and pushes new questions to ntfy. Answering
comments on the bead and closes it, so whatever was blocked on the answer turns
up in `bd ready` for the next agent session.

```
agent files a `human` bead ──► beadcause polls ──► ntfy push to phone
                                                       │
                              PWA over Tailscale ◄─────┘ (tap)
                                       │
                            bd comment + bd close ──► `bd ready` unblocks
```

## Getting started

Runs on macOS (a launchd agent driving iTerm2) and on Ubuntu/Debian Linux (a systemd user
unit driving tmux). On a Mac you need [Homebrew](https://brew.sh); the installer uses it to
install whatever else is missing. On Linux it uses apt — see
[docs/install.md](docs/install.md#on-linux--a-server-with-tmux-for-a-terminal).

```bash
git clone <this repo> beadcause && cd beadcause
npm run install-service
```

That answers on `http://127.0.0.1:4318`, on this Mac only. Phone support is off by
default; `npm run install-service -- --phone` adds Tailscale and prints the pairing QR.

Once installed, `npm restart`, `npm stop`, `npm start` and `npm run status` drive the
service (launchd or systemd) from that checkout. In any other checkout or worktree,
`npm start` runs a foreground router instead; `npm run start:fg` always does.

Setup shows every default first and asks one thing: **simple installation** (keep those
defaults) or **customized** (go through each setting). `-- --simple` skips even that.

Everything else about setting up — the questions the installer asks, joining a tracker
somebody else already has, the everyday commands, and why you never restart the
service after editing `lib/` — is in **[docs/install.md](docs/install.md)**.

## What it does

- **A question arrives on your phone.** An agent files a `human` bead; the daemon
  polls, pushes to ntfy, and the card shows the diagram, images and links that make
  it answerable. See [asking](docs/asking.md#asking-a-question) and [answering](docs/answering.md#answering).
- **Work is scoped to a space**, so a shared repo's questions don't land in your
  evening. See [spaces](docs/asking.md#spaces--keeping-work-out-of-your-evening).
- **An agent per repo works the queue down.** Advocates find ready work, open
  sessions on it, and stop when the queue reaches zero. See
  [advocates](docs/advocates.md#advocates--an-agent-per-repo-whose-job-is-the-queue-reaching-zero).
- **Work lands through a merge queue**, not a push: a branch, a pull request, an
  approval, a downmerge. See [landing work](docs/landing.md#landing-work--a-branch-a-pull-request-and-a-merge-queue).
- **An error the app hits files itself** as a P0 bead rather than a log line. See
  [incidents](docs/incidents.md#an-error-the-app-hits-files-itself-as-a-p0).
- **The compliance programme is the app.** Controls, evidence, the registers and the
  gap assessment are generated from the running system, not maintained beside it. See
  [compliance](docs/compliance.md#the-control-corpus--six-standards-in-one-closed-vocabulary).
- **Over a hundred and fifty `b7e-*` commands** are the surface agents use to ask this repo
  about itself. See [the b7e tools](docs/b7e-tools.md).

## The documentation

This README is the summary. The specification is the documents below — seventeen chapters
plus `docs/b7e/`, a file per `b7e-*` tool. Running
`b7e-readme <term>` finds the section that covers something without reading them.

| Document | What is in it |
| --- | --- |
| [install.md](docs/install.md) | Installing the service, the questions it asks, joining a team's tracker, the everyday commands |
| [asking.md](docs/asking.md) | What a question is, accounts, and spaces — keeping a shared repo out of your evening |
| [answering.md](docs/answering.md) | Answering a question: the reply, the close, and what unblocks |
| [agents.md](docs/agents.md) | What an agent is, what it remembers, what it can see, and which steps are code |
| [inbox.md](docs/inbox.md) | The inbox, and what a question is blocking |
| [navigating.md](docs/navigating.md) | The pill row, repo views, the mirror, current sessions, editing the app from inside it |
| [pull-requests.md](docs/pull-requests.md) | Pull requests through review, merge, push, deploy and live — and the endorsement queue |
| [incidents.md](docs/incidents.md) | An error filing itself as a P0, and the nonconformity that is not a refusal |
| [advocates.md](docs/advocates.md) | An agent per repo whose job is the queue reaching zero — dispatch, epics, relays, sessions |
| [b7e-tools.md](docs/b7e-tools.md) | The `b7e-*` command surface: how a tool declares itself, and the Skills view |
| [b7e/](docs/b7e/) | One file per `b7e-*` tool — over a hundred and fifty of them, each with what it takes and what it answers. `b7e-readme <term>` and `b7e-which` read the directory |
| [landing.md](docs/landing.md) | A branch, a pull request, and a merge queue |
| [compliance.md](docs/compliance.md) | The control corpus, control-to-evidence, the generated registers, and the AI policy, scope, interested parties and roles |
| [android.md](docs/android.md) | The Android app, chat sessions, the terminal, and progress |
| [operations.md](docs/operations.md) | The router, the monitor, timings, the shared cache, the tailnet, and the HTTP API |
| [integrations.md](docs/integrations.md) | Signing in with Google, Slack, Confluence, and the access register |
| [config.md](docs/config.md) | Every key in `~/.config/beadcause/config.json` |
| [development.md](docs/development.md) | `npm test`, the gate, the suites, a second instance in observer mode, and notes on `bd` |
| [model-floor.md](docs/model-floor.md) | Each role's fast evals run on haiku, sonnet and opus — the cheapest model the evidence supports |
| [model-floor-stripped-brief.md](docs/model-floor-stripped-brief.md) | On opus, a stripped-down worker brief against the current one: quality, cost and the protocol habits (FreeHand's thesis) |

There is no committed list of `b7e-*` tools, because every new tool would have to append
to it; `b7e-readme` and `b7e-which` read `docs/b7e/` instead.

`node scripts/flowchart.mjs` writes `docs/flowchart.html`,
and `/flow` in the app draws the same map live. It includes a bead's whole life with every
gate and every place you are asked, built from the settings rather than drawn by hand, so
switching on `autoShip` takes the Ship tap out of the picture. A workspace that declares its
own departments and approval pipeline gets them drawn too —
[the map](docs/agents.md#the-map--which-steps-are-code-and-which-are-an-agent).

Four notes sit alongside them: a [UX review](docs/ux-review.md), the
[IDE websocket spike](docs/ide-websocket-spike.md), the
[Temporal merge-queue spike](docs/temporal-merge-queue-spike.md) and the
[Open Agent Spec mapping spike](docs/agentspec-spike.md). Wireframes are in
[`design/`](design/); service-worker cache notes are in [`docs/sw-cache/`](docs/sw-cache/).
