#!/usr/bin/env bash
# post-guard.sh — the PreToolUse hook in front of scripts/post-guard.mjs (bc-xfjr7).
#
# Wired by lib/claudehooks.js on `Bash` and on `mcp__.*`. A Bash call leaves here without
# spawning anything unless the command mentions `gh` and a posting verb — it runs before
# every Bash call in every session, so that is most of them. Everything else, and every
# MCP call, goes to the node half, which reads `postGuard` from beadcause's config and
# asks only about the posts that config names. See post-guard.mjs for the rules.
#
# Fails open: anything odd, exit 0 and say nothing.
set -uo pipefail

payload=""
IFS= read -r -d '' payload || true
[ -n "$payload" ] || exit 0

if [[ $payload =~ \"tool_name\"[[:space:]]*:[[:space:]]*\"Bash\" ]]; then
  trig='(^|[^[:alnum:]_-]|\\[nt])gh[[:space:]].*(comment|review|api)'
  [[ $payload =~ $trig ]] || exit 0
fi

command -v node >/dev/null 2>&1 || exit 0
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd) || exit 0
printf '%s' "$payload" | node "$here/post-guard.mjs" 2>/dev/null
exit 0
