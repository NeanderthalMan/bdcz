#!/usr/bin/env bash
# turn-meter.sh — the PostToolUse hook in front of scripts/turn-meter.mjs (bc-00q5q).
#
# Hands a session beadcause launched one line about itself — context size, tokens and
# their cached share, estimated cost, elapsed time — so it can pace itself. The why and
# the rules are in lib/turnmeter.js; wired by lib/claudehooks.js on every tool.
#
# It runs after every tool call in every session, so the common case leaves here without
# spawning node: no BEADCAUSE_AGENT (a window opened by hand) and no
# BEADCAUSE_TURN_METER=1, or BEADCAUSE_TURN_METER=0 — exit 0, say nothing.
#
# Fails open: anything odd, exit 0 and say nothing.
set -uo pipefail

case "${BEADCAUSE_TURN_METER:-}" in
  0|off|OFF) exit 0 ;;
  1|on|ON) ;;
  *) [ -n "${BEADCAUSE_AGENT:-}" ] || exit 0 ;;
esac

command -v node >/dev/null 2>&1 || exit 0
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd) || exit 0
node "$here/turn-meter.mjs" 2>/dev/null
exit 0
