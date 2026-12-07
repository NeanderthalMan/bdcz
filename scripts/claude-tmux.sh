#!/usr/bin/env bash
#
# Every interactive `claude` on a tmux host runs inside tmux (bc-60iyf).
#
#   bash scripts/claude-tmux.sh run [claude args…]   what the shell's `claude` calls
#   bash scripts/claude-tmux.sh install              add the `claude` function to ~/.bashrc, ~/.zshrc
#   bash scripts/claude-tmux.sh remove               take it out again
#   bash scripts/claude-tmux.sh session-for <dir>    the tmux session a directory's claude goes in
#
# Why: on a box with no screen (neo-studio), a session somebody started by typing
# `claude` in a plain ssh shell is invisible. It has no tmux window, so the menu bar icon's
# Live sessions list can only grey it out ("not in tmux"), the wait watcher cannot open a
# window attached to it, and it dies with the ssh connection. Sessions beadcause opens are
# always in tmux; this makes the hand-started ones the same.
#
# `run` puts the session in a new window of the workspace's own tmux session — `bc-<repo>`,
# lib/termbackend-tmux.js `sessionName`, the one beadcause's agents for that workspace
# already live in — and attaches you to it through a *grouped* viewer session that is
# destroyed when you detach (the same view lib/waitalert.js `attachCommand` opens). So it
# feels like running claude in place, the agents' windows are not disturbed, and detaching
# or losing the connection leaves the session running.
#
# It is plain `claude`, unchanged, when any of these holds:
#   - already inside tmux ($TMUX) — including every window beadcause opens;
#   - stdin or stdout is not a terminal — scripts, pipes, `claude -p` from a hook;
#   - a non-interactive use: -p/--print, -v/--version, -h/--help, or a subcommand
#     (mcp, config, update, doctor, install, …);
#   - no tmux on PATH, or BEADCAUSE_NO_CLAUDE_TMUX is set.
#
# The repo is the main checkout's directory name — a worktree under
# <repo>/.claude/worktrees/<x> belongs to <repo> — and outside any git repo it is `claude`.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SELF="$ROOT/scripts/claude-tmux.sh"
BEGIN_MARK="# >>> beadcause claude-tmux >>>"
END_MARK="# <<< beadcause claude-tmux <<<"

# lib/termbackend-tmux.js sessionName: anything outside A-Za-z0-9_- becomes `_`.
sanitize() {
  local s
  s="$(printf '%s' "$1" | tr -c 'A-Za-z0-9_-' '_')"
  printf '%s' "${s:-default}"
}

session_for() {
  local dir="${1:-$PWD}" common name
  common="$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [ -n "$common" ]; then
    # <repo>/.git for a normal checkout and every worktree of it; a bare repo is its own dir.
    case "$common" in */.git) name="$(basename "$(dirname "$common")")" ;; *) name="$(basename "$common" .git)" ;; esac
    printf 'bc-%s\n' "$(sanitize "$name")"
  else
    printf 'claude\n'
  fi
}

# -L/-S, as lib/termbackend-tmux.js picks them: BEADCAUSE_TMUX_SOCKET wins, then config.json.
tmux_flags() {
  local sock="${BEADCAUSE_TMUX_SOCKET:-}"
  if [ -z "$sock" ] && command -v jq >/dev/null 2>&1; then
    local cfg="${BEADCAUSE_CONFIG_DIR:-$HOME/.config/beadcause}/config.json"
    [ -f "$cfg" ] && sock="$(jq -r '.tmuxSocket // empty' "$cfg" 2>/dev/null || true)"
  fi
  if [ -z "$sock" ]; then return 0; fi
  case "$sock" in */*) printf -- '-S\n%s\n' "$sock" ;; *) printf -- '-L\n%s\n' "$sock" ;; esac
}

# Should these arguments run as plain claude? 0 = yes.
plain_args() {
  local a first=1
  for a in "$@"; do
    case "$a" in
      -p|--print|-v|--version|-h|--help) return 0 ;;
      --) return 1 ;;
    esac
    if [ "$first" = 1 ]; then
      first=0
      case "$a" in
        mcp|config|update|upgrade|doctor|install|migrate-installer|setup-token|plugin|plugins|agents|auth|login|logout) return 0 ;;
      esac
    fi
  done
  return 1
}

# BEADS_DIR for a hand-typed `claude` (bc-obucr.32). Claude's Bash tool runs bash, which reads
# no zsh hook, so the variable has to be in claude's own environment. Left alone when already
# set; otherwise the nearest .beads above the cwd, else ~/beads/<repo>/.beads for the repo
# the cwd belongs to (the layout beadcause provisions).
#
# Only a `.beads` that is a workspace counts — one holding metadata.json or config.yaml.
# bd keeps its own per-machine data in ~/.beads (eventsData, machine-id), which sits above
# every checkout under $HOME; taken for a workspace it shadowed the ~/beads/<repo> fallback
# and left every hand-typed session on studio with no tracker (bc-13qcy).
derive_beads_dir() {
  [ -n "${BEADS_DIR:-}" ] && return 0
  local d="$PWD" repo name
  while [ -n "$d" ] && [ "$d" != "/" ]; do
    if [ -f "$d/.beads/metadata.json" ] || [ -f "$d/.beads/config.yaml" ]; then export BEADS_DIR="$d/.beads"; return 0; fi
    d="$(dirname "$d")"
  done
  repo="$(session_for "$PWD")"
  name="${repo#bc-}"
  if [ "$repo" != "claude" ] && [ -d "$HOME/beads/$name/.beads" ]; then export BEADS_DIR="$HOME/beads/$name/.beads"; fi
  return 0
}

run() {
  derive_beads_dir
  local real
  real="$(type -P claude || true)"
  if [ -z "$real" ]; then
    echo "claude-tmux: claude is not on PATH" >&2
    return 127
  fi
  if [ -n "${TMUX:-}" ] || [ -n "${BEADCAUSE_NO_CLAUDE_TMUX:-}" ] || ! command -v tmux >/dev/null 2>&1 ||
     { [ -z "${BEADCAUSE_CLAUDE_TMUX_FORCE:-}" ] && { [ ! -t 0 ] || [ ! -t 1 ]; }; } ||
     plain_args "$@"; then
    exec "$real" "$@"
  fi

  local -a T=(tmux) E=()
  local f
  while IFS= read -r f; do [ -n "$f" ] && T+=("$f"); done < <(tmux_flags)

  # The window starts from the tmux server's environment, not this shell's; carry this
  # shell's across, so PATH, BEADS_DIR, the git identity and the rest match what typing
  # `claude` here would have had.
  local kv name
  while IFS= read -r -d '' kv; do
    name="${kv%%=*}"
    [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    case "$name" in TMUX|TMUX_PANE|PWD|OLDPWD|SHLVL|_|TERM|COLUMNS|LINES) continue ;; esac
    E+=(-e "$kv")
  done < <(env -0)

  local sess win
  sess="$(session_for "$PWD")"
  if "${T[@]}" has-session -t "=$sess" 2>/dev/null; then
    win="$("${T[@]}" new-window -d -P -F '#{window_id}' -t "=$sess:" -c "$PWD" "${E[@]}" -- "$real" "$@")"
  else
    # Lost a race with beadcause creating the same session: fall back to a window in it.
    win="$("${T[@]}" new-session -d -P -F '#{window_id}' -s "$sess" -c "$PWD" "${E[@]}" -- "$real" "$@" 2>/dev/null)" ||
      win="$("${T[@]}" new-window -d -P -F '#{window_id}' -t "=$sess:" -c "$PWD" "${E[@]}" -- "$real" "$@")"
  fi
  if [ -z "$win" ]; then
    echo "claude-tmux: could not open a tmux window in $sess; running claude here instead" >&2
    exec "$real" "$@"
  fi

  local view="view-$$"
  if [ -n "${BEADCAUSE_CLAUDE_TMUX_NO_ATTACH:-}" ]; then   # tests: say where it went, do not attach
    printf '%s %s\n' "$sess" "$win"
    return 0
  fi
  exec "${T[@]}" new-session -t "=$sess" -s "$view" \; set-option destroy-unattached on \; select-window -t "$view:$win"
}

rc_files() {
  printf '%s\n' "$HOME/.bashrc" "$HOME/.zshrc"
}

strip_block() {
  local f="$1" tmp
  [ -f "$f" ] || return 0
  grep -qF "$BEGIN_MARK" "$f" || return 0
  tmp="$(mktemp)"
  awk -v b="$BEGIN_MARK" -v e="$END_MARK" '$0==b{skip=1; next} $0==e{skip=0; next} !skip' "$f" > "$tmp" && cat "$tmp" > "$f"
  rm -f "$tmp"
}

install_rc() {
  local f
  while IFS= read -r f; do
    # Only shells that are in use: a ~/.zshrc nobody has is not created for this.
    [ -f "$f" ] || continue
    strip_block "$f"
    {
      printf '%s\n' "$BEGIN_MARK"
      printf '# Interactive claude runs inside tmux, in bc-<repo> (beadcause bc-60iyf). Remove with:\n'
      printf '#   bash %q remove\n' "$SELF"
      printf 'claude() { if [ -f %q ]; then bash %q run "$@"; else command claude "$@"; fi; }\n' "$SELF" "$SELF"
      printf '%s\n' "$END_MARK"
    } >> "$f"
    echo "claude-tmux: installed in $f"
  done < <(rc_files)
}

remove_rc() {
  local f
  while IFS= read -r f; do
    [ -f "$f" ] && grep -qF "$BEGIN_MARK" "$f" && { strip_block "$f"; echo "claude-tmux: removed from $f"; }
  done < <(rc_files)
  return 0
}

case "${1:-}" in
  run) shift; run "$@" ;;
  install) install_rc ;;
  remove) remove_rc ;;
  session-for) session_for "${2:-$PWD}" ;;
  *) sed -n '3,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
