#!/usr/bin/env bash
#
# The status line's idle timer (bc-tnd4y.4): the two hooks behind "💤 idle 4m 2s" on
# line 3 of scripts/statusline.sh. Until then they were hand-made on one Mac as
# ~/.claude/idle-stamp.sh and ~/.claude/idle-clear.sh, so no other host had an idle timer.
#
#   bash scripts/statusline-idle.sh stamp    Stop hook: Claude finished and is waiting
#   bash scripts/statusline-idle.sh clear    UserPromptSubmit hook: a prompt arrived
#
# `stamp` writes the epoch second into $TMPDIR/claude-idle-<session_id>; `clear` deletes
# it. The status line shows the idle time while the file exists, the last prompt when it
# does not. Wired by scripts/install.sh through lib/claudehooks.js.
#
# Presence of a file, not a comparison with the transcript's mtime: that comparison
# needs the Stop hook to run before the last assistant message is flushed, and when it
# ran after, the stamp was for ever older than the transcript and idle never showed.
# Stop creates it, a prompt removes it, and nothing has to win a race.
#
# Keyed by session_id rather than pid: /clear keeps the process and issues a new
# session_id, and an idle timer that survived a clear would be counting from a
# conversation that no longer exists.
#
# **Prints nothing and always exits 0.** A UserPromptSubmit hook's stdout is injected
# into the conversation, and a Stop hook that fails is noise on every turn.

SID=$(jq -r '.session_id // empty' 2>/dev/null)
case "$SID" in ''|*/*) exit 0 ;; esac
STAMP="${TMPDIR:-/tmp}/claude-idle-$SID"
case "${1:-}" in
  stamp) date +%s > "$STAMP" 2>/dev/null ;;
  clear) rm -f "$STAMP" 2>/dev/null ;;
esac
exit 0
