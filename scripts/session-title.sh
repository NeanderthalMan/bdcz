#!/usr/bin/env bash
# session-title.sh "<title>" [session-uuid]
#
# One call to name a session everywhere it can be seen:
#   1. rename-session.sh  — the session record (/sessions, status line,
#                           /api/live-sessions) and the transcript custom-title (/resume)
#   2. the controlling tty — OSC 0 escape, which is what iTerm (or any xterm-style
#                           terminal) paints on the tab and window title
#
# Ships from the beadcause checkout (bc-tnd4y.2) and is linked to
# ~/.claude/session-title.sh by `npm run install-service`, beside rename-session.sh.
# bash rather than zsh, so a Linux box without zsh runs it too.
#
# Claude Code's Bash tool has no tty of its own, so the escape is written straight
# to the claude process's terminal device, found by walking up the process tree
# until a real terminal appears: ttys### on macOS, pts/N or ttyN on Linux. A session
# with none (tmux detached, a daemon-launched headless run) skips step 2 and says so.
set -u

if [ -z "${1:-}" ]; then
  echo "usage: session-title.sh \"<title>\" [session-uuid]" >&2
  exit 2
fi
title="$1"; shift

# --- 1. session record + /resume title ---------------------------------------
# The rename-session.sh beside this one — through the link that is ~/.claude, in the
# checkout it is scripts/ — so the two always come from the same place.
here="$(dirname "$0")"
if [ -x "$here/rename-session.sh" ]; then
  "$here/rename-session.sh" "$title" "$@" || echo "session-title: rename-session.sh failed (continuing)" >&2
else
  echo "session-title: no rename-session.sh beside $0 — session record not renamed" >&2
fi

# --- 2. terminal tab/window title ---------------------------------------------
tty_of() {
  local p=$1 t
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    { [ -z "$p" ] || [ "$p" = 0 ]; } && return 1
    t=$(ps -o tty= -p "$p" 2>/dev/null | tr -d ' ')
    case "$t" in
      ttys*|pts/*|tty[0-9]*) printf '%s\n' "$t"; return 0 ;;
    esac
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done
  return 1
}

if dev=$(tty_of "$PPID"); then
  if printf '\033]0;%s\007' "$title" > "/dev/$dev" 2>/dev/null; then
    echo "terminal title: $title  (/dev/$dev)"
  else
    echo "session-title: could not write to /dev/$dev" >&2
  fi
else
  echo "session-title: no tty found in the process tree; skipped the terminal title" >&2
fi
