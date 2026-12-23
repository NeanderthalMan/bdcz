#!/usr/bin/env bash
#
# Install beadcause as a background service: a launchd agent on macOS, a systemd user unit on Linux.
#
#   npm run install-service
#   npm run install-service -- --non-interactive    # ask nothing; keep the answers on file
#   npm run install-service -- --no-deps            # install nothing with brew; only check
#   npm run install-service -- --phone              # reach it from a phone, over Tailscale
#
# Everything machine-specific is discovered here rather than committed: the plist is
# generated with *this* user's home, node binary and checkout path. A checked-in
# plist cannot work on a second machine — node alone moves between
# /opt/homebrew/bin, /usr/local/bin and a dozen nvm paths.
#
set -euo pipefail

# The PATH this installer was started with, before any step below adds to it (the bd
# download prepends ~/.local/bin). The "commands on PATH" step judges against this one,
# since it is what the user's next shell will have (bc-36muh).
BEADCAUSE_USER_PATH="${BEADCAUSE_USER_PATH:-$PATH}"
export BEADCAUSE_USER_PATH

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LABEL="n12n.beadcause"
USER_ID="$(id -u)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
# A second agent, opt-in, that opens the advocate console in a browser window at
# login. Separate from the daemon on purpose: the daemon must come up headless and
# stay up, whereas this fires once, opens a window and exits.
MONITOR_LABEL="$LABEL.monitor"
MONITOR_PLIST="$HOME/Library/LaunchAgents/$MONITOR_LABEL.plist"
# A third, on by default, is the menu bar icon — scripts/tray.sh owns it (bc-rme1a).
LOG="$HOME/Library/Logs/beadcause.log"
# Which service manager installs it: launchd on macOS, a systemd *user* unit on Linux
# (bc-obucr.3). BEADCAUSE_SERVICE_MANAGER overrides the platform — it is how
# test/install.mjs runs the systemd half on a Mac — and lib/service.js reads the same
# variable, so the daemon and its installer can never disagree about which one it is.
SERVICE_MANAGER="${BEADCAUSE_SERVICE_MANAGER:-}"
if [ -z "$SERVICE_MANAGER" ]; then
  case "$(uname -s)" in Linux) SERVICE_MANAGER=systemd ;; *) SERVICE_MANAGER=launchd ;; esac
fi
UNIT_NAME="beadcause.service"
UNIT_FILE="$HOME/.config/systemd/user/$UNIT_NAME"
if [ "$SERVICE_MANAGER" = systemd ]; then
  LOG="${XDG_STATE_HOME:-$HOME/.local/state}/beadcause/beadcause.log"
  RESTART_HINT="systemctl --user restart $UNIT_NAME"
else
  RESTART_HINT="launchctl kickstart -k gui/$USER_ID/$LABEL"
fi
LEGACY_LABELS=("com.neo.beadcause" "com.beadcause" "n8l.beadcause" "m4m.beadcause")

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33m warn\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31merror\033[0m %s\n' "$*" >&2; exit 1; }

# Scratch space for the plist being replaced and for the bootstrap probe below.
# Removed however this exits, including the die()s.
WORK="$(mktemp -d "${TMPDIR:-/tmp}/beadcause-install.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# -------------------------------------------------------------------- arguments

usage() {
  cat <<USAGE
Install beadcause as a launchd agent (macOS) or a systemd user unit (Linux).

  npm run install-service                        show the defaults, then simple or customized
  npm run install-service -- --simple            take every default, ask nothing
  npm run install-service -- --non-interactive   ask nothing, keep the answers on file
  bash scripts/install.sh --non-interactive

  -n, --non-interactive  do not run scripts/configure.js. What is already in
                         ~/.config/beadcause/config.json is printed and left alone;
                         change it later with 'npm run configure' in a terminal.
                         With --phone, Tailscale is not installed either: its
                         installer asks for an admin password.
      --simple           take every setting's default without asking — the same as
                         choosing "simple installation" at the setup screen. On a
                         re-run the defaults are what is configured, so it keeps them.
      --interactive      ask even when the environment looks unattended.
      --phone            turn on phone support: install Tailscale if it is missing,
                         listen on this Mac's tailnet address as well as 127.0.0.1,
                         and print the pairing QR. Without it beadcause answers on
                         this Mac only — run this again with --phone any time.
      --no-deps          install nothing. Node, bd, gh, jq, iTerm2 (tmux on Linux),
                         Claude Code (and Tailscale, with --phone) are still checked
                         for and what is missing is named, but brew and apt are never run.
      --no-statusline    do not add beadcause to the Claude Code status line. Without
                         this it is added only when no status line is set (or the set one
                         only hands off to beadcause's); one of your own is never replaced
                         (the line to embed it is printed instead). The idle-timer
                         hooks (scripts/statusline-idle.sh on Stop/UserPromptSubmit)
                         are wired either way: they only touch a stamp file in $TMPDIR,
                         and they feed scripts/statusline.sh wherever it is embedded.
      --no-tray          no menu bar icon (macOS), and remember that: the daemon installs
                         the icon by itself when it finds none, and this stops it. Without
                         it the icon is built with swiftc and started at every login.
      --tray             turn the menu bar icon back on after a --no-tray.
      --no-claude-tmux   (Linux) leave the shell's `claude` alone, and take the wrapper
                         out if an earlier install put it in. By default an interactive
                         `claude` typed in a plain shell runs in a window of the workspace's
                         tmux session, so it shows in the menu bar icon's Live sessions and
                         survives a dropped ssh (scripts/claude-tmux.sh).
  -h, --help             this.

SKIP_CONFIGURE=1 in the environment means the same as --non-interactive, and an
agent or CI environment (CLAUDECODE, AI_AGENT, CI) implies it — see the note where
UNATTENDED_WHY is decided for why an agent session must not be asked questions.
BEADCAUSE_NO_DEPS=1 means the same as --no-deps, BEADCAUSE_PHONE=1 as --phone, and
BEADCAUSE_NO_TRAY=1 as --no-tray.
USAGE
}

NON_INTERACTIVE=0
FORCE_INTERACTIVE=0
SIMPLE=0
INSTALL_DEPS=1
[ -z "${BEADCAUSE_NO_DEPS:-}" ] || INSTALL_DEPS=0
PHONE=0
[ -z "${BEADCAUSE_PHONE:-}" ] || PHONE=1
STATUSLINE=1
[ -z "${BEADCAUSE_NO_STATUSLINE:-}" ] || STATUSLINE=0
# 1 = the default (whatever config.json says), on = --tray, 0 = --no-tray.
TRAY=1
[ -z "${BEADCAUSE_NO_TRAY:-}" ] || TRAY=0
# Linux only: wrap the shell's `claude` so an interactive one always runs inside tmux
# (scripts/claude-tmux.sh, bc-60iyf). 0 = --no-claude-tmux, which also takes it out again.
CLAUDE_TMUX=1
[ -z "${BEADCAUSE_NO_CLAUDE_TMUX:-}" ] || CLAUDE_TMUX=0
while [ $# -gt 0 ]; do
  case "$1" in
    -n|--non-interactive) NON_INTERACTIVE=1 ;;
    --interactive)        FORCE_INTERACTIVE=1 ;;
    --simple|--defaults)  SIMPLE=1 ;;
    --no-deps)            INSTALL_DEPS=0 ;;
    --phone)              PHONE=1 ;;
    --no-statusline)      STATUSLINE=0 ;;
    --no-tray)            TRAY=0 ;;
    --tray)               TRAY=on ;;
    --no-claude-tmux)     CLAUDE_TMUX=0 ;;
    -h|--help)            usage; exit 0 ;;
    *)                    usage >&2; die "unknown option: $1" ;;
  esac
  shift
done

# Is anybody there to answer? Two steps need to know: the setup questions, and — with
# --phone — Tailscale's installer, a .pkg that asks for an admin password: the same hang.
#
# The questions are read from /dev/tty, because `npm run` pipes stdin. But /dev/tty is
# *the controlling terminal*, which is not the same thing as a human who is paying
# attention. In an agent session it belongs to the agent: the questions are asked of
# nobody, no prompt is visible anywhere, and the install hangs on the first one for as
# long as you let it. The escape people reached for — drop the controlling terminal
# (setsid) so /dev/tty fails and the step warns and carries on — also leaves the GUI
# session, and `launchctl bootstrap gui/<uid>` then fails *after* the bootout, leaving
# the daemon unloaded. Two workarounds cancelling each other out.
#
# So say it in a flag instead, and recognise the obvious cases without being asked.
UNATTENDED_WHY=""
if [ "$NON_INTERACTIVE" = 1 ]; then
  UNATTENDED_WHY="--non-interactive"
elif [ -n "${SKIP_CONFIGURE:-}" ]; then
  UNATTENDED_WHY="SKIP_CONFIGURE=$SKIP_CONFIGURE"
elif [ -n "${CLAUDECODE:-}" ] || [ -n "${AI_AGENT:-}" ]; then
  UNATTENDED_WHY="this is an agent session, and nobody would see the questions"
elif [ -n "${CI:-}" ]; then
  UNATTENDED_WHY="CI=$CI"
fi
if [ "$FORCE_INTERACTIVE" = 1 ]; then UNATTENDED_WHY=""; fi

# ---------------------------------------------------------------- prerequisites

case "$(uname -s)" in
  Darwin|Linux) ;;
  *) die "this installer supports macOS (launchd) and Linux (a systemd user unit) only." ;;
esac

# Everything below that Homebrew can install is installed when it is missing, rather than
# only complained about: a second engineer's Mac should get from `git clone` to a running
# service without a list to work through first. What is already there is left alone —
# never upgraded, except a bd too old for beadcause, or a Homebrew node too old to run it.
#
# Homebrew itself is not installed here. Its installer wants sudo and a person at the
# keyboard, and piping a remote script into bash is not a thing to do on somebody's
# behalf. Without it every check below still runs and names what to install by hand.
#
# brew is looked for off PATH too, because the shell that has just installed Homebrew has
# not yet read the profile line that puts it there. BEADCAUSE_BREW_SEARCH replaces those
# places, and test/install.mjs sets it empty so that a test run can never reach the real
# Homebrew on the Mac it runs on.
BD_MIN="1.2.1"
BREW=""
# On Linux the package manager is apt (bc-obucr.4), keyed off the service manager so the
# test suite can run this half on a Mac. Everything above about Homebrew is the macOS half;
# the Linux half is the apt_* functions below, in the same never-fatal style.
APT=""
if [ "$INSTALL_DEPS" = 1 ] && [ "$SERVICE_MANAGER" = systemd ]; then
  APT="$(command -v apt-get || true)"
  if [ -z "$APT" ]; then
    warn "apt-get not found, so nothing missing can be installed for you (this installer's Linux path is for Debian and Ubuntu)."
  fi
fi
if [ "$INSTALL_DEPS" = 1 ] && [ "$SERVICE_MANAGER" != systemd ]; then
  BREW="$(command -v brew || true)"
  if [ -z "$BREW" ]; then
    for candidate in ${BEADCAUSE_BREW_SEARCH-/opt/homebrew/bin/brew /usr/local/bin/brew}; do
      if [ -x "$candidate" ]; then BREW="$candidate"; break; fi
    done
    if [ -n "$BREW" ]; then PATH="$(dirname "$BREW"):$PATH"; export PATH; fi
  fi
  if [ -z "$BREW" ]; then
    warn "Homebrew not found (https://brew.sh), so nothing missing can be installed for you."
  fi
fi

# brew_get <what> <brew arguments…> — install one thing and say so. Never fatal on its
# own: whatever is still missing afterwards is for the check that called it to judge.
brew_get() {
  local what="$1"
  shift
  if [ -z "$BREW" ]; then return 1; fi
  say "installing $what — brew $*"
  if NONINTERACTIVE=1 "$BREW" "$@"; then return 0; fi
  warn "brew $* failed."
  return 1
}

# apt_get <what> <packages…> — install packages with apt, say so, never fatal. apt needs root:
# run as root directly, else through sudo -n, which never prompts — an unattended install
# must fail with the command to run, not sit on a password prompt.
apt_get() {
  local what="$1"
  shift
  if [ -z "$APT" ]; then return 1; fi
  local -a sudo=()
  if [ "$(id -u)" != 0 ]; then
    if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
      sudo=(sudo -n)
    else
      warn "installing $what needs root, and sudo would ask for a password — run: sudo apt-get install -y $*"
      return 1
    fi
  fi
  say "installing $what — apt-get install -y $*"
  if "${sudo[@]}" env DEBIAN_FRONTEND=noninteractive "$APT" install -y "$@"; then return 0; fi
  warn "apt-get install -y $* failed."
  return 1
}

# The major version apt would install for nodejs, empty when apt has none. Ubuntu 24.04's
# own is 18, which is too old; NodeSource's repo, if the machine has it, is newer.
apt_node_major() {
  command -v apt-cache >/dev/null 2>&1 || return 0
  apt-cache policy nodejs 2>/dev/null | sed -n 's/^ *Candidate: *\([0-9][0-9]*\)\..*/\1/p' | sed -n 1p
}

# bd on Linux: the release tarball from github.com/gastownhall/beads, checksum-verified,
# into ~/.local/bin (which the unit's PATH covers). Not a remote script piped into bash.
# BEADCAUSE_BD_RELEASE_API replaces the releases endpoint.
bd_release_get() {
  local arch tag asset base tmp want got
  case "$(uname -m)" in
    x86_64|amd64) arch=amd64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) warn "no beads release for $(uname -m)."; return 1 ;;
  esac
  command -v curl >/dev/null 2>&1 || { warn "curl not found, so bd cannot be downloaded — sudo apt-get install -y curl"; return 1; }
  tag="$(curl -fsS "${BEADCAUSE_BD_RELEASE_API:-https://api.github.com/repos/gastownhall/beads/releases/latest}" 2>/dev/null | sed -n 's/.*"tag_name": *"v\{0,1\}\([^"]*\)".*/\1/p' | sed -n 1p)"
  if [ -z "$tag" ]; then warn "could not read the latest beads release from GitHub."; return 1; fi
  asset="beads_${tag}_linux_${arch}.tar.gz"
  base="https://github.com/gastownhall/beads/releases/download/v${tag}"
  tmp="$(mktemp -d)"
  say "installing beads (bd) — $asset into $HOME/.local/bin"
  if curl -fsSL -o "$tmp/$asset" "$base/$asset" && curl -fsSL -o "$tmp/checksums.txt" "$base/checksums.txt"; then
    want="$(awk -v a="$asset" '$2==a{print $1}' "$tmp/checksums.txt")"
    got="$( (sha256sum "$tmp/$asset" 2>/dev/null || shasum -a 256 "$tmp/$asset" 2>/dev/null) | awk '{print $1}')"
    if [ -z "$want" ] || [ "$want" != "$got" ]; then
      warn "checksum of $asset does not match checksums.txt — not installed."
      rm -rf "$tmp"
      return 1
    fi
    if tar -xzf "$tmp/$asset" -C "$tmp" bd && mkdir -p "$HOME/.local/bin" && install -m 755 "$tmp/bd" "$HOME/.local/bin/bd"; then
      PATH="$HOME/.local/bin:$PATH"; export PATH
      rm -rf "$tmp"
      return 0
    fi
  fi
  rm -rf "$tmp"
  warn "downloading beads from $base failed."
  return 1
}

# version_lt A B — is the x.y.z A older than B.
version_lt() {
  local IFS=.
  local -a a=($1) b=($2)
  local i
  for i in 0 1 2; do
    if [ "${a[i]:-0}" -lt "${b[i]:-0}" ]; then return 0; fi
    if [ "${a[i]:-0}" -gt "${b[i]:-0}" ]; then return 1; fi
  done
  return 1
}

# An app bundle in either Applications folder. BEADCAUSE_APP_DIRS replaces the two, for the
# same reason BEADCAUSE_BREW_SEARCH exists.
have_app() {
  local dir
  for dir in ${BEADCAUSE_APP_DIRS-/Applications $HOME/Applications}; do
    if [ -d "$dir/$1" ]; then return 0; fi
  done
  return 1
}

# Looked for where lib/config.js's tailscaleBin() looks, not on PATH: the daemon runs under
# launchd or systemd and finds it by absolute path, so a tailscale on this shell's PATH alone is one
# the service would never see. BEADCAUSE_TAILSCALE overrides it there and so here.
# Keep this list identical to TAILSCALE_CANDIDATES. BEADCAUSE_TAILSCALE_ROOT prefixes each
# path (test seam only), so a test can put a binary at <root>/usr/bin/tailscale.
have_tailscale() {
  if [ -n "${BEADCAUSE_TAILSCALE:-}" ]; then
    if [ -e "$BEADCAUSE_TAILSCALE" ]; then return 0; fi
    return 1
  fi
  local bin
  for bin in /usr/local/bin/tailscale /opt/homebrew/bin/tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale /usr/bin/tailscale; do
    if [ -e "${BEADCAUSE_TAILSCALE_ROOT:-}$bin" ]; then return 0; fi
  done
  return 1
}

# Node from apt only when apt's own is 20+; otherwise say where a new one comes from.
apt_node() {
  local major
  major="$(apt_node_major || true)"
  if [ "${major:-0}" -ge 20 ]; then
    apt_get "Node" nodejs npm || true
  else
    warn "apt's nodejs is ${major:-absent} and beadcause needs 20+. Add NodeSource (https://github.com/nodesource/distributions) or use nvm, then re-run."
  fi
}
if ! command -v node >/dev/null 2>&1; then
  if [ -n "$APT" ]; then apt_node; else brew_get "Node" install node || true; fi
fi
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  if [ "$SERVICE_MANAGER" = systemd ]; then die "node not found. Install Node 20+ (NodeSource or nvm; Ubuntu's own is too old) and re-run."; fi
  die "node not found. Install Node 20+ (brew install node) and re-run."
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ] && [ -n "$APT" ] && [ "$NODE" = /usr/bin/node ]; then
  apt_node
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
fi
# Upgraded only when it is Homebrew's own node. One from nvm or asdf is somebody's choice,
# and a second node installed beside it would lose to it on PATH anyway.
if [ "$NODE_MAJOR" -lt 20 ] && [ -n "$BREW" ] && [ "$NODE" = "$(dirname "$BREW")/node" ]; then
  brew_get "a newer Node (this one is $NODE_MAJOR)" upgrade node || true
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
fi
[ "$NODE_MAJOR" -ge 20 ] || die "node $NODE_MAJOR is too old; beadcause needs 20+."

# launchd starts with a bare PATH, so `bd` has to be found by absolute path or live
# somewhere the plist's PATH covers. Fail now rather than at the first poll.
if ! command -v bd >/dev/null 2>&1; then
  if [ "$INSTALL_DEPS" = 1 ] && [ "$SERVICE_MANAGER" = systemd ]; then bd_release_get || true; else brew_get "beads (bd)" install beads || true; fi
fi
BD="$(command -v bd || true)"
if [ -z "$BD" ]; then
  if [ "$SERVICE_MANAGER" = systemd ]; then die "the beads CLI (bd) is not on your PATH. Install it first (a release from github.com/gastownhall/beads/releases into ~/.local/bin) — beadcause is a front-end for it."; fi
  die "the beads CLI (bd) is not on your PATH. Install it first (brew install beads) — beadcause is a front-end for it."
fi

# 1.2.1 is where cross-type blocking dependencies arrived. A version that cannot be read
# is left alone rather than upgraded on a guess.
BD_VERSION="$(bd --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | sed -n 1p || true)"
if [ -n "$BD_VERSION" ] && version_lt "$BD_VERSION" "$BD_MIN"; then
  if [ "$SERVICE_MANAGER" = systemd ]; then
    if [ "$INSTALL_DEPS" = 1 ] && bd_release_get; then :; else
      warn "bd $BD_VERSION is older than $BD_MIN, which beadcause needs — install a newer release from github.com/gastownhall/beads/releases."
    fi
  else
    brew_get "a newer beads (bd $BD_VERSION is older than $BD_MIN)" upgrade beads || \
      warn "bd $BD_VERSION is older than $BD_MIN, which beadcause needs — brew upgrade beads."
  fi
fi

# The rest are not needed for the service to come up, so each one missing is a warning.
# Each is here because something runs it (lib/suppliers.js keeps that list): gh opens and
# reads pull requests, jq is how scripts/claim-guard.sh reads a hook payload, iTerm2 is
# the terminal every agent window opens in, and every agent is a `claude` subprocess.
if [ "$SERVICE_MANAGER" = systemd ]; then
  # Linux: no iTerm2. Agent windows are tmux panes (lib/termbackend-tmux.js), so tmux is
  # required here; git and curl are what the scripts run, expect is the pty relay's.
  for tool in gh jq tmux git curl expect; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      apt_get "$tool" "$tool" || warn "$tool not found — sudo apt-get install -y $tool"
    fi
  done

  # zsh, by its absolute path: every agent window, dispatch and console command is
  # `/bin/zsh -lic …` (lib/session.js, dispatch.js, console.js, …). A Mac always has it; a
  # stock Ubuntu server does not, and without it no session can open at all — found on the
  # first real box (bc-obucr.9), where every launch was `spawn /bin/zsh ENOENT`.
  # BEADCAUSE_ZSH exists so test/install.mjs can pose "missing" on a Mac.
  ZSH_BIN="${BEADCAUSE_ZSH:-/bin/zsh}"
  if [ ! -x "$ZSH_BIN" ]; then
    apt_get "zsh" zsh || true
    [ -x "$ZSH_BIN" ] || warn "$ZSH_BIN not found, and every agent session is started through it — sudo apt-get install -y zsh"
  fi
  # Debian's zsh runs zsh-newuser-install — a full-screen menu waiting for a key — in any
  # interactive zsh whose user has no startup file. The launches are interactive (-lic), so
  # on a fresh box that menu, not the agent, is what an agent's tab would show. One comment
  # line is what the menu's own "(0) create ~/.zshrc containing just a comment" writes.
  ZDOT="${ZDOTDIR:-$HOME}"
  if [ -x "$ZSH_BIN" ] && [ ! -e "$ZDOT/.zshenv" ] && [ ! -e "$ZDOT/.zprofile" ] && [ ! -e "$ZDOT/.zshrc" ] && [ ! -e "$ZDOT/.zlogin" ]; then
    printf '# Created by beadcause install.sh so zsh-newuser-install never opens in an agent window.\n' > "$ZDOT/.zshrc"
    say "wrote $ZDOT/.zshrc (one comment) — with no zsh startup file, zsh's new-user menu would open in every agent window"
  fi
else
  for tool in gh jq; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      brew_get "$tool" install "$tool" || warn "$tool not found — brew install $tool"
    fi
  done

  if ! have_app iTerm.app; then
    brew_get "iTerm2" install --cask iterm2 || \
      warn "iTerm2 not found, and agent windows open in it — brew install --cask iterm2"
  fi
fi

if ! command -v claude >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/claude" ]; then
  if [ "$SERVICE_MANAGER" = systemd ]; then
    # No cask on Linux: Claude Code's npm package, into ~/.local so no root is needed.
    if [ "$INSTALL_DEPS" = 1 ] && command -v npm >/dev/null 2>&1 && npm install -g --prefix "$HOME/.local" @anthropic-ai/claude-code; then
      say "run \`claude\` once in a terminal to sign it in."
    else
      warn "claude not found, so no agent can run — npm install -g --prefix ~/.local @anthropic-ai/claude-code"
    fi
  elif brew_get "Claude Code" install --cask claude-code; then
    say "run \`claude\` once in a terminal to sign it in."
  else
    warn "claude not found, so no agent can run — brew install --cask claude-code"
  fi
fi

# Tailscale only with --phone. Everything but the phone works on loopback, and a first
# install should not stop for an admin password over a feature nobody has asked for yet.
if [ "$PHONE" = 1 ] && ! have_tailscale && [ "$SERVICE_MANAGER" = systemd ]; then
  # tailscale.com's installer is a script to pipe into bash, which this one will not do.
  warn "Tailscale not found, so a phone cannot reach this machine — see https://tailscale.com/download/linux"
elif [ "$PHONE" = 1 ] && ! have_tailscale; then
  if [ -n "$BREW" ] && [ -n "$UNATTENDED_WHY" ]; then
    warn "Tailscale not found, and not installed now: its installer asks for an admin password"
    warn "and nobody is here to type one ($UNATTENDED_WHY). From a terminal:"
    warn "  brew install --cask tailscale-app"
  elif brew_get "Tailscale" install --cask tailscale-app; then
    say "Tailscale installed — open it and sign in, here and on the phone, as the same user."
  else
    warn "Tailscale not found, so a phone cannot reach this Mac — brew install --cask tailscale-app"
  fi
fi

# Said as a warning rather than a failure, because the tracker step below may be about to
# create one — a second engineer's Mac has no ~/beads at all, and on that machine this is
# a note about what is coming rather than a problem with the install.
#
# `~/beads` is only the *default* root: an install can serve any directory named in
# `workspaceRoots`, including a repo whose own `.beads` makes the repo the workspace. So a
# config that already names roots is not warned at — it has answered this question — and
# the warning that is left says the setting's name rather than only the default path.
CONFIGURED_ROOTS=""
if [ -f "$HOME/.config/beadcause/config.json" ]; then
  CONFIGURED_ROOTS="$(node -e 'try{const c=require(process.argv[1]);process.stdout.write((c.workspaceRoots||[]).join(" "))}catch{}' \
    "$HOME/.config/beadcause/config.json" 2>/dev/null || true)"
fi
if [ ! -d "$HOME/beads" ] && [ -z "$CONFIGURED_ROOTS" ]; then
  if [ -f "$ROOT/team.json" ]; then
    say "no ~/beads yet — the team's tracker is named in team.json and comes next"
  else
    warn "no ~/beads directory: beadcause serves every <root>/*/.beads workspace under the"
    warn "roots in workspaceRoots, which defaults to ~/beads alone, and will find none."
    warn "make one (bd init in ~/beads/<name>); or, if your tracker lives inside the repo it"
    warn "tracks, name that repo when \`npm run configure\` asks where workspaces live; or name"
    warn "the team's tracker in team.json — see \"Onboarding a second engineer\" in the README."
  fi
fi

# ------------------------------------------------------------------- dependencies

say "installing dependencies"
( cd "$ROOT" && npm install --silent )

# ------------------------------------------------------------- the team's tracker

# Before the questions, deliberately: a second engineer's Mac has no workspace at all, so
# `discoverWorkspaces()` finds nothing, `configure.js` prints "No beads workspaces found"
# and exits, and the daemon comes up serving an empty inbox with nothing wrong with it.
# This is what puts the tracker there — from `team.json`, which is committed so that six
# engineers get one answer rather than six — and it needs node_modules, so it runs after
# the install above and not with the other prerequisites.
#
# With no team.json it prints one line and does nothing, which is every solo install.
#
# The exit code is read rather than ignored, and 1 is fatal. `1` means a *decision* is
# needed — most often a private tracker sitting where the team's goes, which `bd bootstrap`
# will not clone over, so the first sync would ask Dolt to merge two unrelated histories
# and conflict on every tick from then on. Better to stop here, where nothing has been
# booted out and the running service is untouched, than to hand somebody that. `2` is a
# step that failed and may work next time — no network, ssh locked — and the daemon's own
# sync banner keeps saying so, so the install carries on.
# Interactive only when the setup questions would be (UNATTENDED_WHY, near the top): a
# tracker that lives inside a checkout is asked where that clone is on this Mac, because
# team.json cannot know. Read from /dev/tty for the same reason configure.js is — `npm run`
# pipes stdin — and with no terminal to read, it asks nothing rather than waiting.
ONBOARD_ARGS=(--yes)
ONBOARD_IN=/dev/tty
if [ -n "$UNATTENDED_WHY" ] || ! { : < /dev/tty; } 2>/dev/null; then
  ONBOARD_ARGS+=(--non-interactive)
  ONBOARD_IN=/dev/null
fi
ONBOARD_RC=0
( cd "$ROOT" && node scripts/onboard.mjs "${ONBOARD_ARGS[@]}" < "$ONBOARD_IN" ) || ONBOARD_RC=$?
if [ "$ONBOARD_RC" = 1 ]; then
  warn "the service was left exactly as it was; nothing has been loaded or unloaded."
  die "the team's tracker needs a decision first — see above, then re-run this."
elif [ "$ONBOARD_RC" != 0 ]; then
  warn "the team's tracker is not set up yet (npm run onboard, exit $ONBOARD_RC) — carrying on."
fi

# ------------------------------------------------------------------- configure

# Writes ~/.config/beadcause/config.json on first run, then asks the few things that
# cannot be guessed. Fed from /dev/tty rather than stdin because `npm run` pipes stdin,
# and an installer that silently skipped its own questions was the original bug. Not
# asked at all when nobody is there — see where UNATTENDED_WHY is decided, near the top.
if [ "$SIMPLE" = 1 ]; then
  # bc-p2z77: needs no terminal — configure.js --simple answers every question with its
  # default — so it is honoured even where the questions themselves would not be asked.
  ( cd "$ROOT" && node scripts/configure.js --simple < /dev/null ) || \
    warn "could not write the default configuration — run 'npm run configure' later."
elif [ -n "$UNATTENDED_WHY" ]; then
  say "not asking the setup questions ($UNATTENDED_WHY)"
  # Fed /dev/null deliberately: with no TTY configure.js prints what is currently
  # configured and changes nothing, which is the useful half of it when nobody can
  # answer. Everything below reads the same config either way.
  ( cd "$ROOT" && node scripts/configure.js < /dev/null ) || \
    warn "could not read the current configuration — carrying on with the defaults."
else
  ( cd "$ROOT" && node scripts/configure.js < /dev/tty ) || \
    warn "configuration skipped — run 'npm run configure' later to set it up."
fi

# -------------------------------------------------------------------- dolt engine

# After the questions, deliberately: the default policy is "the workspaces that have an
# advocate", and which those are is the answer configure.js has just written. Running it
# before would put nothing on a server on a first install and everything right on the
# second, which is the kind of difference nobody ever tracks down.
#
# Never fatal. Exit 1 is a workspace it refused to touch — almost always an in-repo
# tracker whose metadata.json is committed, where pinning an absolute path would break
# every other clone — and exit 2 is a flip that did not take and was rolled back. In both
# cases the machine is left working, on the engine it was already on, so the install
# carries on and says what happened. See lib/doltmode.js.
DOLT_RC=0
( cd "$ROOT" && node scripts/doltmode.mjs ) || DOLT_RC=$?
if [ "$DOLT_RC" = 1 ]; then
  warn "a workspace was left on the embedded engine — see above. 'npm run dolt-mode' re-runs this."
elif [ "$DOLT_RC" != 0 ]; then
  warn "the Dolt engine step did not finish (npm run dolt-mode, exit $DOLT_RC) — carrying on."
fi

# --------------------------------------------------- Claude Code allow rules for bd

# The sessions beadcause opens run `bd create`, `bd update` and `bd comments add` with
# nobody at the screen, and each one stopped on a permission prompt (bc-eg9tj). This
# merges allow rules for those into the user-scope Claude Code settings — appending to
# permissions.allow and touching nothing else, through symlinks rather than over them.
# `bd delete`, `bd jira`, `bd dolt push` and `bd init` are left gated on purpose; see
# lib/claudeperms.js. Asks nothing, adds nothing on a re-run, and never fatal: a prompt is
# an annoyance, not an outage. uninstall.sh takes back exactly what this added.
PERMS_RC=0
( cd "$ROOT" && node scripts/claude-permissions.mjs ) || PERMS_RC=$?
if [ "$PERMS_RC" != 0 ]; then
  warn "Claude Code allow rules for bd were not all written (exit $PERMS_RC) — carrying on."
fi

# -------------------------------------------------- Claude Code hooks (bc-ip8t0.24)

# scripts/claim-guard.sh is the only writer of the file-claim register (lib/claims.js):
# without it no edit is claimed and no session is told a file is taken, and because it
# fails open nothing else notices — studio ran its workers for twelve days that way. So
# it is wired here, with scripts/bash-guard.sh beside it, on macOS and Linux alike —
# and the worktree guard, branch release, bd-create claim nudge and bd prime (bc-tnd4y.1).
# Idempotent, every other key kept, a hook of your own never touched; lib/claudehooks.js
# has the rules. Never fatal: the Work page says so when the hook is missing.
HOOKS_RC=0
( cd "$ROOT" && node scripts/claude-hooks.mjs ) || HOOKS_RC=$?
if [ "$HOOKS_RC" != 0 ]; then
  warn "the Claude Code hooks were not all wired (exit $HOOKS_RC) — carrying on; the Work page will say so."
fi

# ------------------------------------------------------- Claude Code skills (bc-eszkl)

# /bdcz (file a bead from any session) and /handoff live in skills/ in this checkout.
# Each is linked into the Claude Code skills folder, so a `git pull` updates them. A
# skill of your own with the same name is never replaced; it is reported, and
# `node scripts/claude-skills.mjs --replace` moves it aside. Never fatal.
SKILLS_RC=0
( cd "$ROOT" && node scripts/claude-skills.mjs ) || SKILLS_RC=$?
if [ "$SKILLS_RC" != 0 ]; then
  warn "not every Claude Code skill was linked (exit $SKILLS_RC) — carrying on."
fi

# ------------------------------------------- session scripts in ~/.claude (bc-tnd4y.2)

# rename-session.sh and session-title.sh live in scripts/ and are linked to
# ~/.claude/<name> (and $CLAUDE_CONFIG_DIR/<name>), the path every session, skill and doc
# calls them by; a `git pull` updates them. --replace because a real file there is the
# hand-made copy this replaces: it is moved into ~/.config/beadcause/replaced-scripts,
# never deleted. A link to something else is left alone and reported. Never fatal.
SCRIPTS_RC=0
( cd "$ROOT" && node scripts/claude-scripts.mjs --replace ) || SCRIPTS_RC=$?
if [ "$SCRIPTS_RC" != 0 ]; then
  warn "not every session script was linked into ~/.claude (exit $SCRIPTS_RC) — carrying on."
fi

# ------------------------------------------- workflow rules in CLAUDE.md (bc-tnd4y.3)

# The rules every session here follows — worktrees, rename every turn, claim what you
# create — ship as claude/beadcause-rules.md. One marked `@`-import of it is appended to
# ~/.claude/CLAUDE.md (and $CLAUDE_CONFIG_DIR's), creating the file if there is none;
# nothing else in it is ever touched, and a `git pull` updates the rules. Never fatal.
CLAUDEMD_RC=0
( cd "$ROOT" && node scripts/claude-md.mjs ) || CLAUDEMD_RC=$?
if [ "$CLAUDEMD_RC" != 0 ]; then
  warn "beadcause's workflow rules were not imported into every CLAUDE.md (exit $CLAUDEMD_RC) — carrying on."
fi

# ------------------------------------------------------ commands on PATH (bc-rqxn7)

# beadcause-merge, beadcause-file, b7e-gate and every other package.json "bin" entry get a
# small shim in ~/.local/bin, on macOS and Linux alike, so a skill that calls one works from
# any directory. Each shim is marked as beadcause's; a file of your own with the same name is
# never replaced. When ~/.local/bin is not already on PATH, a marked block adds it in
# ~/.zshrc / ~/.bashrc. uninstall.sh removes exactly what this wrote. Never fatal.
BINSHIMS_RC=0
( cd "$ROOT" && node scripts/bin-shims.mjs ) || BINSHIMS_RC=$?
if [ "$BINSHIMS_RC" != 0 ]; then
  warn "not every beadcause command was put on PATH (exit $BINSHIMS_RC) — carrying on."
fi

# ----------------------------------------------------------------- phone support

# Off unless asked for: without it beadcause answers on 127.0.0.1 alone, which is all a
# first install needs. The phone is a second step, taken with --phone once Tailscale is
# installed and signed in.
#
# It writes the address as well as installing Tailscale, because `host` is filled in once,
# when config.json is first written. A Mac set up without Tailscale keeps 127.0.0.1 on
# disk, and installing Tailscale afterwards changes nothing the daemon reads. The base URL
# follows by itself: the router reconciles a generated one every time it starts.
if [ "$PHONE" = 1 ]; then
  PHONE_RESULT="$(cd "$ROOT" && node -e '/* phone-host */
    import("./lib/config.js").then((m) => {
      const ip = m.tailscaleIp();
      if (!ip) return process.stdout.write("noip");
      const cfg = m.loadConfig();
      if (cfg.host === ip) return process.stdout.write("same " + ip);
      cfg.host = ip;
      m.saveConfig(cfg);
      process.stdout.write("set " + ip);
    }).catch((e) => process.stdout.write("error " + e.message));
  ' 2>/dev/null || echo error)"
  case "$PHONE_RESULT" in
    set\ *|same\ *) say "phone support on — listening on ${PHONE_RESULT#* } as well as 127.0.0.1" ;;
    noip)           warn "phone support needs Tailscale up: open Tailscale, sign in, then re-run with --phone." ;;
    *)              warn "could not set the tailnet address ($PHONE_RESULT) — carrying on, on 127.0.0.1 only." ;;
  esac
fi

# ------------------------------------------------------------ migrate old install

# Labels this service has been known by. Leaving an old one loaded would leave two
# daemons fighting over port 4318 — the loser exits, but which one loses is a race.
# Each one's opt-in monitor agent goes too: left loaded, it opens a second window at
# every login beside the one the new label's monitor opens.
#
# launchd only: every one of those labels predates the systemd unit, so a Linux box has
# none of them to remove.
LEGACY_AGENTS=()
if [ "$SERVICE_MANAGER" = launchd ]; then
  for legacy in "${LEGACY_LABELS[@]}"; do LEGACY_AGENTS+=("$legacy.monitor" "$legacy"); done
fi
for legacy in ${LEGACY_AGENTS[@]+"${LEGACY_AGENTS[@]}"}; do
  legacy_plist="$HOME/Library/LaunchAgents/$legacy.plist"
  # Here-string, not a pipe: `set -o pipefail` above turns `… | grep -q` into a trap.
  # grep exits at its first match, the writer takes SIGPIPE while it is still writing,
  # and the pipeline reports 141 — so a match reads as "not found". `-F` because a label
  # is a literal and its dots are not wildcards.
  if grep -qF -- "$legacy" <<<"$(launchctl list 2>/dev/null)" || [ -f "$legacy_plist" ]; then
    say "removing the previous $legacy service (now $LABEL)"
    launchctl bootout "gui/$USER_ID/$legacy" 2>/dev/null || true
    rm -f "$legacy_plist"
  fi
done

# ------------------------------------------------------------------ monitor flag

# Asked by configure.js. Read after it runs so the answer takes effect immediately.
MONITOR_ENABLED="$(cd "$ROOT" && node -e '
  import("./lib/config.js")
    .then((m) => process.stdout.write(m.loadConfig().monitor?.enabled ? "1" : "0"))
    .catch(() => process.stdout.write("0"));
' 2>/dev/null || echo 0)"

# -------------------------------------------------------- the systemd user unit

# Linux: the same service as a systemd *user* unit (bc-obucr.3). The ordering is the
# launchd path's, for the same reasons — ask whether the manager will take a job before
# anything is stopped, keep what was installed so a refused unit can be put back, and
# prove what got loaded by asking the manager rather than re-reading the file.
#
# The unit text is rendered by lib/service.js (renderSystemdUnit) rather than by a
# heredoc here, so the one copy of it is the one test/service.mjs parses back.
#
# Reboot survival with nobody logged in is not in the unit: it is lingering, which
# `loginctl enable-linger` turns on for this user. Without it the user manager — and so
# the daemon — only runs while the user has a session open.
install_systemd_service() {
  command -v systemctl >/dev/null 2>&1 || \
    die "systemctl not found. On Linux beadcause installs as a systemd user unit, and this machine has no systemd."

  # The user manager is reachable only from a session that has one: an ssh login does,
  # `su` and a bare cron job usually do not (no XDG_RUNTIME_DIR). Asked first, for the
  # reason can_bootstrap is on macOS: nothing has been stopped yet.
  if ! systemctl --user show-environment >/dev/null 2>&1; then
    warn "this shell cannot reach the systemd user manager (systemctl --user), so nothing"
    warn "was changed. Log in as $(id -un) directly — ssh works, su does not — and re-run."
    die "not loaded. This is what a shell with no user session gets; it is not your unit."
  fi

  say "writing $UNIT_FILE"
  mkdir -p "$(dirname "$UNIT_FILE")" "$(dirname "$LOG")"
  local prev="" rendered="$WORK/$UNIT_NAME"
  if [ -f "$UNIT_FILE" ]; then
    prev="$WORK/previous.service"
    cp "$UNIT_FILE" "$prev"
  fi
  ( cd "$ROOT" && "$NODE" scripts/service-unit.mjs --node "$NODE" --root "$ROOT" --log "$LOG" ) > "$rendered" || \
    die "could not render the systemd unit (scripts/service-unit.mjs)."
  [ -s "$rendered" ] || die "scripts/service-unit.mjs printed nothing."
  cp "$rendered" "$UNIT_FILE"

  say "loading the service"
  systemctl --user daemon-reload || warn "daemon-reload failed; enable below decides."
  if ! systemctl --user enable "$UNIT_NAME"; then
    warn "systemd refused $UNIT_FILE."
    mv "$UNIT_FILE" "$UNIT_FILE.rejected"
    warn "kept as $UNIT_FILE.rejected, so it can be diffed against one that works."
    if [ -n "$prev" ]; then
      cp "$prev" "$UNIT_FILE"
      systemctl --user daemon-reload || true
      warn "the unit that was installed before is back in place; whatever was running still is."
    fi
    die "enable failed — see above."
  fi
  # restart, not start: it starts a stopped unit and replaces a running one with what
  # daemon-reload just read — the kickstart -k of this side.
  systemctl --user restart "$UNIT_NAME" || \
    warn "restart failed; the wait below decides. Check: systemctl --user status $UNIT_NAME"

  # Lingering is what keeps the user manager running with nobody logged in, which is
  # what makes this a service rather than a login item. Polkit lets a user enable it for
  # themselves on Ubuntu; where it does not, it needs root once, and saying so is enough.
  local me; me="$(id -un)"
  # Here-string, not a pipe: under pipefail `… | grep -q` can report 141 on a match.
  if grep -q '^Linger=yes' <<<"$(loginctl show-user "$me" --property=Linger 2>/dev/null || true)"; then
    say "lingering is already on for $me — the service runs with nobody logged in"
  elif loginctl enable-linger "$me" 2>/dev/null; then
    say "lingering turned on for $me — the service now survives a reboot with nobody logged in"
  else
    warn "could not turn lingering on, so the service stops when $me logs out. Once, as root:"
    warn "  sudo loginctl enable-linger $me"
  fi

  for _ in $(seq 1 20); do
    sleep 0.5
    if curl -fsS -m 2 http://127.0.0.1:4318/api/health >/dev/null 2>&1; then READY=1; break; fi
  done
  [ "${READY:-}" = "1" ] || die "the service did not come up. Check $LOG and: systemctl --user status $UNIT_NAME"

  WORKSPACES="$(curl -fsS -m 5 http://127.0.0.1:4318/api/health | sed 's/.*"workspaces":\[//;s/\].*//')"
  say "running — workspaces: ${WORKSPACES:-none}"

  # What systemd is holding, not what the file says — the same read-back as launchctl
  # print below, and the same reason: a unit rewritten without a daemon-reload runs on.
  # Here-string, not a pipe, for the pipefail reason noted at the legacy loop.
  local shown loaded
  shown="$(systemctl --user show --property=ExecStart "$UNIT_NAME" 2>/dev/null || true)"
  loaded="$(grep -oE '[^[:space:]";]+/bin/[A-Za-z0-9._-]+\.js' <<<"$shown" | sed -n 1p || true)"
  if [ "$loaded" = "$ROOT/bin/router.js" ]; then
    say "systemd is running bin/router.js — editing lib/ swaps under the port, no restart"
  elif [ -n "$loaded" ]; then
    warn "systemd is running $loaded, not $ROOT/bin/router.js"
    warn "the hot-swap is NOT live — edits to lib/ will need a restart. Re-run this script."
  else
    warn "could not read back what systemd loaded for $UNIT_NAME; check with:"
    warn "  systemctl --user show --property=ExecStart $UNIT_NAME"
  fi

  # The login-time console is a macOS LaunchAgent that opens a browser window with
  # open(1). A Linux server has no desktop session to open it in, so there is no
  # systemd counterpart — a decision, not an omission (bc-obucr.3).
  if [ "$MONITOR_ENABLED" = "1" ]; then
    say "the console-at-login window is macOS-only — open http://127.0.0.1:4318/monitor yourself"
  fi
}

if [ "$SERVICE_MANAGER" = systemd ]; then
install_systemd_service
# Never fatal: the daemon is up, and this is a convenience on top of it.
if [ "$CLAUDE_TMUX" = 1 ]; then
  while IFS= read -r line; do say "$line"; done < <(bash "$ROOT/scripts/claude-tmux.sh" install 2>&1 || echo "could not wrap claude in tmux; run: bash $ROOT/scripts/claude-tmux.sh install")
  say "an interactive claude typed in a plain shell now opens in its workspace's tmux session (open a new shell to pick it up)"
else
  bash "$ROOT/scripts/claude-tmux.sh" remove >/dev/null 2>&1 || true
fi
else
# Everything from here to the matching `fi` after the monitor agent is the launchd path,
# left unindented so its history (and `git blame`) stays where it was.

# --------------------------------------------------------------------- the plist

say "writing $PLIST"
mkdir -p "$HOME/Library/LaunchAgents" "$(dirname "$LOG")"

# Keep the plist that is loaded right now. If the new one will not bootstrap, the label
# has to end up loaded again rather than left empty — and that needs the file it was
# loaded from, which is about to be overwritten.
PREV_PLIST=""
if [ -f "$PLIST" ]; then
  PREV_PLIST="$WORK/previous.plist"
  cp "$PLIST" "$PREV_PLIST"
fi

cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Generated by scripts/install.sh. Re-run it rather than editing by hand. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>

  <!-- The router, not the server. It owns the port and supervises a backend on an
       internal one, so an edit to lib/ is picked up by swapping the backend rather
       than by you remembering to restart. See bin/router.js. -->
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$ROOT/bin/router.js</string>
  </array>

  <key>WorkingDirectory</key>
  <string>$ROOT</string>

  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>

  <!-- Scheduling priority (bc-pbjzu). On 2026-11-15 one session's batch check ran at
       ~1000% CPU, load average 110, and the daemon starved: its event loop stalled
       for 4-9 s, bd children timed out, the router could not reach its backend for
       4 s and replaced it, and /api/health took over 5 s, so open-handoff.sh decided
       there was no daemon at all. launchd itself was fine the whole time.
       Interactive is launchd's least-throttled class (no I/O or CPU throttling for a
       job nobody is looking at), and Nice -5 puts it ahead of the agent sessions
       and the work they run, which are all at 0. A gui-domain agent may set a
       negative Nice because launchd, which is root, applies it; tested on macOS 27.
       Both are inherited, so every bd and git the daemon spawns gets them too, and
       that is the point: they are what timed out. Heavy work the daemon starts
       (scripts/deploy-runner.mjs, which can run a Gradle build) puts itself back to
       0. Never ProcessType Background here: it throttles I/O, and a throttled
       pre-push fsck in bd dolt push times out. -->
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>Nice</key>
  <integer>-5</integer>

  <key>StandardOutPath</key>
  <string>$LOG</string>
  <key>StandardErrorPath</key>
  <string>$LOG</string>

  <key>EnvironmentVariables</key>
  <dict>
    <!-- launchd starts with a bare PATH; bd, tailscale and node may all be
         outside it. This covers Homebrew on both architectures plus the node
         found at install time. /usr/sbin is in a login shell's PATH and was
         missing here, which is bc-xl7n.109: lsof lives there on macOS and
         nowhere else, so the lock-clearing in lib/commonrepo.js could not run
         at all in the daemon while working perfectly by hand. That code now
         resolves lsof by absolute path and does not depend on this line —
         but a tool in sbin should not be unreachable from here either. -->
    <key>PATH</key>
    <string>$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin</string>
  </dict>
</dict>
</plist>
PLIST_EOF

# --------------------------------------------------------------------- load it

# Can this shell load a job into the GUI domain at all? Answered by loading one that
# does nothing and unloading it again, rather than by finding out halfway through.
#
# `launchctl bootstrap gui/<uid>` fails with `Bootstrap failed: 5: Input/output error`
# for a process that has left the GUI session — one that called setsid, a launchd job of
# its own, ssh with no console. Replacing a running job means booting it out first, so
# by the time that error arrives the daemon is already gone: the port dead, the
# readiness wait below dying, and every step after it skipped, on the one path whose
# entire job is to have no outage. It cost a real one. Asking first costs a few
# milliseconds.
#
# The probe job never runs anything — RunAtLoad false, no KeepAlive, and /usr/bin/true
# if it somehow were started — and its plist lives in $WORK, so nothing is left on disk.
# If the bootout of it ever failed, what remains is an idle label that owns nothing,
# until the next logout.
can_bootstrap() {
  local probe="$LABEL.bootstrap-probe.$$"
  local plist="$WORK/$probe.plist"
  cat > "$plist" <<PROBE_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$probe</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/true</string>
  </array>
  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>
PROBE_EOF
  if launchctl bootstrap "gui/$USER_ID" "$plist" 2>/dev/null; then
    launchctl bootout "gui/$USER_ID/$probe" 2>/dev/null || true
    return 0
  fi
  return 1
}

say "loading the service"

if ! can_bootstrap; then
  # Nothing has been booted out yet, so whatever was loaded still is. It is running the
  # code it was loaded with rather than what is in $ROOT, which is worse than the new
  # code and enormously better than nothing at all.
  warn "this shell cannot load launchd jobs into gui/$USER_ID, so the service was left"
  warn "exactly as it was instead of being booted out into nothing."
  if curl -fsS -m 2 http://127.0.0.1:4318/api/health >/dev/null 2>&1; then
    warn "what is loaded is still up and answering on 4318 — on the code it was loaded"
    warn "with, which after an edit to bin/ is not what is in $ROOT."
  fi
  warn "$PLIST has been rewritten but never reloaded, so the file and the job launchd is"
  warn "holding disagree. Finish it from a Terminal window you are logged in to:"
  warn "  launchctl bootout gui/$USER_ID/$LABEL"
  warn "  launchctl bootstrap gui/$USER_ID $PLIST"
  warn "  launchctl kickstart -k gui/$USER_ID/$LABEL"
  die "not loaded. This is what a process with no GUI session gets; it is not your plist."
fi

launchctl bootout "gui/$USER_ID/$LABEL" 2>/dev/null || true

if ! launchctl bootstrap "gui/$USER_ID" "$PLIST"; then
  # The probe has just proved the domain accepts jobs, so this is about *this* plist.
  # Either way the label is booted out and nothing is running — the state this whole
  # section exists to avoid — so put back what was there and say what happened.
  warn "launchctl refused $PLIST."
  mv "$PLIST" "$PLIST.rejected"
  warn "kept as $PLIST.rejected, so it can be diffed against one that works."
  if [ -n "$PREV_PLIST" ]; then
    cp "$PREV_PLIST" "$PLIST"
    if launchctl bootstrap "gui/$USER_ID" "$PLIST"; then
      launchctl kickstart -k "gui/$USER_ID/$LABEL" 2>/dev/null || true
      warn "the plist that was installed before is back in place and loaded again: the"
      warn "service is running what it was running before this script started."
    else
      warn "the previous plist would not load either — NOTHING IS LOADED under $LABEL."
      warn "the service is down. From a Terminal window you are logged in to:"
      warn "  launchctl bootstrap gui/$USER_ID $PLIST"
    fi
  else
    warn "there was no plist here before, so there is nothing to fall back to: $LABEL is"
    warn "not loaded, and it was not loaded when this started either."
  fi
  die "bootstrap failed — see above."
fi

launchctl kickstart -k "gui/$USER_ID/$LABEL" 2>/dev/null || \
  warn "kickstart failed; RunAtLoad should have started it anyway — the wait below decides."

# Give it a moment to bind before we claim it works.
for _ in $(seq 1 20); do
  sleep 0.5
  if curl -fsS -m 2 http://127.0.0.1:4318/api/health >/dev/null 2>&1; then READY=1; break; fi
done

if [ "${READY:-}" != "1" ]; then
  die "the service did not come up. Check $LOG"
fi

WORKSPACES="$(curl -fsS -m 5 http://127.0.0.1:4318/api/health | sed 's/.*"workspaces":\[//;s/\].*//')"
say "running — workspaces: ${WORKSPACES:-none}"

# Prove what got loaded, rather than assume the heredoc above is what launchd is
# holding. It went wrong exactly this way once: a plist written before bin/router.js
# existed stayed loaded for weeks, every kickstart restarted bin/beadcause.js, and the
# port answered perfectly the whole time — so nothing anyone could see was broken.
# launchd keeps the arguments it bootstrapped with, so this reads them back from it
# and not from the file.
# `sed -n 1p` rather than `head -1`: head stops reading as soon as it has its line, and
# under `set -o pipefail` the SIGPIPE that sends back up the pipe fails the whole
# substitution. It happens to be harmless here — the `|| true` swallows it and the value
# was already captured — but it is the same construct that inverted the attic sweep in
# bc-bcdp, and one that only reads correctly by accident is not worth keeping. sed reads
# to EOF; `launchctl print` is a few hundred lines.
LOADED="$(launchctl print "gui/$USER_ID/$LABEL" 2>/dev/null | grep -oE '[^[:space:]]+/bin/[A-Za-z0-9._-]+\.js' | sed -n 1p || true)"
if [ "$LOADED" = "$ROOT/bin/router.js" ]; then
  say "launchd is running bin/router.js — editing lib/ swaps under the port, no restart"
elif [ -n "$LOADED" ]; then
  warn "launchd is running $LOADED, not $ROOT/bin/router.js"
  warn "the hot-swap is NOT live — edits to lib/ will need a restart. Re-run this script."
else
  warn "could not read back what launchd loaded for $LABEL; check with:"
  warn "  launchctl print gui/$USER_ID/$LABEL | grep -A3 arguments"
fi

# ------------------------------------------------------------- the monitor agent

# Always tear the old one down first, so answering "no" in configure actually
# removes the window rather than leaving a stale agent loaded from last time.
launchctl bootout "gui/$USER_ID/$MONITOR_LABEL" 2>/dev/null || true
rm -f "$MONITOR_PLIST"

if [ "$MONITOR_ENABLED" = "1" ]; then
  say "writing $MONITOR_PLIST"
  cat > "$MONITOR_PLIST" <<MONITOR_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Generated by scripts/install.sh. Re-run it rather than editing by hand. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$MONITOR_LABEL</string>

  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$ROOT/scripts/open-monitor.sh</string>
  </array>

  <key>WorkingDirectory</key>
  <string>$ROOT</string>

  <!-- Fires once at login, opens a window and exits. KeepAlive would relaunch it
       the moment it finished and open a new window every few seconds. -->
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>

  <key>StandardOutPath</key>
  <string>$LOG</string>
  <key>StandardErrorPath</key>
  <string>$LOG</string>

  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin</string>
    <!-- open-monitor.sh reads the port and token out of config.json with node,
         and a login-time PATH may not have the one this was installed with. Pin it. -->
    <key>BEADCAUSE_NODE</key>
    <string>$NODE</string>
  </dict>
</dict>
</plist>
MONITOR_EOF

  # RunAtLoad means bootstrap opens the window straight away, which is also the
  # only honest way to prove the whole path works — daemon up, token readable,
  # browser willing.
  #
  # A failure here is not a failure of the install: the daemon is loaded and answering
  # by this point, and this is a window. Warning rather than exiting is also what keeps
  # the pairing QR below from being skipped over a browser that would not open.
  if launchctl bootstrap "gui/$USER_ID" "$MONITOR_PLIST"; then
    say "the advocate console opens at login (and just opened) — http://127.0.0.1:4318/monitor"
  else
    warn "the console agent would not load; the daemon itself is unaffected."
    warn "open http://127.0.0.1:4318/monitor yourself, or 'npm run monitor' in a terminal."
  fi
else
  say "console not opened at login — visit /monitor when you want it"
fi

# ------------------------------------------------------------ the menu bar icon

# scripts/tray.sh does the work (bc-rme1a): compiles macos/BeadcauseTray.swift on this
# Mac — nothing to sign, nothing quarantined — and loads n12n.beadcause.tray. Nothing
# there can fail the install: the daemon is up, and this is a convenience on top of it.
#
# The choice is kept in config.json as tray.enabled, because the daemon installs the icon
# itself when it finds none (lib/tray.js): a --no-tray that was not written down would be
# undone by the next deploy. --tray turns it back on; neither flag keeps what is on file.
TRAY_ON_FILE="$(cd "$ROOT" && node -e '
  import("./lib/config.js")
    .then((m) => process.stdout.write(m.loadConfig().tray?.enabled === false ? "off" : "on"))
    .catch(() => process.stdout.write("on"));
' 2>/dev/null || echo on)"
case "$TRAY" in
  1) [ "$TRAY_ON_FILE" = off ] && TRAY=0 ;;
  on) TRAY=1 ;;
  0) ;;
esac
if [ "$TRAY" = 0 ] || [ "$TRAY_ON_FILE" = off ]; then
  ( cd "$ROOT" && node -e '
    import("./lib/config.js").then((m) => {
      const cfg = m.loadConfig();
      cfg.tray = { ...(cfg.tray || {}), enabled: process.argv[1] === "1" };
      m.saveConfig(cfg);
    }).catch(() => {});
  ' "$TRAY" >/dev/null 2>&1 ) || true
fi

if [ "$TRAY" = 1 ]; then
  BEADCAUSE_NODE="$NODE" BEADCAUSE_LOG="$LOG" bash "$ROOT/scripts/tray.sh" install || \
    warn "the menu bar icon did not install; the daemon itself is unaffected."
else
  bash "$ROOT/scripts/tray.sh" remove || true
  say "no menu bar icon (--no-tray; 'npm run install-service -- --tray' brings it back)"
fi

fi # end of the launchd path; the systemd one is install_systemd_service above

# The pairing code only means something to a phone that can reach this Mac — that is, when
# the daemon listens on a tailnet address. On loopback it would encode http://127.0.0.1,
# which on the phone opens the phone.
# --------------------------------------------------------- claude status line

# beadcause's segment for the Claude Code status line (bc-i2np7): the daemon's light,
# the merge queue, the pull request it is on, beads asking you, live sessions. Set only
# where no status line is set already, or where the one set is a hand-made script that
# only hands off to ours (the Mac's statusline-cost.sh, bc-tnd4y.4); lib/statusline.js
# has the rules, and the reason a status line of your own is never replaced. Its idle
# timer's two hooks are wired with the other hooks, above. Never fails the install — the
# daemon is up by now, and this is a convenience on top of it.
if [ "$STATUSLINE" = 1 ]; then
  if ! command -v jq >/dev/null 2>&1; then
    warn "jq is missing, so the Claude Code status line segment would print nothing; skipped"
  else
    while IFS= read -r line; do
      case "$line" in warn\ *) warn "${line#warn }" ;; *) say "$line" ;; esac
    done < <(cd "$ROOT" && node lib/statusline.js install "$ROOT" 2>&1 || echo "warn could not set the Claude Code status line")
  fi
fi

BIND_HOST="$(cd "$ROOT" && node -e '/* bind-host */
  import("./lib/config.js")
    .then((m) => process.stdout.write(String(m.loadConfig().host || "127.0.0.1")))
    .catch(() => process.stdout.write("127.0.0.1"));
' 2>/dev/null || echo 127.0.0.1)"
echo
if [ "$BIND_HOST" != "127.0.0.1" ]; then
  say "pair your phone (needs Tailscale on both devices):"
  ( cd "$ROOT" && node bin/beadcause.js --qr ) || true
else
  say "phone support is off — beadcause answers on http://127.0.0.1:4318, on this Mac only."
  say "to use it from a phone later: npm run install-service -- --phone"
fi

cat <<NEXT

Useful from here:
  tail -f $LOG
  open http://127.0.0.1:4318/monitor             # the advocate console
  npm run monitor                                # the same thing in a terminal, roughly
  npm run swap:status                            # which build is actually answering
  npm run swap                                   # swap now, without waiting
  $RESTART_HINT     # only needed for bin/router.js itself

Editing lib/ no longer needs a restart: the router notices within a few seconds and
swaps the backend under the port, draining the old one. The exception is
bin/router.js, which cannot replace itself — it says so in the log when it changes.

  npm run uninstall-service                      # remove it again
  npm run install-service -- --non-interactive   # re-run this without the questions
  npm run install-service -- --phone             # reach it from a phone, over Tailscale
  npm run onboard -- --dry-run                   # is this Mac pointed at the team's tracker?

Config (token, ntfy topic, workspaces) lives in ~/.config/beadcause/config.json. What is
shared with the rest of the team — which trackers, and the policy that has to match on
every Mac — lives in team.json in this checkout.
NEXT
