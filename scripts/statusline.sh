#!/usr/bin/env bash
#
# The Claude Code status line: beadcause's segment (bc-i2np7) and, as the whole command,
# the session's own lines around it (bc-5req8 — see "session lines" below).
#
#   bash scripts/statusline.sh                    as the whole statusLine command: reads the
#                                                 session JSON on stdin, prints all three lines
#   bash scripts/statusline.sh --segment          the daemon part only, for embedding in a
#                                                 status line script of your own
#   bash scripts/statusline.sh --bead --session <session_id>
#                                                 this session's bead part only, likewise
#   bash scripts/statusline.sh --refresh          refresh the daemon cache now, in the foreground
#
# Embedding, in a status line script that has already read stdin into $input:
#   sid=$(printf '%s' "$input" | jq -r .session_id)
#   printf '%s  |  %s' "$(bash …/statusline.sh --bead --session "$sid")" "$(bash …/statusline.sh --segment)"
#
# Renders, e.g.:   🔖 cl-4f2 · 🔀 #658 · 🎫 JIRA-6721  |  ● ⏳5 (1 stuck) · #312 Gate tests 14m · ✋7 · ⚙16
#
# The bead part — the ID block, what this session is working on (bc-d7xwx). Always
# first, always 🔖 · 🔀 · 🎫 in that order, each left out only when it does not exist,
# so flipping between consoles the eye finds them in the same place every time:
#   🔖  the session's bead: the one the daemon's session row names, else the first id in
#       the session's name or the folder's branch that carries one of your workspaces'
#       prefixes (so "human.bc-x1y.…", "Docs - sp-9k2 …" or a bc-x1y-… branch resolves).
#   🔀  the pull request whose head is the folder's branch (its upstream's name, when it
#       has one), from `gh`; ✓ merged, ✗ closed. Never for main or master.
#   🎫  the bead's JIRA key, from its external_ref (`jira-JIRA-1` or a browse URL), else
#       the first KEY-123 in the branch or the session name.
#
# The daemon part — what the whole machine is doing:
#   ●   green = up and healthy; amber = up but serving a stale or poisoned build, or a
#       base branch is red (it says which); red = not answering; grey ○ = no reading for
#       two minutes, so it claims nothing.
#   🌙  a space is in quiet hours or muted.
#   ⏳N the merge queue of the workspace this session's folder belongs to — read from
#       whichever daemon serves it, so a personal repo on a laptop shows studio's queue
#       for that repo (bc-os9pt). A folder in no workspace shows the local daemon's whole
#       queue. "(k stuck)" = entries that have spent every attempt and will not move
#       without you. A trailing ? = some workspaces did not answer this time, so N may be
#       low; ⏳? alone = the daemon serving this workspace is not answering.
#   #N  the pull request the queue is working on, its rung, and how long on that rung.
#   ✋N  beads asking you something — the same count as the app's tab-bar badge.
#   ⚙N  live worker sessions.
#
# Links (OSC 8, ⌘-click in iTerm2): 🔖 to the bead in the app, 🎫 to the ticket, the dot
# and ✋ to the app, ⏳ to the PRs board (its "Merge queue" subtab is the queue), #N to
# the pull request.
#
# **It never waits on the daemon.** The status line repaints on every state change in
# every session, and /api/queues takes several seconds on a busy machine. A paint only
# reads cache files; one older than its window (BEADCAUSE_STATUS_FRESH, 20s, for the
# daemon; ten minutes for a bead's ticket) starts a detached refresh and the old reading
# is shown — the next paint has the new one. A mkdir lock per cache keeps twenty
# sessions repainting at once to one refresh.
#
# Everything comes from endpoints the daemon already serves:
#   /api/health              up at all?
#   /internal/router/state   poisoned / stale / not serving
#   /api/spaces              ✋ count, and quiet or muted spaces
#   /api/questions           .summary.sessions → ⚙
#   /api/queues              merge entries and base readings (slow)
#   /api/sessions            session → bead
# one from bd: `bd show <id>` for the bead's external_ref, which is what 🎫 reads; and
# one from gh: `gh pr list --head <branch> --state all`, which is what 🔀 reads (cached
# per checkout and branch, BEADCAUSE_PR_FRESH seconds, 300; BEADCAUSE_STATUS_GH names gh).
# A failed read keeps the last good reading rather than blanking it.
#
# Off switch: BEADCAUSE_STATUSLINE=0 prints nothing. Needs bash, jq and curl.
#
# Wired in by scripts/install.sh (lib/statusline.js decides how), only where no status
# line is set already — an existing one is never replaced.

CFG_DIR="${BEADCAUSE_CONFIG_DIR:-$HOME/.config/beadcause}"
CFG="$CFG_DIR/config.json"
# Tokens are not in config.json (bc-edydr, lib/apitoken.js): this daemon's is in
# api-token.key beside it, a remote daemon's in the file its entry's `tokenFile` names
# (relative to this directory). An inline one from an older config is still honoured.
key_file() { case "$1" in "") ;; /*) cat "$1" 2>/dev/null ;; *) cat "$CFG_DIR/$1" 2>/dev/null ;; esac | head -n 1 | tr -d '[:space:]'; }
SELF="${BASH_SOURCE[0]}"

MODE=paint; SID=""; BEADARG=""; CWDARG=""; PRHEAD=""
while [ $# -gt 0 ]; do
  case "$1" in
    --segment)      MODE=segment ;;
    --bead)         MODE=bead ;;
    --session)      SID="${2:-}"; shift ;;
    --refresh)      MODE=refresh ;;
    --refresh-bead) MODE=refresh-bead; BEADARG="${2:-}"; shift ;;
    --refresh-remote) MODE=refresh-remote; BEADARG="${2:-}"; shift ;;
    --refresh-pr)   MODE=refresh-pr; BEADARG="${2:-}"; PRHEAD="${3:-}"; shift; shift ;;
    --cwd)          CWDARG="${2:-}"; shift ;;
  esac
  shift
done
# As the whole statusLine command, Claude Code pipes the session's JSON on stdin.
INPUT=""
[ "$MODE" = paint ] && [ ! -t 0 ] && INPUT=$(cat)

# The latest raw input, kept so "what does this Claude Code version send?" is one
# `jq keys` away rather than a guess — what the Mac's hand-made statusline-cost.sh did
# before handing off here (bc-tnd4y.4). One file for every config dir, in
# ~/.claude/logs/, and only when that directory already exists;
# BEADCAUSE_STATUSLINE_INPUT_LOG names another file, or 0 turns it off.
if [ -n "$INPUT" ] && [ "${BEADCAUSE_STATUSLINE_INPUT_LOG:-}" != 0 ]; then
  _inlog="${BEADCAUSE_STATUSLINE_INPUT_LOG:-$HOME/.claude/logs/statusline-input.json}"
  [ -d "${_inlog%/*}" ] && printf '%s' "$INPUT" > "$_inlog" 2>/dev/null
fi

# The Mac's hand-made status line spelled three of the knobs differently; a setting
# made for it keeps working here.
[ -n "${CLAUDE_BC_STATUS:-}" ] && [ -z "${BEADCAUSE_STATUSLINE:-}" ] && BEADCAUSE_STATUSLINE="$CLAUDE_BC_STATUS"
[ -n "${CLAUDE_BC_FRESH:-}" ] && [ -z "${BEADCAUSE_STATUS_FRESH:-}" ] && BEADCAUSE_STATUS_FRESH="$CLAUDE_BC_FRESH"
[ -n "${CLAUDE_BC_DEAD:-}" ] && [ -z "${BEADCAUSE_STATUS_DEAD:-}" ] && BEADCAUSE_STATUS_DEAD="$CLAUDE_BC_DEAD"

# ------------------------------------------------------------------ session lines
#
# As the whole command, the session's own lines come with it (bc-5req8) — what the
# laptop's ~/.claude/statusline-cost.sh drew, folded in here so every install draws the
# same status line rather than the beadcause segment alone:
#
#   🔖 bead · 🔀 #PR · 🎫 ticket  |  📌 name  |  📁 cwd  |  👤 account
#   ● segment  |  model  |  💰 +$turn · $session  |  🧩 ctx/limit (%)  |  ⏱ Xm Ys  [alert]
#   💬 "last prompt"   or   💤 idle 4m 2s · last: "…"
#
# Knobs: BEADCAUSE_STATUSLINE_SESSION=0 goes back to the segment alone;
# CLAUDE_CTX_LIMIT (else the context_window_size Claude Code reports, else 1M when
# the model id says 1m, else 200k);
# CLAUDE_SOON_PCT / CLAUDE_COMPACT_PCT / CLAUDE_FRESH_PCT (65 / 80 / 90);
# CLAUDE_LASTQ_CHARS (104); CLAUDE_IDLE_STALE_SECS (45).
#
# Idle: a Stop hook that writes the epoch second into $TMPDIR/claude-idle-<session_id>,
# and a UserPromptSubmit hook that removes it, turn line 3 into "💤 idle …" — both are
# scripts/statusline-idle.sh, wired by install (lib/claudehooks.js). Without them it
# shows the last prompt, which is the honest reading when it cannot know. The figure is
# right at every paint but does not tick by itself: Claude Code repaints on state
# changes, not on a clock (measured 2026-08-17), so an idle window shows the value from
# its last paint until something touches it.
#
# /clear keeps the process but issues a new session_id, so cost and duration are
# baselined per session_id, and the 📌 name only flies when the session record's
# `nameSessionId` matches (a record with no stamp is trusted).
SESSION_LINES=0

# Config dir: CLAUDE_CONFIG_DIR when it reached us, else derived from the transcript
# path (<cfgdir>/projects/<slug>/<id>.jsonl), which Claude Code builds inside it.
# $1 is the transcript path, when there is one.
session_cfgdir() {
  local c="${CLAUDE_CONFIG_DIR:-}" cand
  if [ -z "$c" ] && [ -n "${1:-}" ]; then
    cand=$(dirname "$(dirname "$(dirname "$1")")")
    [ -d "$cand" ] && c="$cand"
  fi
  printf '%s' "${c:-$HOME/.claude}"
}

# 📌 the session name, from the session record /rename writes; $1 the session id, $2
# the config dir. Only when the record's `nameSessionId` matches (or it has none).
session_name() {
  local d sf nsid
  [ -n "$1" ] || return 0
  for d in "$2/sessions" "$HOME/.claude/sessions"; do
    [ -d "$d" ] || continue
    sf=$(grep -l "\"sessionId\": *\"$1\"" "$d"/*.json 2>/dev/null | head -1)
    [ -n "$sf" ] || continue
    nsid=$(jq -r '.nameSessionId // empty' "$sf" 2>/dev/null)
    if [ -z "$nsid" ] || [ "$nsid" = "$1" ]; then jq -r '.name // empty' "$sf" 2>/dev/null; fi
    return 0
  done
}

[ "$MODE" = paint ] && [ -n "$INPUT" ] && [ "${BEADCAUSE_STATUSLINE_SESSION:-1}" != 0 ] && SESSION_LINES=1

# `( … )`, not `{ … }`: a subshell, so none of this shares a variable with the segment.
# $1 is the 🔖 bead part and $2 the ● daemon part; either may be empty.
session_paint() (
  BC_BEADTAG="$1"; BC_SEGMENT="$2"
  j() { printf '%s' "$INPUT" | jq -r "$1" 2>/dev/null; }
  E=$'\033'
  smtime() { stat -c '%Y' "$1" 2>/dev/null || stat -f '%m' "$1" 2>/dev/null || echo 0; }
  # Newest-first lines: tac on Linux, tail -r on macOS.
  reverse() { if command -v tac >/dev/null 2>&1; then tac "$1"; else tail -r "$1"; fi; }

  MODEL=$(j '.model.display_name // "?"')
  MID=$(j '.model.id // ""')
  COST=$(j '.cost.total_cost_usd // 0')
  DUR_MS=$(j '.cost.total_duration_ms // 0')
  SID=$(j '.session_id // "nosession"')
  TRANSCRIPT=$(j '.transcript_path // empty')
  CWD=$(j '.workspace.current_dir // .cwd // empty')

  CFGDIR=$(session_cfgdir "$TRANSCRIPT")
  SESSNAME=$(session_name "$SID" "$CFGDIR")

  # 👤 the signed-in account. The default config dir is the only one whose .claude.json
  # sits beside it, in $HOME; an API key bills elsewhere, so it says so.
  if [ "${CFGDIR%/}" != "$HOME/.claude" ]; then ACFG="$CFGDIR/.claude.json"; else ACFG="$HOME/.claude.json"; fi
  ACCOUNT=""
  [ -r "$ACFG" ] && ACCOUNT=$(jq -r '.oauthAccount.emailAddress // .oauthAccount.displayName // empty' "$ACFG" 2>/dev/null)
  if [ -z "$ACCOUNT" ]; then
    if [ -n "${ANTHROPIC_API_KEY:-}" ] || [ -n "${ANTHROPIC_AUTH_TOKEN:-}" ]; then ACCOUNT="api key"; else ACCOUNT="signed out"; fi
  fi

  # 📁 the working directory: a worktree as "<repo> ⑂ <worktree>", a long path as its
  # last three parts.
  CWDTAG=""
  if [ -n "$CWD" ]; then
    case "$CWD" in
      */.claude/worktrees/*)
        _wt=${CWD##*/.claude/worktrees/}; _wt=${_wt%%/*}
        _repo=${CWD%%/.claude/worktrees/*}; _repo=${_repo##*/}
        CWDSHORT="$_repo ⑂ $_wt" ;;
      *)
        CWDSHORT="${CWD/#$HOME/\~}"
        if [ ${#CWDSHORT} -gt 34 ]; then
          _t=${CWDSHORT%/*}; _t=${_t%/*}; _t=${_t%/*}
          [ "$_t" != "$CWDSHORT" ] && CWDSHORT="…/${CWDSHORT#"$_t"/}"
        fi ;;
    esac
    CWDTAG="${E}[92m📁 ${CWDSHORT}${E}[0m  |  "
  fi

  # 💰 the harness's cost is cumulative; this turn is the delta from the last paint.
  # Cache line: "<last cumulative cost> <cost baseline> <duration baseline ms>".
  CCACHE="${TMPDIR:-/tmp}/claude-statusline-cost-$SID"
  PREV=""; BASE_COST=""; BASE_DUR=""
  [ -f "$CCACHE" ] && read -r PREV BASE_COST BASE_DUR < "$CCACHE" 2>/dev/null
  if [ -n "$PREV" ] && [ -z "$BASE_COST" ]; then BASE_COST=0; BASE_DUR=0; fi
  [ -z "$BASE_COST" ] && BASE_COST="$COST"
  [ -z "$BASE_DUR" ]  && BASE_DUR="$DUR_MS"
  [ -z "$PREV" ]      && PREV="$BASE_COST"
  printf '%s %s %s\n' "$COST" "$BASE_COST" "$BASE_DUR" > "$CCACHE" 2>/dev/null
  DELTA=$(awk -v c="$COST" -v p="$PREV" 'BEGIN{d=c-p; if(d<0)d=0; printf "%.4f", d}')
  COST=$(awk -v c="$COST" -v b="$BASE_COST" 'BEGIN{d=c-b; if(d<0)d=0; printf "%.6f", d}')

  # ⏱
  DUR_MS=$(( ${DUR_MS%%.*} - ${BASE_DUR%%.*} )); [ "$DUR_MS" -lt 0 ] && DUR_MS=0
  SEC=$(( DUR_MS / 1000 )); MIN=$(( SEC / 60 )); SEC=$(( SEC % 60 ))

  # 🧩 context = the transcript's latest usage: input + cache read + cache creation.
  CTX=0
  if [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ]; then
    CTX=$(tail -n 160 "$TRANSCRIPT" | jq -rR 'fromjson? | .message.usage | select(.!=null)
          | ((.input_tokens//0)+(.cache_read_input_tokens//0)+(.cache_creation_input_tokens//0))' 2>/dev/null | tail -n 1)
  fi
  [ -z "$CTX" ] && CTX=0
  # The limit: CLAUDE_CTX_LIMIT, else the window Claude Code reports for this session
  # (context_window.context_window_size), else a guess from the model id for an older
  # Claude Code that does not send it (bc-4udnh).
  LIMIT="${CLAUDE_CTX_LIMIT:-}"
  case "$LIMIT" in ''|*[!0-9]*) LIMIT="$(j '.context_window.context_window_size // empty')" ;; esac
  case "$LIMIT" in ''|0|*[!0-9]*) LIMIT="" ;; esac
  if [ -z "$LIMIT" ]; then
    case "$MID $MODEL" in *1m*|*1M*) LIMIT=1000000 ;; *) LIMIT=200000 ;; esac
  fi
  PCT=$(awk -v c="$CTX" -v l="$LIMIT" 'BEGIN{if(l<=0)l=1; p=c*100.0/l; if(p>999)p=999; printf "%d", p}')
  human() { awk -v n="$1" 'BEGIN{ if(n>=1000000) printf "%.2fM", n/1000000; else if(n>=1000) printf "%dk", int(n/1000+0.5); else printf "%d", n }'; }

  # The alert: steady amber, then blinking (terminal-dependent) black-on-yellow, then
  # white-on-red when a new session beats compacting.
  SOON=${CLAUDE_SOON_PCT:-65}; COMPACT=${CLAUDE_COMPACT_PCT:-80}; FRESH=${CLAUDE_FRESH_PCT:-90}
  ALERT=""
  if   [ "$PCT" -ge "$FRESH" ];   then ALERT="  ${E}[5;1;97;41m ⚡ START FRESH SESSION ${E}[0m"
  elif [ "$PCT" -ge "$COMPACT" ]; then ALERT="  ${E}[5;1;30;43m ⚡ COMPACT NOW ${E}[0m"
  elif [ "$PCT" -ge "$SOON" ];    then ALERT="  ${E}[33m◔ compact soon${E}[0m"
  fi
  if   [ "$PCT" -ge "$COMPACT" ]; then TCOL="${E}[91m"
  elif [ "$PCT" -ge "$SOON" ];    then TCOL="${E}[33m"
  else                                 TCOL="${E}[32m"
  fi
  TOK="${TCOL}🧩 $(human "$CTX")/$(human "$LIMIT") (${PCT}%)${E}[0m"

  # Line 3: the last prompt, and whether the session is idle on it. The transcript's
  # mtime is only a self-heal, for a stamp the clear hook failed to remove.
  IDLE_STAMP="${TMPDIR:-/tmp}/claude-idle-$SID"
  IDLE_AT=""; [ -f "$IDLE_STAMP" ] && read -r IDLE_AT < "$IDLE_STAMP" 2>/dev/null
  case "$IDLE_AT" in ''|*[!0-9]*) IDLE_AT="" ;; esac
  TR_M=0; [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] && TR_M=$(smtime "$TRANSCRIPT")

  # The newest user entry a person typed — not a tool result, notification, slash-command
  # envelope or bare system-reminder, which all arrive wearing role "user". A message
  # sent mid-turn rides in the tool-result stream, so it is not seen until its turn ends.
  # Reminders come out by split, and the text is cut before the whitespace gsub: jq's gsub
  # on a pasted 3 MB prompt held a core for over 40s, on every repaint (bc-qx3dz).
  LASTQ=""
  if [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ]; then
    LASTQ=$(reverse "$TRANSCRIPT" 2>/dev/null | jq -rR '
      fromjson?
      | select(.type=="user") | select(.isMeta != true)
      | (if (.message.content|type)=="string" then .message.content
         elif (.message.content|type)=="array" and (.message.content[0].type=="text") then .message.content[0].text
         else empty end)
      | select(startswith("<task-notification>") == false)
      | select(startswith("<command-name>") == false)
      | select(startswith("<command-message>") == false)
      | select(startswith("<local-command") == false)
      | select(startswith("[SYSTEM NOTIFICATION") == false)
      | select(startswith("<system-reminder>") == false)
      | select(startswith("Caveat:") == false)
      | split("</system-reminder>")
      | (.[:-1] | map(split("<system-reminder>") | if length > 1 then .[0] else (.[0] // "") + "</system-reminder>" end)) + .[-1:]
      | join("") | .[0:4000]
      | gsub("\\s+"; " ")
      | select(length > 0)' 2>/dev/null | head -1)
  fi
  QMAX=${CLAUDE_LASTQ_CHARS:-104}
  [ ${#LASTQ} -gt "$QMAX" ] && LASTQ="${LASTQ:0:$QMAX}…"

  LINE3=""
  STALE_AFTER=${CLAUDE_IDLE_STALE_SECS:-45}
  if [ -n "$IDLE_AT" ] && [ "$TR_M" -le $(( IDLE_AT + STALE_AFTER )) ]; then
    ISEC=$(( $(date +%s) - IDLE_AT )); [ "$ISEC" -lt 0 ] && ISEC=0
    ID=$(( ISEC / 86400 )); IH=$(( ISEC / 3600 )); IM=$(( (ISEC % 3600) / 60 )); IS=$(( ISEC % 60 ))
    if   [ "$ID" -gt 0 ]; then IDLE_H="${ID}d $(( IH % 24 ))h"
    elif [ "$IH" -gt 0 ]; then IDLE_H="${IH}h ${IM}m"
    elif [ "$IM" -gt 0 ]; then IDLE_H="${IM}m ${IS}s"
    else                       IDLE_H="${IS}s"
    fi
    if   [ "$ISEC" -ge 3600 ]; then ICOL="${E}[91m"
    elif [ "$ISEC" -ge 300 ];  then ICOL="${E}[33m"
    else                            ICOL="${E}[90m"
    fi
    LINE3="${ICOL}💤 idle ${IDLE_H}${E}[0m"
    [ -n "$LASTQ" ] && LINE3="${LINE3}${E}[90m · last: \"${LASTQ}\"${E}[0m"
  elif [ -n "$LASTQ" ]; then
    # No "answering:" label: a prompt with no idle time beside it already says so.
    LINE3="${E}[90m💬 \"${LASTQ}\"${E}[0m"
  fi

  NAMETAG=""; [ -n "$SESSNAME" ] && NAMETAG="${E}[1;95m📌 ${SESSNAME}${E}[0m  |  "
  BEADTAG=""; [ -n "$BC_BEADTAG" ] && BEADTAG="${BC_BEADTAG}  |  "
  BCTAG="";   [ -n "$BC_SEGMENT" ] && BCTAG="${BC_SEGMENT}  |  "
  printf '%s\n' "${BEADTAG}${NAMETAG}${CWDTAG}${E}[36m👤 ${ACCOUNT}${E}[0m"
  printf '%s%s  |  💰 +$%s · $%.2f  |  %s  |  ⏱ %dm %ds%s' "$BCTAG" "$MODEL" "$DELTA" "$COST" "$TOK" "$MIN" "$SEC" "$ALERT"
  [ -n "$LINE3" ] && printf '\n%s' "$LINE3"
  return 0
)

command -v jq >/dev/null 2>&1 || exit 0
# Segment off, or no beadcause config: the session lines still draw, without it.
if [ "${BEADCAUSE_STATUSLINE:-1}" = 0 ] || [ ! -f "$CFG" ]; then
  [ "$SESSION_LINES" = 1 ] && session_paint "" ""
  exit 0
fi

[ "$MODE" = paint ] && [ -z "$SID" ] && SID=$(printf '%s' "$INPUT" | jq -r '.session_id // empty' 2>/dev/null)

PORT=$(jq -r '.port // 4318' "$CFG" 2>/dev/null); [ -z "$PORT" ] && PORT=4318
BASE="http://127.0.0.1:$PORT"
_api_tok=$(jq -r '.token // ""' "$CFG" 2>/dev/null); [ -n "$_api_tok" ] || _api_tok=$(key_file api-token.key)
TOKEN_HDR="x-beadcause-token: $_api_tok"
CACHE="${TMPDIR:-/tmp}/beadcause-status-$PORT.json"
beadcache() { printf '%s/beadcause-bead-%s-%s.json' "${TMPDIR:-/tmp}" "$PORT" "$1"; }
# GNU first: GNU `stat -f '%m' f` is *filesystem* status of two files, `%m` and f — it
# exits 0 with a report, so a BSD-first chain never reaches the GNU form on Linux and the
# cache always reads stale. BSD `stat -c` is an illegal option, so this order falls through.
mtime() { stat -c '%Y' "$1" 2>/dev/null || stat -f '%m' "$1" 2>/dev/null || echo 0; }

# The merge-queue summary of a /api/queues answer, as jq definitions both refreshes splice
# into their programs: `qsum($qu; $ws; …)` counts only workspace $ws, or every workspace
# when $ws is "". MAX_ATTEMPTS in lib/mergebead.js is $max — an entry that has spent them
# all is stuck. No apostrophes in here: it is spliced into single-quoted programs.
QSUM_DEFS='
def epoch: (try (sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) catch null);
def red_link($slug; $base):
  ($slug[.key // .workspace] // "") as $repo
  | { workspace,
      url: (if .holdBead then "\($base)/v/\(.workspace)/\(.holdBead)"
            elif .runId and $repo != "" then "https://github.com/\($repo)/actions/runs/\(.runId)"
            elif .sha and $repo != "" then "https://github.com/\($repo)/commit/\(.sha)/checks"
            else "\($base)/prs" end) };
def qsum($qu; $ws; $slugs; $url; $max):
  ([$qu.repos[]? | select($ws == "" or .workspace == $ws) | .merge[]?]
   + [$qu.orphans[]? | select($ws == "" or .workspace == $ws)]) as $e
  | ($slugs + ([$qu.repos[]? | select(.repo) | {key: (.key // .workspace // ""), value: .repo}]
               | from_entries)) as $slug
  | [$qu.bases[]? | select(.state == "red") | select($ws == "" or .workspace == $ws)] as $red
  | {
      queue: ($e | length),
      stuck: ([$e[] | select((.attempts // 0) >= $max)] | length),
      redBases: [$red[].workspace],
      # Where the trouble on each red base is written down, so its name in the line is a
      # link: the hold bead if the queue filed one, else the failing run, else the checks
      # of that commit on GitHub, else the merge queue board.
      redLinks: [$red[] | red_link($slug; $url)],
      queuePartial: (($qu.errors // []) | length > 0),
      current: (
        ([$e[] | select(.stage != "queued" and .stage != "held")] | sort_by(.at // "") | .[0])
        // ($e | sort_by(.position // 1e9) | .[0])
        | if . == null then null else
            { number, label: (.stageLabel // .stage), url: (.url // ""),
              since: ((.at // null) | if . == null then null else epoch end) }
          end)
    };
'

# ------------------------------------------------- the workspace this folder belongs to
#
# ⏳ is the merge queue of the workspace the session's folder belongs to (bc-os9pt), not
# the whole machine's — and not necessarily this machine's: a workspace in
# `remoteWorkspaces` is served by another daemon (studio, for every personal workspace
# since 2026-11-17), and the local one has no queue for it at all.
#
# A folder belongs to workspace W when it is W's checkout or under it, the checkout being
# <root>/<W> with root = repos.<W>.root, else projectRoot — the rule red_slugs and the
# daemon use. Remote workspaces are tried first, then local ones; no match leaves the
# whole local queue, which is what the line showed before.
#
# Prints "<ws>\t<url>\t<token>": url and token are empty for a local workspace, and the
# whole line is empty for no match.
workspace_for() {
  local cwd="$1"
  [ -n "$cwd" ] || return 0
  jq -r --arg cwd "$cwd" --arg home "$HOME" '
    . as $c
    | def dir($w): (($c.repos[$w].root // $c.projectRoot // "") | sub("^~"; $home)) as $r
                   | if $r == "" then null else ($r | rtrimstr("/")) + "/" + $w end;
      def inside($w): dir($w) as $d | $d != null and ($cwd == $d or ($cwd | startswith($d + "/")));
    ( [ ($c.remoteWorkspaces // {}) | to_entries[] | select(inside(.key))
        | [.key, (.value.url // "" | rtrimstr("/")), (.value.token // "")] ]
    + [ ($c.workspaces // [])[] | select(.name and inside(.name)) | [.name, "", ""] ] )
    | (.[0] // empty) | @tsv' "$CFG" 2>/dev/null
}

# A remote workspace's queue, read from the daemon that serves it into its own cache:
# up, and qsum for that workspace alone. The rest of the line — ✋, ⚙, this session's
# bead — stays with the local daemon, which is the one that knows this machine's sessions.
remote_cache() { printf '%s/beadcause-queue-%s.json' "${TMPDIR:-/tmp}" "$1"; }

refresh_remote() {
  local ws="$1" url="$2" token="$3" out lock d now
  out=$(remote_cache "$ws"); lock="$out.lock"
  [ -n "$ws" ] && [ -n "$url" ] || return 0
  take_lock "$lock" || return 0
  d=$(mktemp -d "${TMPDIR:-/tmp}/beadcause-queue.XXXXXX") || { rmdir "$lock"; return 0; }
  trap "rm -rf '$d'; rmdir '$lock' 2>/dev/null" EXIT   # expanded now — see refresh()
  curl -s -m 8  "$url/api/health"                                  > "$d/health" &
  curl -s -m 25 -H "x-beadcause-token: $token" "$url/api/queues"   > "$d/queues" &
  wait
  now=$(date +%s)
  jq -n --rawfile health "$d/health" --rawfile queues "$d/queues" --arg ws "$ws" --arg url "$url" \
    --argjson now "$now" --argjson maxAttempts "${BEADCAUSE_MAX_ATTEMPTS:-3}" '
    '"$QSUM_DEFS"'
    def j: try fromjson catch null;
    ($health|j) as $h | ($queues|j) as $qu
    | { at: $now, url: $url, workspace: $ws,
        up: ($h.ok? == true or $qu.repos? != null) }
    + (if $qu.repos? != null then qsum($qu; $ws; {}; $url; $maxAttempts) else {} end)
  ' > "$d/new" 2>"${BEADCAUSE_STATUS_DEBUG:-/dev/null}" || return 0
  # A reading without a queue keeps the last good one, as the local cache does.
  if jq -e 'has("queue")' "$d/new" >/dev/null 2>&1 || [ ! -f "$out" ]; then
    mv "$d/new" "$out"
  else
    jq --slurpfile n "$d/new" '. + {up: $n[0].up}' "$out" > "$d/merged" && mv "$d/merged" "$out"
    touch "$out"
  fi
}

# One refresh per cache at a time. A lock older than two minutes belongs to a refresh
# that died, and is taken over.
take_lock() {
  mkdir "$1" 2>/dev/null && return 0
  [ -n "$(find "$1" -maxdepth 0 -mmin +2 2>/dev/null)" ] || return 1
  rmdir "$1" 2>/dev/null; mkdir "$1" 2>/dev/null
}

# {workspace: "owner/repo"} for every red base in a /api/queues answer, read off the
# checkout's origin. The checkout is <root>/<workspace>, where root is the config's
# repos.<ws>.root when it names one, else projectRoot — the same place the daemon looks.
red_slugs() {
  local out='{}' ws root dir u s
  for ws in $(jq -r '.bases[]? | select(.state == "red") | .workspace' "$1" 2>/dev/null); do
    root=$(jq -r --arg w "$ws" '.repos[$w].root // .projectRoot // empty' "$CFG" 2>/dev/null)
    [ -n "$root" ] || continue
    dir="${root/#\~/$HOME}/$ws"
    u=$(git -C "$dir" remote get-url origin 2>/dev/null) || continue
    s=$(printf '%s' "$u" | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')
    case "$s" in */*) out=$(jq -c --arg k "$ws" --arg v "$s" '.[$k] = $v' <<<"$out") ;; esac
  done
  printf '%s' "$out"
}

# ------------------------------------------------------------------ refresh

refresh() {
  local lock="$CACHE.lock" d now prefixes slugs
  take_lock "$lock" || return 0
  d=$(mktemp -d "${TMPDIR:-/tmp}/beadcause-status.XXXXXX") || { rmdir "$lock"; return 0; }
  # Expanded now, not at exit: $d and $lock are locals, and gone by the time an EXIT
  # trap runs — a single-quoted trap here ran `rmdir ""` and left every lock behind.
  trap "rm -rf '$d'; rmdir '$lock' 2>/dev/null" EXIT

  curl -s -m 8  "$BASE/api/health"                           > "$d/health" &
  curl -s -m 8  -H "$TOKEN_HDR" "$BASE/internal/router/state" > "$d/router" &
  curl -s -m 8  -H "$TOKEN_HDR" "$BASE/api/spaces"           > "$d/spaces" &
  curl -s -m 12 -H "$TOKEN_HDR" "$BASE/api/questions"        > "$d/questions" &
  curl -s -m 15 -H "$TOKEN_HDR" "$BASE/api/sessions"         > "$d/sessions" &
  curl -s -m 25 -H "$TOKEN_HDR" "$BASE/api/queues"           > "$d/queues" &

  # Each workspace's prefix is its Dolt database name — `bc` for beadcause. Read from
  # disk, because the daemon answers "which workspace" by name, not by prefix.
  prefixes=$(jq -r '.workspaces[]? | [.name, .dir] | @tsv' "$CFG" 2>/dev/null | while IFS=$'\t' read -r name dir; do
    p=$(jq -r '.dolt_database // empty' "$dir/metadata.json" 2>/dev/null)
    [ -n "$p" ] && jq -n --arg p "$p" --arg w "$name" --arg dir "$dir" '{($p): {ws: $w, dir: $dir}}'
  done | jq -s 'add // {}')
  [ -z "$prefixes" ] && prefixes='{}'
  wait

  # The GitHub slug of each red base, so its name can link to the failing checks.
  # /api/queues names a repo only while something is queued in it, so a red base with
  # an empty queue has to be read off its checkout. Only runs while a base is red.
  slugs=$(red_slugs "$d/queues")

  [ -f "$CACHE" ] && cp "$CACHE" "$d/prev" 2>/dev/null
  [ -f "$d/prev" ] || echo '{}' > "$d/prev"
  now=$(date +%s)

  # MAX_ATTEMPTS in lib/mergebead.js — an entry that has spent them all is stuck.
  jq -n \
    --rawfile health "$d/health" --rawfile router "$d/router" --rawfile spaces "$d/spaces" \
    --rawfile questions "$d/questions" --rawfile queues "$d/queues" --rawfile prev "$d/prev" \
    --rawfile sessions "$d/sessions" --argjson prefixes "$prefixes" --argjson slugs "$slugs" \
    --argjson now "$now" --arg url "$BASE" --argjson maxAttempts "${BEADCAUSE_MAX_ATTEMPTS:-3}" '
    def j: try fromjson catch null;
    def known: (split("-")[0] // "") as $p | $prefixes[$p] != null;
    '"$QSUM_DEFS"'
    def ids: [scan("(?<![A-Za-z0-9])[a-z0-9]{1,10}-[a-z0-9]{3,}(?:\\.[0-9]+)*")] | map(select(known));
    ($health|j) as $h | ($router|j) as $r | ($spaces|j) as $s
    | ($questions|j) as $q | ($queues|j) as $qu | ($sessions|j) as $ss | (($prev|j) // {}) as $p
    | ($r.router? != null) as $rok
    | ($qu.repos? != null) as $quok
    | {
        at: $now,
        url: $url,
        prefixes: $prefixes,
        # Any answer means it is up: on a busy machine /api/health can miss its window
        # while the others come back, and one slow reply is not an outage.
        up: ($h.ok? == true or $rok or ($s.spaces? != null) or ($q.summary? != null)),
        poisoned: (if $rok then $r.poisoned else null end),
        stale:    (if $rok then ($r.stale == true) else false end),
        serving:  (if $rok then ($r.serving != false) else true end),
        quiet:    [$s.spaces[]? | select(.quiet == true or .muted == true) | .name],
        ask:      (if $s.spaces? then ([$s.spaces[]?.count // 0] | add // 0) else $p.ask end),
        sessions: ($q.summary.sessions? // $p.sessions),
        # session id → its bead. The bead on the session row when it is one of ours
        # (that field can also hold a bare JIRA key), else the first of ours named in
        # the session name. NB: no apostrophes in here — this is a single-quoted string.
        beads: (if $ss.rows? then
                  [ $ss.rows[] | select(.sessionId)
                    | { key: .sessionId,
                        value: ((if (.bead // "" | known) then [.bead] else [] end) + (.name // "" | ids) | .[0]) }
                    | select(.value != null) ] | from_entries
                else ($p.beads // {}) end)
      }
    + (if $quok then
        qsum($qu; ""; $slugs; $url; $maxAttempts)
        # The same, per workspace, so a session can show the queue of the workspace its
        # folder belongs to, not the whole machine (bc-os9pt).
        + { byws: ([$qu.repos[]?.workspace // empty] | unique
                   | map({key: ., value: qsum($qu; .; $slugs; $url; $maxAttempts)}) | from_entries) }
       else
        ($p | {queue, stuck, redBases, redLinks, queuePartial, current, byws})
       end)
  ' > "$d/new" 2>"${BEADCAUSE_STATUS_DEBUG:-/dev/null}" && [ -s "$d/new" ] && mv "$d/new" "$CACHE"
}

# One bead's ticket: external_ref → a JIRA key, and the link to it. A ref that is a
# browse URL is its own link; a bare `jira-KEY` is linked through the workspace's
# `jira.url`, when bd is here to say what that is.
refresh_bead() {
  local id="$1" out lock ws dir ref key link site
  case "$id" in ''|*[!a-z0-9.-]*) return 0 ;; esac
  out=$(beadcache "$id"); lock="$out.lock"
  [ -f "$CACHE" ] || return 0
  ws=$(jq -r --arg p "${id%%-*}" '.prefixes[$p].ws // empty' "$CACHE" 2>/dev/null)
  dir=$(jq -r --arg p "${id%%-*}" '.prefixes[$p].dir // empty' "$CACHE" 2>/dev/null)
  [ -n "$ws" ] || return 0
  take_lock "$lock" || return 0
  trap "rmdir '$lock' 2>/dev/null" EXIT   # expanded now — see refresh()
  # From bd itself: the daemon's /api/bead does not carry external_ref. `.[0]?` because
  # bd show --json answers with an array of one; `.external_ref` for a bd that does not.
  ref=""
  if command -v bd >/dev/null 2>&1 && [ -n "$dir" ]; then
    ref=$(BEADS_DIR="$dir" bd show "$id" --json 2>/dev/null \
      | jq -r '(if type == "array" then .[0] else . end) | .external_ref // empty' 2>/dev/null)
  fi
  key=$(printf '%s' "$ref" | grep -oE '[A-Z][A-Z0-9]+-[0-9]+' | sed -n 1p)
  link=""
  if [ -n "$key" ]; then
    case "$ref" in
      http*) link="$ref" ;;
      *)
        if command -v bd >/dev/null 2>&1 && [ -n "$dir" ]; then
          site=$(BEADS_DIR="$dir" bd config get jira.url 2>/dev/null | sed -n 1p)
          case "$site" in http*) link="${site%/}/browse/$key" ;; esac
        fi ;;
    esac
  fi
  jq -n --arg id "$id" --arg ws "$ws" --arg key "$key" --arg link "$link" \
    '{id: $id, ws: $ws, jira: (if $key == "" then null else $key end), jiraUrl: (if $link == "" then null else $link end)}' \
    > "$out.tmp" && mv "$out.tmp" "$out"
}

# One branch's pull request: the newest one, of any state, whose head is that branch.
# Keyed by checkout and branch. $BEADCAUSE_STATUS_GH names the gh to run (tests).
pr_cache() { printf '%s/beadcause-pr-%s.json' "${TMPDIR:-/tmp}" "$(printf '%s\t%s' "$1" "$2" | cksum | cut -d' ' -f1)"; }
refresh_pr() {
  local dir="$1" head="$2" out lock gh ans
  [ -d "$dir" ] && [ -n "$head" ] || return 0
  out=$(pr_cache "$dir" "$head"); lock="$out.lock"
  take_lock "$lock" || return 0
  trap "rmdir '$lock' 2>/dev/null" EXIT   # expanded now — see refresh()
  gh="${BEADCAUSE_STATUS_GH:-gh}"
  if command -v "$gh" >/dev/null 2>&1 \
     && ans=$(cd "$dir" && "$gh" pr list --head "$head" --state all --limit 1 --json number,url,state 2>/dev/null) \
     && printf '%s' "$ans" | jq -e 'type == "array"' >/dev/null 2>&1; then
    printf '%s' "$ans" | jq -c '.[0] // {}' > "$out.tmp" && mv "$out.tmp" "$out"
  elif [ -f "$out" ]; then
    touch "$out"            # gh missing, signed out or offline: keep the last answer, back off
  else
    echo '{}' > "$out"
  fi
}

case "$MODE" in
  refresh)      refresh; exit 0 ;;
  refresh-bead) refresh_bead "$BEADARG"; exit 0 ;;
  refresh-pr)   refresh_pr "$BEADARG" "$PRHEAD"; exit 0 ;;
  # The url and token are looked up here rather than passed, so the token is never in
  # a process listing.
  refresh-remote)
    # Unit separator, not tab: tab is IFS whitespace, so `read` would collapse the empty
    # token column of a tokenFile-only entry and shift the file's name into _tok.
    IFS=$'\x1f' read -r _url _tok _tokfile < <(jq -r --arg w "$BEADARG" \
      '.remoteWorkspaces[$w] // empty | [(.url // "" | rtrimstr("/")), (.token // ""), (.tokenFile // "")] | join("\u001f")' "$CFG" 2>/dev/null)
    [ -n "${_tok:-}" ] || _tok=$(key_file "${_tokfile:-}")
    refresh_remote "$BEADARG" "${_url:-}" "${_tok:-}"; exit 0 ;;
esac

# ------------------------------------------------------------------- paint

E=$'\033'
link() { printf '\033]8;;%s\033\\%s\033]8;;\033\\' "$1" "$2"; }
FRESH=${BEADCAUSE_STATUS_FRESH:-20}
DEAD=${BEADCAUSE_STATUS_DEAD:-120}
BEAD_FRESH=${BEADCAUSE_BEAD_FRESH:-600}
NOW=$(date +%s)
AT=0; [ -f "$CACHE" ] && AT=$(mtime "$CACHE")

if [ $(( NOW - AT )) -ge "$FRESH" ] && command -v curl >/dev/null 2>&1; then
  ( nohup bash "$SELF" --refresh </dev/null >/dev/null 2>&1 & )
fi
LIVE=0; [ -f "$CACHE" ] && [ $(( NOW - AT )) -lt "$DEAD" ] && LIVE=1

# Which workspace's queue ⏳ shows: the one this session's folder belongs to (bc-os9pt).
# The folder is Claude Code's, when it piped its JSON; else --cwd; else where we run.
QCWD="$CWDARG"
[ -z "$QCWD" ] && [ -n "$INPUT" ] && QCWD=$(printf '%s' "$INPUT" | jq -r '.workspace.current_dir // .cwd // empty' 2>/dev/null)
[ -z "$QCWD" ] && QCWD="$PWD"
QWS=""; QURL=""
IFS=$'\t' read -r QWS QURL _ < <(workspace_for "$QCWD")
QCACHE=""
if [ -n "$QWS" ] && [ -n "$QURL" ]; then
  QCACHE=$(remote_cache "$QWS")
  QAT=0; [ -f "$QCACHE" ] && QAT=$(mtime "$QCACHE")
  if [ $(( NOW - QAT )) -ge "$FRESH" ] && command -v curl >/dev/null 2>&1; then
    ( nohup bash "$SELF" --refresh-remote "$QWS" </dev/null >/dev/null 2>&1 & )
  fi
  [ $(( NOW - QAT )) -ge "$DEAD" ] && QCACHE=""   # too old to claim anything
fi

# "<toplevel>\t<local branch>\t<upstream branch, remote stripped>" for a folder in a git
# checkout; nothing outside one. A detached HEAD has no branch.
git_heads() {
  local top="" br="" up=""
  command -v git >/dev/null 2>&1 && [ -d "$1" ] || return 0
  { read -r top; read -r br; } < <(git -C "$1" rev-parse --show-toplevel --abbrev-ref HEAD 2>/dev/null)
  [ -n "$top" ] || return 0
  [ "$br" = HEAD ] && br=""
  [ -n "$br" ] && up=$(git -C "$1" for-each-ref --format='%(upstream:lstrip=3)' "refs/heads/$br" 2>/dev/null)
  printf '%s\t%s\t%s\n' "$top" "${br:--}" "${up:--}"
}

# The ID block (bc-d7xwx) — the three ids a person flips between consoles looking for,
# always first on line 1, always in this order, always in one colour, each left out
# only when it does not exist:
#
#   🔖 bc-x1y · 🔀 #658 · 🎫 JIRA-6721
#
#   🔖 the bead: the daemon's session row, else the first id with one of your
#      workspaces' prefixes in the session name or the branch. The daemon cache is read
#      even when old: which bead a session is on does not go stale the way a queue does.
#   🔀 the pull request whose head is the folder's branch — its upstream's name when it
#      has one, since a worktree pushes `HEAD:<pr-branch>` from a `worktree-*` branch.
#      ✓ merged, ✗ closed. From `gh`, cached per branch, refreshed in the background
#      every BEADCAUSE_PR_FRESH seconds (300); never on main or master.
#   🎫 the JIRA key: the bead's external_ref, else the first KEY-123 in the branch or
#      the session name.
paint_bead() {
  local id="-" ws="-" url="-" bc bat key="" jurl="-" out="" top br up head names pc pat num purl pst pr
  IFS=$'\t' read -r top br up < <(git_heads "$QCWD")
  [ "$br" = - ] && br=""; [ "$up" = - ] && up=""
  head="${up:-$br}"
  names="$br $up $(session_name "$SID" "$(session_cfgdir "$(printf '%s' "$INPUT" | jq -r '.transcript_path // empty' 2>/dev/null)")")"

  if [ -f "$CACHE" ]; then
    IFS=$'\t' read -r id ws url < <(jq -r --arg s "$SID" --arg n "$names" '(.prefixes // {}) as $P
      | ((if $s == "" then null else .beads[$s]? end)
         // ([$n | scan("(?<![A-Za-z0-9])[a-z0-9]{1,10}-[a-z0-9]{3,}(?:\\.[0-9]+)*")]
             | map(select($P[split("-")[0]] != null)) | .[0])) as $b
      | if $b == null then ["-", "-", "-"]
        else [$b, ($P[$b | split("-")[0]].ws // "-"), (.url // "-")] end | @tsv' "$CACHE" 2>/dev/null)
  fi
  if [ -n "$id" ] && [ "$id" != "-" ]; then
    [ "$url" = "-" ] && url="$BASE"
    out="🔖 $id"; [ "$ws" != "-" ] && out="$(link "$url/v/$ws/$id" "🔖 $id")"
    bc=$(beadcache "$id"); bat=0; [ -f "$bc" ] && bat=$(mtime "$bc")
    if [ $(( NOW - bat )) -ge "$BEAD_FRESH" ] && command -v curl >/dev/null 2>&1; then
      ( nohup bash "$SELF" --refresh-bead "$id" </dev/null >/dev/null 2>&1 & )
    fi
    [ -f "$bc" ] && IFS=$'\t' read -r key jurl < <(jq -r '[(.jira // "-"), (.jiraUrl // "-")] | @tsv' "$bc" 2>/dev/null)
    [ "$key" = - ] && key=""
  fi

  case "$head" in ''|main|master) ;; *)
    pc=$(pr_cache "$top" "$head"); pat=0; [ -f "$pc" ] && pat=$(mtime "$pc")
    if [ $(( NOW - pat )) -ge "${BEADCAUSE_PR_FRESH:-300}" ]; then
      ( nohup bash "$SELF" --refresh-pr "$top" "$head" </dev/null >/dev/null 2>&1 & )
    fi
    if [ -f "$pc" ]; then
      IFS=$'\t' read -r num purl pst < <(jq -r '[(.number // "-"), (.url // "-"), (.state // "-")] | @tsv' "$pc" 2>/dev/null)
      if [ -n "$num" ] && [ "$num" != - ]; then
        pr="🔀 #$num"; [ "$purl" != - ] && pr="$(link "$purl" "$pr")"
        case "$pst" in MERGED) pr="$pr ✓" ;; CLOSED) pr="$pr ✗" ;; esac
        out="${out:+$out · }$pr"
      fi
    fi ;;
  esac

  if [ -z "$key" ]; then
    jurl="-"
    key=$(printf ' %s ' "$names" | grep -oE '[^A-Za-z0-9][A-Z][A-Z0-9]+-[1-9][0-9]*' | cut -c2- \
          | grep -vE '^(UTF|SHA|ISO|RFC|CVE|HTTP|TLS|SSL|MD|AES|PR|P)-' | sed -n 1p)
  fi
  if [ -n "$key" ]; then
    if [ "$jurl" != "-" ]; then out="${out:+$out · }$(link "$jurl" "🎫 $key")"; else out="${out:+$out · }🎫 $key"; fi
  fi
  [ -n "$out" ] && printf '%s' "${E}[93m${out}${E}[0m"
  return 0
}

paint_daemon() {
  if [ "$LIVE" != 1 ]; then
    printf '%s%s' "$(link "$BASE" "${E}[90m○${E}[0m")" "${E}[90m beadcause …${E}[0m"
    return 0
  fi
  # One jq, tab-separated, so a paint is a single parse of the cache. Empty fields
  # become "-", because read collapses consecutive tabs.
  local UP URL POI STALE SERV QUIET ASK SESS Q STUCK PART RED CN CURL_ CLAB CSINCE OUT QS CUR CS
  IFS=$'\t' read -r UP URL POI STALE SERV QUIET ASK SESS Q STUCK PART RED CN CURL_ CLAB CSINCE < <(
    jq -r '[ (.up|tostring), .url, (.poisoned // ""), (.stale|tostring), (.serving|tostring),
             ((.quiet // [])|length|tostring), ((.ask // "")|tostring), ((.sessions // "")|tostring),
             ((.queue // "")|tostring), ((.stuck // 0)|tostring), ((.queuePartial // false)|tostring),
             ((.redLinks // [] | map("\(.workspace)=\(.url)")) as $l
              | if ($l|length) > 0 then ($l|join(" ")) else ((.redBases // [])|join(",")) end),
             ((.current.number // "")|tostring), (.current.url // ""), (.current.label // ""),
             ((.current.since // "")|tostring) ]
           | map(if . == "" or . == null then "-" else tostring end) | @tsv' "$CACHE" 2>/dev/null)
  v() { [ "$1" = "-" ] && echo "" || echo "$1"; }
  URL=$(v "$URL"); POI=$(v "$POI"); ASK=$(v "$ASK"); SESS=$(v "$SESS"); Q=$(v "$Q"); RED=$(v "$RED")
  CN=$(v "$CN"); CURL_=$(v "$CURL_"); CLAB=$(v "$CLAB"); CSINCE=$(v "$CSINCE")
  [ -z "$URL" ] && URL="$BASE"

  # ⏳ and the red bases for this folder's workspace alone (bc-os9pt): from the remote
  # cache when another daemon serves it, else from the local cache's per-workspace part.
  # QURL is where ⏳ and #N link — the daemon whose queue it is.
  local QSRC="" QSEL="" QUP=true QBASE="$URL"
  if [ -n "$QWS" ] && [ -n "$QURL" ]; then
    QBASE="$QURL"
    if [ -n "$QCACHE" ]; then QSRC="$QCACHE"; QSEL='.'; else Q=""; CN=""; RED=""; fi
  elif [ -n "$QWS" ]; then
    QSRC="$CACHE"; QSEL='if .byws then (.byws[$w] // {queue: 0}) else null end'
  fi
  if [ -n "$QSRC" ]; then
    local QLINE
    QLINE=$(jq -r --arg w "$QWS" "($QSEL) as \$q | if \$q == null then empty else [
             (if \$q.up == false then \"false\" else \"true\" end),
             ((\$q.queue // \"\")|tostring), ((\$q.stuck // 0)|tostring), ((\$q.queuePartial // false)|tostring),
             ((\$q.redLinks // [] | map(\"\(.workspace)=\(.url)\")) | join(\" \")),
             ((\$q.current.number // \"\")|tostring), (\$q.current.url // \"\"), (\$q.current.label // \"\"),
             ((\$q.current.since // \"\")|tostring) ]
           | map(if . == \"\" or . == null then \"-\" else tostring end) | @tsv end" "$QSRC" 2>/dev/null)
    if [ -n "$QLINE" ]; then
      IFS=$'\t' read -r QUP Q STUCK PART RED CN CURL_ CLAB CSINCE <<<"$QLINE"
      Q=$(v "$Q"); RED=$(v "$RED"); CN=$(v "$CN"); CURL_=$(v "$CURL_"); CLAB=$(v "$CLAB"); CSINCE=$(v "$CSINCE")
      # A reading from a daemon that is down is not news about what it is merging.
      [ "$QUP" = false ] && { CN=""; RED=""; }
    fi
  fi

  if [ "$UP" != true ]; then
    printf '%s' "$(link "$URL" "${E}[91m●${E}[0m") ${E}[91mbeadcause down${E}[0m"; return 0
  # Every trouble word links to where that trouble is written down (bc-i2np7).
  elif [ -n "$POI" ] || [ "$STALE" = true ] || [ "$SERV" = false ]; then
    OUT="$(link "$URL" "${E}[33m●${E}[0m") $(link "$URL/#releases" "${E}[33mstale build${E}[0m")"
  elif [ -n "$RED" ]; then
    # RED is "ws=url ws=url" from redLinks, or a bare "ws,ws" from a cache written
    # before redLinks existed — then the name links to the PRs board, which says why.
    local REDS="" BE BW BL
    for BE in ${RED//,/ }; do
      BW="${BE%%=*}"; BL="$URL/prs"
      [ "$BE" != "$BW" ] && BL="${BE#*=}"
      REDS="${REDS:+$REDS, }$(link "$BL" "${E}[33m${BW}${E}[0m")"
    done
    OUT="$(link "$URL" "${E}[33m●${E}[0m") ${E}[33mmain red:${E}[0m $REDS"
  else
    OUT="$(link "$URL" "${E}[92m●${E}[0m")"
  fi
  [ -n "$QUIET" ] && [ "$QUIET" != 0 ] && OUT="$OUT 🌙"
  if [ "$QUP" = false ]; then
    # The daemon that serves this workspace is not answering; say so rather than show 0.
    OUT="$OUT $(link "$QBASE/prs" "${E}[91m⏳?${E}[0m")"
  elif [ -n "$Q" ]; then
    QS="⏳$Q"; [ "$PART" = true ] && QS="$QS?"
    # /prs is the PRs board; its "Merge queue" subtab has no address of its own.
    OUT="$OUT $(link "$QBASE/prs" "$QS")"
    # Beside ⏳, not inside it: OSC 8 links do not nest.
    [ "${STUCK:-0}" -gt 0 ] 2>/dev/null && OUT="$OUT $(link "$QBASE/prs" "${E}[91m($STUCK stuck)${E}[0m")"
  fi
  if [ -n "$CN" ]; then
    CUR="$(link "${CURL_:-$QBASE}" "#$CN")"
    [ -n "$CLAB" ] && CUR="$CUR ${CLAB%% —*}"
    if [ -n "$CSINCE" ]; then
      CS=$(( NOW - CSINCE )); [ "$CS" -lt 0 ] && CS=0
      if [ "$CS" -ge 3600 ]; then CUR="$CUR $(( CS / 3600 ))h$(( CS % 3600 / 60 ))m"
      else CUR="$CUR $(( CS / 60 ))m"; fi
    fi
    OUT="$OUT · $CUR"
  fi
  [ -n "$ASK" ] && OUT="$OUT · $(link "$URL" "✋$ASK")"
  [ -n "$SESS" ] && OUT="$OUT · ⚙$SESS"
  printf '%s' "$OUT"
}

case "$MODE" in
  segment) paint_daemon ;;
  bead)    paint_bead ;;
  *)
    B=$(paint_bead)
    if [ "$SESSION_LINES" = 1 ]; then
      session_paint "$B" "$(paint_daemon)"
    else
      [ -n "$B" ] && printf '%s  |  ' "$B"
      paint_daemon
    fi ;;
esac
