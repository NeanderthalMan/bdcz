#!/usr/bin/env bash
#
# A `claude` typed on the Mac in a studio workspace opens on studio, in tmux (bc-1jws0).
#
#   bash scripts/claude-studio.sh run [claude args…]   what the Mac shell's `claude` calls
#   bash scripts/claude-studio.sh install              add the `claude` function to ~/.zshrc
#   bash scripts/claude-studio.sh remove               take it out again
#   bash scripts/claude-studio.sh host-for <dir>       the ssh host a directory's claude goes to
#
# Why: since bc-obucr.23 every personal beads workspace lives on studio, and so do its
# agents, in bc-<repo> tmux sessions. A claude started by hand on the laptop in one of
# those repos ran beside them, on the wrong machine, invisible to studio's session list.
#
# The host comes from the same place open-handoff (bc-d2ope) and lib/remotewait.js get
# it: `remoteWorkspaces.<repo>.ssh` in ~/.config/beadcause/config.json. <repo> is the main
# checkout's directory name, as in scripts/claude-tmux.sh `session_for`, so a worktree of a
# repo goes where the repo goes. A repo with no `ssh` there (every repo not on studio) is
# plain local claude, unchanged.
#
# `run` then does `ssh -t <host>` into the same path under the remote $HOME and runs
# `claude` in an interactive bash there. On studio that is scripts/claude-tmux.sh (bc-60iyf),
# which opens the session as a new window of bc-<repo> and attaches you through a
# viewer session. Detaching, closing the window or losing the connection leaves claude
# running on studio. A directory studio does not have (a laptop-only worktree, say) falls
# back to the repo's root there, and says so.
#
# Studio has its own clone. Uncommitted or unpushed work in the laptop checkout is not
# there, so `run` prints a one-line warning when the laptop checkout has any.
#
# It is plain local `claude` when any of these holds:
#   - BEADCAUSE_CLAUDE_LOCAL is set (`BEADCAUSE_CLAUDE_LOCAL=1 claude` for a one-off);
#   - stdin or stdout is not a terminal;
#   - a non-interactive use (-p, -v, -h, a subcommand), or a resume (-r/--resume,
#     -c/--continue): the conversation being resumed is on this machine, not on studio;
#   - the directory is outside $HOME, or belongs to no repo with a remote `ssh`;
#   - the host does not answer within a few seconds.
#
# The ~/.zshrc function also skips this whenever zsh is running a `-c` string
# ($ZSH_EXECUTION_STRING), which is how the laptop daemon and open-handoff start their own
# windows. Those decide their own machine.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SELF="$ROOT/scripts/claude-studio.sh"
BEGIN_MARK="# >>> beadcause claude-studio >>>"
END_MARK="# <<< beadcause claude-studio <<<"
CFG="${BEADCAUSE_CONFIG_DIR:-$HOME/.config/beadcause}/config.json"

# The main checkout a directory belongs to (a worktree's included); empty outside git.
repo_root() {
  local common
  common="$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  case "$common" in
    */.git) dirname "$common" ;;
    "") ;;
    *) printf '%s\n' "$common" ;;
  esac
}

host_for() {
  local dir="${1:-$PWD}" root
  command -v jq >/dev/null 2>&1 && [ -r "$CFG" ] || return 0
  root="$(repo_root "$dir")"
  [ -n "$root" ] || return 0
  jq -r --arg w "$(basename "$root" .git)" '.remoteWorkspaces[$w].ssh // empty' "$CFG" 2>/dev/null || true
}

# Should these arguments stay local? 0 = yes. (scripts/claude-tmux.sh `plain_args`, plus resumes.)
local_args() {
  local a first=1
  for a in "$@"; do
    case "$a" in
      -p|--print|-v|--version|-h|--help|-r|--resume|--resume=*|-c|--continue) return 0 ;;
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

run() {
  local real
  real="$(type -P claude || true)"
  [ -n "$real" ] || { echo "claude-studio: claude is not on PATH" >&2; return 127; }

  local host=""
  if [ -z "${BEADCAUSE_CLAUDE_LOCAL:-}" ] && ! local_args "$@" &&
     { [ -n "${BEADCAUSE_CLAUDE_STUDIO_FORCE:-}" ] || { [ -t 0 ] && [ -t 1 ]; }; }; then   # FORCE: tests
    case "$PWD/" in "$HOME"/*) host="$(host_for "$PWD")" ;; esac
  fi
  [ -n "$host" ] || exec "$real" "$@"

  local ssh_opts=(-o ConnectTimeout=4)
  if ! ssh "${ssh_opts[@]}" -o BatchMode=yes "$host" true 2>/dev/null; then
    echo "claude-studio: $host does not answer — running claude here instead" >&2
    exec "$real" "$@"
  fi

  local root rel rootrel
  root="$(repo_root "$PWD")"
  rel="${PWD#"$HOME"/}"
  rootrel="${root#"$HOME"/}"

  # Whole output captured, no `| head -1`: under pipefail an early-exit consumer can make the
  # producer report 141 (test/pipefail.mjs). Only emptiness matters here.
  local dirty unpushed
  dirty="$(git -C "$PWD" status --porcelain 2>/dev/null)"
  unpushed="$(git -C "$PWD" log --oneline '@{upstream}..' 2>/dev/null)"
  if [ -n "$dirty" ] || [ -n "$unpushed" ]; then
    echo "claude-studio: this checkout has uncommitted or unpushed work; $host's copy does not" >&2
  fi

  # The remote side, as one bash string: cd to the same place under studio's $HOME (or the
  # repo root when it has no such directory), then an interactive bash so ~/.bashrc's
  # `claude` — scripts/claude-tmux.sh — is what runs. Arguments ride as $@, %q-quoted.
  local inner args="" a
  for a in "$@"; do args+=" $(printf '%q' "$a")"; done
  inner="$(printf 'd=$HOME/%q; r=$HOME/%q; if [ -d "$d" ]; then cd "$d"; elif [ -d "$r" ]; then echo "claude-studio: no $d on $(hostname), using $r" >&2; cd "$r"; else echo "claude-studio: no $r on $(hostname)" >&2; exit 97; fi; claude%s' "$rel" "$rootrel" "$args")"
  exec ssh "${ssh_opts[@]}" -t "$host" "exec bash -ic $(printf '%q' "$inner")"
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
  local f="$HOME/.zshrc"
  [ -f "$f" ] || { echo "claude-studio: no $f — nothing to install into" >&2; return 1; }
  strip_block "$f"
  {
    printf '%s\n' "$BEGIN_MARK"
    printf '# claude typed in a studio workspace opens on studio, in tmux (beadcause bc-1jws0). Remove with:\n'
    printf '#   bash %q remove\n' "$SELF"
    printf 'claude() { if [[ -z ${ZSH_EXECUTION_STRING:-} && -f %q ]]; then bash %q run "$@"; else command claude "$@"; fi; }\n' "$SELF" "$SELF"
    printf '%s\n' "$END_MARK"
  } >> "$f"
  echo "claude-studio: installed in $f"
}

remove_rc() {
  local f="$HOME/.zshrc"
  [ -f "$f" ] && grep -qF "$BEGIN_MARK" "$f" && { strip_block "$f"; echo "claude-studio: removed from $f"; }
  return 0
}

case "${1:-}" in
  run) shift; run "$@" ;;
  install) install_rc ;;
  remove) remove_rc ;;
  host-for) host_for "${2:-$PWD}" ;;
  *) sed -n '3,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
