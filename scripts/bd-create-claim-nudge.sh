#!/usr/bin/env bash
# bd-create-claim-nudge.sh — PostToolUse(Bash): after a `bd create`, tell the session to
# claim any bead it will work itself, *now*, before the advocate dispatches a worker onto it.
#
# Wired by lib/claudehooks.js. Why: on 2026-11-24 a hand session created four beads to do
# itself, left them open and unclaimed, and the advocate opened worker windows on three of
# them within 1–8 minutes. Those workers did the same work in parallel and merged it,
# conflicting with the session's own branch. It had happened before. `bd update --claim` is
# not enough — every session is the same bd actor — the fix is the `worked-by:<pid>@<host>`
# marker, which this checkout's bin/claim.js writes.
#
# A nudge, not an automatic claim: a session also files beads *for* the advocate
# (discovered work, /bdcz, proposals), and only the session knows which is which.
# Whether a claim should happen on create by itself is bc-xibyw's question, not this hook's.
#
# Says nothing unless an id was actually printed: `bd create --help`, a failed create, or
# the words merely appearing in a heredoc all stay quiet. No jq: quiet too.
#
# It runs after every Bash call, so the payload is screened with a bash pattern first, the
# way scripts/bash-guard.sh does its fast path: a call whose payload never says `bd create`
# or `bd q` never starts jq. The payload is read with cat, not `read -d ''`, which reads one
# byte per syscall on a pipe, and this payload carries the whole tool stdout (0.42s against
# 0.05s on 2 MB); not `$(</dev/stdin)` either, which cannot open a socket stdin, and
# node hands its children one.
set -uo pipefail

input=$(cat)
case "$input" in
  *"bd create"*|*"bd q "*) ;;
  *) exit 0 ;;
esac
command -v jq >/dev/null 2>&1 || exit 0

cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null)
case "$cmd" in
  *"bd create"*|*"bd q "*) ;;
  *) exit 0 ;;
esac
out=$(printf '%s' "$input" | jq -r '[.tool_response.stdout?, .tool_response.output?] | map(select(. != null)) | join("\n")' 2>/dev/null)
# Three output shapes: "Created issue: ab-x" (default), a bare id per line (--silent, and
# always for `bd q`, which prints nothing else), and "id": "ab-x" (--json). The bare-id
# shape is read only after --silent or `bd q`: any `word-word` line matches it, so `bd create …; git branch --show-current`
# would otherwise nudge the session to claim its own branch name.
case "$cmd" in
  *--silent*|*"bd q "*) silent=1 ;;
  *) silent=0 ;;
esac
sure=$( {
  printf '%s\n' "$out" | grep -oE 'Created issue: [a-z][a-z0-9]*-[a-z0-9.]+' | awk '{print $3}'
  [ "$silent" = 1 ] && printf '%s\n' "$out" | grep -E '^[a-z][a-z0-9]*-[a-z0-9]+(\.[0-9]+)*$'
} | sort -u | tr '\n' ' ')
ids=$( {
  printf '%s\n' $sure
  printf '%s\n' "$out" | grep -oE '"id": *"[a-z][a-z0-9]*-[a-z0-9.]+"' | sed -E 's/.*"([^"]+)"$/\1/'
} | grep . | sort -u | tr '\n' ' ')
ids=${ids% }
sure=${sure% }
[ -n "${ids// /}" ] || exit 0

claim="$(cd "$(dirname "$0")/.." 2>/dev/null && pwd -P)/bin/claim.js"
msg="Beads just created: ${ids}. The beadcause advocate dispatches any open, unclaimed, endorsed bead within minutes. If THIS session will do any of that work itself, claim each one NOW, before anything else: node \"${claim}\" <id>  (writes worked-by:<pid>@<host>; exit 3 means another live session already has it, so stop). \`bd update --claim\` alone does not protect it. If the bead is meant for the advocate or for later, leave it unclaimed."

# bc-tnd4y.49 — what the new beads themselves say, read back with one `bd show`.
#
# On 2026-12-20 nine beads were filed for the advocate with the done-when text in the
# description and no acceptance field, in a workspace under the acceptance hold
# (lib/acceptancehold.js), so all nine sat withheld for 14 hours with nothing saying so.
# The same `bd create --parent` calls copied the parents' bookkeeping labels onto every
# child. Both are visible the moment the bead exists, so this says so then.
#
# Spent only here, after an id was printed; every other Bash call left at the precheck.
# Anything that fails (no config, bd unreachable, odd JSON) drops these lines and keeps
# the claim nudge.
#
# Under the hold means what lib/advocate.js's withoutAcceptance means: the workspace bd
# resolves to (`bd where`) is the config workspace with that dir, acceptance-hold.json's
# `since` has stamped it, and `advocates.acceptanceHold` is not false. Exempt as in
# exemptWhy: epics, `ship`, `handoff`, `merge-queue`.
#
# Only beads this command created are judged (review of #788): a `"id": …` in JSON can
# just as well be a parent, a dependency or a bead a chained `bd show --json` printed, and
# telling the session to strip held: or worked-by: off one of those would undo another
# session's claim. So a row counts when its id came from a shape only a create prints
# (`Created issue:`, --silent, `bd q`), or its created_at is under ten minutes old.
#
# The parent-only labels: statements about the parent at one moment, false of a new child.
# lib/bd.js's comment on --no-inherit-labels (bc-xl7n.60) names container, human and held:;
# the rest are the daemon's other per-bead stamps. A label the command itself spelled out
# is taken as meant, and worked-by: as the session's own when the command claimed.
# Both read the command's words, not its whole text, so a title that says "claim" or
# "planned" decides neither: claimed means beadcause-claim or claim.js was run, and a
# label is spelled out only inside a -l/--labels/--add-label argument (review of #788).
#
# The two bd calls get three seconds each where timeout(1) exists (gtimeout on a Mac with
# coreutils): the hook itself is killed at ten (lib/claudehooks.js), and a bd that blocks
# on a lock must not take the claim nudge down with it.
conf_dir=${BEADCAUSE_CONFIG_DIR:-$HOME/.config/beadcause}
bdbin=$(jq -r '.bdBin // empty' "$conf_dir/config.json" 2>/dev/null)
bdbin=${bdbin:-bd}
extra=""
limit=$(command -v timeout || command -v gtimeout)
if command -v "$bdbin" >/dev/null 2>&1; then
  # shellcheck disable=SC2086  # ids are bead ids from the patterns above, one word each
  rows=$(${limit:+"$limit" 3} "$bdbin" show $ids --json 2>/dev/null)
  wsdir=$(${limit:+"$limit" 3} "$bdbin" where --json 2>/dev/null | jq -r '.path // empty' 2>/dev/null)
  held=false
  if [ -n "$wsdir" ]; then
    held=$(jq -r --arg d "${wsdir%/}" --slurpfile h "$conf_dir/acceptance-hold.json" '
      (.advocates.acceptanceHold != false) as $on
      | [(.workspaces // [])[] | select(((.dir // "") | rtrimstr("/")) == $d) | .name] as $names
      | $on and ($names | length > 0) and (($h[0].since // {}) | has($names[0]))
    ' "$conf_dir/config.json" 2>/dev/null || echo false)
  fi
  if printf '%s' "$cmd" | grep -qE '(^|[;&|[:space:]/])(beadcause-claim|claim\.js)([[:space:]]|$)'; then
    claimed=true
  else
    claimed=false
  fi
  spelled=$(printf '%s' "$cmd" | grep -oE "(^|[[:space:]])(-l|--labels?|--add-label)([[:space:]]+|=)(\"[^\"]*\"|'[^']*'|[^[:space:]]+)" \
    | sed -E "s/^[[:space:]]*(-l|--labels?|--add-label)([[:space:]]+|=)//; s/^[\"']//; s/[\"']\$//" \
    | jq -R 'split(",") | map(gsub("^\\s+|\\s+$"; ""))' 2>/dev/null | jq -s 'add // []' 2>/dev/null)
  spelled=${spelled:-[]}
  extra=$(printf '%s' "$rows" | jq -r --argjson held "${held:-false}" --argjson claimed "$claimed" --argjson spelled "$spelled" \
    --arg sure " $sure " --argjson now "$(date +%s)" '
    def new: (" " + (.id // "") + " ") as $i | ($sure | contains($i))
      or ((try ((.created_at // "") | sub("\\.[0-9]+"; "") | sub("[+-]00:00$"; "Z") | fromdateiso8601) catch null) as $t
          | $t != null and ($now - $t) < 600 and ($now - $t) > -600);
    def parentonly:
      test("^(held|dispatched|ran|superseded-by):") or (. == "planned" or . == "promoted"
        or . == "advocate-assigned" or . == "container" or . == "human")
      or (($claimed | not) and test("^worked-by:"));
    def exempt: ((.issue_type // .type // "") | ascii_downcase) == "epic"
      or ((.labels // []) | any(. == "ship" or . == "handoff" or . == "merge-queue"));
    [(if type == "array" then . else [.] end)[] | select(type == "object" and new)] as $rows
    | ([$rows[] | select($held and ((.acceptance_criteria // .acceptance // "") | tostring | gsub("^\\s+|\\s+$"; "")) == "" and (exempt | not)) | .id]) as $bare
    | (if ($bare | length) == 0 then empty
       elif $claimed then
         "Note: \($bare | join(" ")) has no acceptance criteria, and this workspace is under the acceptance hold. Claimed, it is not waiting on the advocate, but if it is ever handed back unclaimed the advocate will withhold it until it says what done is. Set it now: bd update <id> --acceptance \"…\""
       else
         "\($bare | join(" ")) has no acceptance criteria, and this workspace is under the acceptance hold: the advocate will WITHHOLD it from every queue until it says what done is. Fix it now: bd update <id> --acceptance \"…\"  (the done-when text goes in that field, not in the description)."
       end),
      ($rows[] | select((.parent // "") != "" or ((.id // "") | test("\\.")))
        | . as $r
        | [(.labels // [])[] | select(parentonly) | select(. as $l | $spelled | index($l) | not)] as $inh
        | select($inh | length > 0)
        | "\($r.id) inherited its parent'"'"'s labels \($inh | join(", ")). They are statements about the parent, not this bead, and can keep it out of every queue. Remove them: bd update \($r.id) \($inh | map("--remove-label " + .) | join(" ")). Pass --no-inherit-labels to the next bd create --parent.")
  ' 2>/dev/null)
fi
[ -n "$extra" ] && msg="${msg}"$'\n\n'"${extra}"
jq -n --arg m "$msg" '{hookSpecificOutput:{hookEventName:"PostToolUse",additionalContext:$m}}'
