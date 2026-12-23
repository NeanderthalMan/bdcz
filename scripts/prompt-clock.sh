#!/usr/bin/env bash
# prompt-clock.sh — hand every turn the current time, and the session's name, unasked.
#
# A UserPromptSubmit hook. The installer wires it (lib/claudehooks.js); by hand it is:
#
#   "UserPromptSubmit": [{ "hooks": [{ "type": "command",
#     "command": "bash ~/projects/beadcause/scripts/prompt-clock.sh" }] }]
#
# It prints one line of additionalContext, e.g.
#
#   Now: 2026-11-24 14:03 PST (Tue) = 2026-11-24 22:03 UTC. Session name: Beadcause - bc-x1 …
#
# ## Why a hook rather than a `date` call
#
# The global CLAUDE.md asks every response to open with a banner holding the real time
# (bc-lca3m.13, from bc-lca3m.2's audit). Without this the model either spends a Bash
# `date` call on it every turn — often a call made for no other reason — or guesses, and
# a guessed time in a banner is worse than none. Context a hook injects is in front of the
# model before it writes a word, at no tool call at all.
#
# ## The name comes from the transcript
#
# A session's name lives in two places (lib/retitle.js says why); the one this hook can
# reach without knowing its pid is the transcript's last `{"type":"custom-title"}` line,
# which `/rename`, ~/.claude/rename-session.sh and lib/retitle.js all append and which is
# last-wins. No title yet: the name is simply left out.
#
# ## It fails open, and the time never depends on anything
#
# No jq, no transcript, an unreadable payload: the time is still printed (as plain stdout,
# which UserPromptSubmit also adds to the context) and the exit is 0. Nothing here can
# block a prompt. It runs once per prompt, not per tool call, so a `date` and a `grep`
# are cheap enough; the grep is -F for the compact `"type":"custom-title"` Claude Code and
# lib/retitle.js write (prose quoting it is escaped, so cannot match) and only its last
# hit is parsed.
#
# Off switch: BEADCAUSE_PROMPT_CLOCK=0 prints nothing.
# test/promptclock.mjs feeds it payloads and checks the line and its JSON.

set -uo pipefail

[ "${BEADCAUSE_PROMPT_CLOCK:-1}" = "0" ] && exit 0

payload=""
IFS= read -r -d '' payload || true

now="Now: $(date '+%Y-%m-%d %H:%M %Z (%a)') = $(date -u '+%Y-%m-%d %H:%M UTC')."

if ! command -v jq >/dev/null 2>&1; then
  printf '%s\n' "$now"
  exit 0
fi

transcript=$(printf '%s' "$payload" | jq -r '.transcript_path // empty' 2>/dev/null || true)
title=""
if [ -n "$transcript" ] && [ -r "$transcript" ]; then
  title=$(grep -F '"type":"custom-title"' "$transcript" 2>/dev/null | tail -n 1 \
    | jq -r 'select(.type == "custom-title") | .customTitle // empty' 2>/dev/null || true)
  title=${title//$'\n'/ }
fi

line="$now"
[ -n "$title" ] && line="$line Session name: $title"

jq -nc --arg ctx "$line" \
  '{hookSpecificOutput: {hookEventName: "UserPromptSubmit", additionalContext: $ctx}}' 2>/dev/null \
  || printf '%s\n' "$line"
exit 0
