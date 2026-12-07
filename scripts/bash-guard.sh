#!/usr/bin/env bash
# bash-guard.sh — refuse the shell commands this setup forbids, at the moment they are typed.
#
# A PreToolUse hook for the Bash tool. scripts/install.sh wires it into
# ~/.claude/settings.json on every host, worker hosts included — every rule below is a
# mistake an unattended session makes (lib/claudehooks.js, bc-ip8t0.24). It does not
# replace a ~/.claude/hooks/bash-guard.sh of your own; both can run:
#
#   "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command",
#     "command": "bash \"<checkout>/scripts/bash-guard.sh\"" }] }]
#
# ## Why a hook rather than prose
#
# Every rule below used to live only as a sentence in a memory or a CLAUDE.md, which is
# advice a session follows when it happens to remember it (bc-lca3m.2's audit). A deny is
# the one channel whose text the model is guaranteed to read, at exactly the moment it
# matters, so each reason says what to do instead rather than only "no".
#
#   deny  gh auth switch                     flips every other session's active account
#   deny  gh run rerun        (in beadcause) re-tests the old merge SHA, not the branch
#   deny  bd init             (in a git checkout, without --skip-agents) overwrites CLAUDE.md
#   deny  bd jira sync        (bare, or --push) — only --pull or --dry-run
#   deny  bd create -l human  without --parent — a question must sit under an effort (bc-or3e3)
#   deny  git clean -x / -X   (in ~/initech.dev/architecture) deletes the live cl- DB
#   deny  BEADS_DOLT_SHARED_SERVER=<on>      as an assignment, export or env argument
#   warn  "…`…`…" passed to bd / b7e-say / beadcause-memory — backticks expand, text drops
#
# ## Matched on the command word, not the raw string
#
# The command is split into simple commands the way the shell would — quotes, `;` `&&`
# `||` `|` `&` newlines, `$(`, backticks, comments and heredoc bodies — and each rule looks
# at the command word and its arguments. So `bd comment x "never run gh auth switch"` and
# a heredoc that quotes `git clean -fdx` pass, and `cd ~/initech.dev/architecture &&
# git clean -fdx` does not. Known gap: a `$(…)` *inside double quotes* is not looked into.
#
# ## Spawn-free on the fast path, and it fails open
#
# This runs before every Bash call in every session. The payload is read with the `read`
# builtin and screened with a bash regex; only a command that mentions one of the trigger
# words pays for one `jq`. No jq, no command, anything odd: exit 0 and say nothing — the
# failure mode is "the refusal is missing", never "the shell is blocked".
#
# test/bashguard.mjs feeds it payloads and checks every rule both bites and stays quiet.

set -uo pipefail
# Arrays are expanded as ${a[@]+"${a[@]}"}: under set -u, bash 3.2 (macOS /bin/bash, and
# GitHub's hosted macOS runners) treats an empty array as unbound and exits 1 (bc-x79kq.11).

payload=""
IFS= read -r -d '' payload || true

# ── fast path: no trigger word anywhere in the payload, no process spawned ────────────
# (\n and \t too: in the JSON, a command on its own line follows a literal backslash-n.)
trig='(^|[^[:alnum:]_-]|\\[nt])(gh[[:space:]]|bd[[:space:]]|git[[:space:]].*clean|b7e-say|beadcause-memory)|BEADS_DOLT_SHARED_SERVER'
[[ $payload =~ $trig ]] || exit 0

command -v jq >/dev/null 2>&1 || exit 0
{ IFS= read -r -d '' CMD && IFS= read -r -d '' CWD; } < <(
  printf '%s' "$payload" | jq -j '(.tool_input.command // ""), "\u0000", (.cwd // ""), "\u0000"' 2>/dev/null
) || exit 0
[ -n "$CMD" ] || exit 0
[ -n "$CWD" ] || CWD=$PWD

DENY=""
WARN=""

# ── helpers ──────────────────────────────────────────────────────────────────────────
expand_path() { # <path> <base> → absolute, ~ expanded, . and .. folded
  local p=$1 base=$2
  case $p in
    "~") p=$HOME ;;
    "~/"*) p=$HOME/${p#"~/"} ;;
    /*) ;;
    *) p=$base/$p ;;
  esac
  local -a out=() parts
  local part
  IFS=/ read -r -a parts <<<"$p"
  for part in ${parts[@]+"${parts[@]}"}; do
    case $part in
      "" | .) ;;
      ..) ((${#out[@]})) && unset 'out[${#out[@]}-1]' ;;
      *) out+=("$part") ;;
    esac
  done
  local IFS=/
  printf '/%s' ${out[@]+"${out[*]}"}
}

under() { [[ $1 == "$2" || $1 == "$2"/* ]]; }

in_git_checkout() {
  local d=$1
  while :; do
    [ -e "$d/.git" ] && return 0
    [[ -z $d || $d == / ]] && return 1
    d=${d%/*}
  done
}

in_beadcause() {
  local d=$1 part
  local -a parts
  IFS=/ read -r -a parts <<<"$d"
  for part in ${parts[@]+"${parts[@]}"}; do
    [[ $part == beadcause || $part == beadcause-wt-* ]] && return 0
  done
  return 1
}

deny() { [ -n "$DENY" ] || DENY=$1; }
warn() { WARN+="${WARN:+ }$1"; }

dolt_shared_on() { # <NAME=value word>
  [[ $1 == BEADS_DOLT_SHARED_SERVER=* ]] || return 1
  local v=${1#*=}
  [[ -n $v && $v != 0 && $v != false && $v != no && $v != off ]]
}
# A copy of NO_EFFORT_HELP in lib/homing.js — this is shell; test/bashguard.mjs pins the two.
NO_EFFORT_REASON='Every question (a bead labelled human) must sit under an effort, or the Inbox files it under "Unhomed questions" where nobody working that effort sees it. Pass --parent <effort>: the epic or P0 this question is for. To find it: bd show <the bead you are working> and take its parent (or the one above that), or list the open efforts with bd list --type=epic --status=open and bd list --priority=0 --status=open. If the question parks a bead (blocks it), use the effort ABOVE that bead, never the bead itself: bd refuses an epic blocked by its own child.'
DOLT_REASON="BEADS_DOLT_SHARED_SERVER is never turned on here — it points bd at a shared Dolt server that is not this setup's. Leave it unset and let bd use the workspace's own database (BEADS_DIR)."

# ── one simple command: W[] are its words, WB[i]=1 when word i had a backtick in "…" ──
ECWD=$CWD
check_segment() {
  local -a w=(${W[@]+"${W[@]}"}) wb=(${WB[@]+"${WB[@]}"})
  local n=${#w[@]} i=0
  ((n)) || return 0

  while ((i < n)) && [[ ${w[i]} =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do
    dolt_shared_on "${w[i]}" && deny "$DOLT_REASON"
    ((i++))
  done
  # wrappers that put the real command further along
  while ((i < n)); do
    case ${w[i]##*/} in
      env)
        ((i++))
        while ((i < n)) && [[ ${w[i]} == -* || ${w[i]} =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do
          dolt_shared_on "${w[i]}" && deny "$DOLT_REASON"
          ((i++))
        done ;;
      sudo | command | exec | nohup | time | nice | builtin)
        ((i++))
        while ((i < n)) && [[ ${w[i]} == -* ]]; do ((i++)); done ;;
      timeout)
        ((i++))
        while ((i < n)) && [[ ${w[i]} == -* ]]; do ((i++)); done
        ((i++)) ;; # the duration
      *) break ;;
    esac
  done
  ((i < n)) || return 0

  local cmd=${w[i]##*/}
  local -a args=("${w[@]:i+1}") argb=("${wb[@]:i+1}")
  local a k

  case $cmd in
    export | declare | typeset | local | readonly)
      for a in ${args[@]+"${args[@]}"}; do dolt_shared_on "$a" && deny "$DOLT_REASON"; done ;;
    cd | pushd)
      local to=""
      for a in ${args[@]+"${args[@]}"}; do [[ $a == -* ]] || { to=$a; break; }; done
      [[ $to == "-" ]] && return 0
      ECWD=$(expand_path "${to:-$HOME}" "$ECWD") ;;
  esac

  # backticks in a double-quoted argument to the tools that take prose
  case $cmd in
    bd | b7e-say | beadcause-memory)
      for k in ${argb[@]+"${!argb[@]}"}; do
        if [[ ${argb[k]} == 1 ]]; then
          warn "A double-quoted argument to $cmd contains backticks, which bash ran as command substitution — that text was silently dropped or replaced. Re-check what landed, and pass prose with backticks in single quotes or via a quoted heredoc (<<'EOF')."
          break
        fi
      done ;;
  esac

  # positional words after the global flags, and the flags themselves
  local -a pos=() flags=()
  local dir=$ECWD repo=""
  k=0
  while ((k < ${#args[@]})); do
    a=${args[k]}
    case $cmd:$a in
      gh:-R | gh:--repo) repo=${args[k+1]:-}; ((k += 2)); continue ;;
      gh:--repo=*) repo=${a#*=} ;;
      git:-C | bd:-C | bd:--directory) dir=$(expand_path "${args[k+1]:-.}" "$dir"); ((k += 2)); continue ;;
      bd:--directory=*) dir=$(expand_path "${a#*=}" "$dir") ;;
      git:-c) ((k += 2)); continue ;;
      *:-*) flags+=("$a") ;;
      *) pos+=("$a") ;;
    esac
    ((k++))
  done
  has_flag() { local f; for f in ${flags[@]+"${flags[@]}"}; do [[ $f == "$1" ]] && return 0; done; return 1; }
  # bd create … with `human` among its labels and no --parent (bc-or3e3). Reads the raw
  # args, because a flag's value lands in pos[] above. `-l`/`--labels`/`--label`, spaced or
  # `=`, comma-separated. A `--parent` with any non-empty value passes — `$(…)` included,
  # which this cannot evaluate; an empty one (`--parent=`, `--parent ""`) does not.
  bd_create_loose_question() {
    local j=0 a v human=0 parent=0
    while ((j < ${#args[@]})); do
      a=${args[j]}; v=""
      case $a in
        -l | --labels | --label) v=${args[j+1]:-}; ((j++)) ;;
        -l=* | --labels=* | --label=*) v=${a#*=} ;;
        --parent) [[ -n ${args[j+1]:-} ]] && parent=1; ((j++)) ;;
        --parent=*) [[ -n ${a#*=} ]] && parent=1 ;;
      esac
      [[ ,$v, == *,human,* ]] && human=1
      ((j++))
    done
    ((human && !parent))
  }

  case $cmd in
    gh)
      if [[ ${pos[0]:-} == auth && ${pos[1]:-} == switch ]]; then
        deny "gh auth switch changes the active account for every session on this machine, not just this one — another session's gh calls flip under it. Pick the account per call instead: GH_TOKEN=\$(gh auth token --user <account>) gh <command>."
      elif [[ ${pos[0]:-} == run && ${pos[1]:-} == rerun ]]; then
        local here=1
        if [ -n "$repo" ]; then [[ $repo == */beadcause || $repo == beadcause ]] || here=0
        else in_beadcause "$dir" || here=0; fi
        ((here)) && deny "gh run rerun in beadcause re-tests the OLD merge SHA, not the branch as it is now, so a green rerun proves nothing about what will merge. Bring main into the branch (or push a commit) to get a fresh run on the real merge."
      fi ;;
    bd)
      if [[ ${pos[0]:-} == init ]] && ! has_flag --skip-agents && in_git_checkout "$dir"; then
        deny "bd init inside a git checkout writes its agent instructions over the repo's own CLAUDE.md/AGENTS.md. Create a workspace with bd-newws instead (or, for a throwaway tracker, bd init --skip-agents outside any checkout)."
      elif [[ ${pos[0]:-} == create || ${pos[0]:-} == new ]] && bd_create_loose_question; then
        deny "$NO_EFFORT_REASON"
      elif [[ ${pos[0]:-} == jira && ${pos[1]:-} == sync ]] && ! has_flag --dry-run; then
        if has_flag --push; then
          deny "bd jira sync --push writes beads into Jira, and push_prefix is only a seatbelt, not a permission. Nothing here pushes to Jira; use bd jira sync --pull, or --dry-run to preview."
        elif ! has_flag --pull; then
          deny "A bare bd jira sync pushes as well as pulls — and nothing here pushes to Jira. Say the direction: bd jira sync --pull (or --dry-run to preview)."
        fi
      fi ;;
    git)
      if [[ ${pos[0]:-} == clean ]] && under "$dir" "$HOME/northwind.dev/architecture"; then
        for a in ${flags[@]+"${flags[@]}"}; do
          if [[ $a != --* && $a == -*[xX]* ]]; then
            deny "git clean $a in ~/northwind.dev/architecture deletes ignored files — and the live cl- beads database is one of them. Drop -x/-X (git clean -fd leaves ignored files alone), or remove the specific paths you mean."
            break
          fi
        done
      fi ;;
  esac
}

# ── split the command into simple commands ───────────────────────────────────────────
W=()
WB=()
word=""
inword=0
wbq=0
HEREDOCS=() # pending heredoc delimiters, "-" prefixed for <<-

endword() {
  if ((inword)); then W+=("$word"); WB+=("$wbq"); fi
  word=""; inword=0; wbq=0
}
endseg() { endword; check_segment; W=(); WB=(); }

s=$CMD
n=${#s}
i=0
q=""
while ((i < n)); do
  c=${s:i:1}
  if [[ $q == "'" ]]; then
    if [[ $c == "'" ]]; then q=""; else word+=$c; fi
    ((i++)); continue
  fi
  if [[ $q == '"' ]]; then
    case $c in
      \\) word+=${s:i+1:1}; ((i += 2)); continue ;;
      '"') q="" ;;
      '`') wbq=1; word+=$c ;;
      *) word+=$c ;;
    esac
    ((i++)); continue
  fi
  case $c in
    "'" | '"') q=$c; inword=1 ;;
    \\)
      if [[ ${s:i+1:1} == $'\n' ]]; then ((i++)); else word+=${s:i+1:1}; inword=1; ((i++)); fi ;;
    ' ' | $'\t') endword ;;
    '#')
      if ((inword)); then word+=$c
      else rest=${s:i}; line=${rest%%$'\n'*}; ((i += ${#line})); continue; fi ;;
    '&')
      if { ((i > 0)) && [[ ${s:i-1:1} == [\<\>] ]]; } || [[ ${s:i+1:1} == '>' ]]; then word+=$c; inword=1
      else endseg; fi ;;
    ';' | '|' | '(' | ')' | '`' | '{' | '}')
      if [[ $c == '{' || $c == '}' ]] && ((inword)); then word+=$c; else endseg; fi ;;
    '<')
      if [[ ${s:i:3} == '<<<' ]]; then endword; ((i += 3)); continue
      elif [[ ${s:i:2} == '<<' ]]; then
        endword; ((i += 2))
        strip=""
        [[ ${s:i:1} == - ]] && { strip=-; ((i++)); }
        while [[ ${s:i:1} == [\ $'\t'] ]]; do ((i++)); done
        delim=""
        while ((i < n)); do
          d=${s:i:1}
          case $d in
            ' ' | $'\t' | $'\n' | ';' | '&' | '|' | '<' | '>' | '(' | ')') break ;;
            "'" | '"' | \\) ;;
            *) delim+=$d ;;
          esac
          ((i++))
        done
        [ -n "$delim" ] && HEREDOCS+=("$strip$delim")
        continue
      else endword; fi ;;
    '>') endword ;;
    $'\n')
      endseg
      # skip the bodies of any heredocs opened on the line just ended
      for hd in ${HEREDOCS[@]+"${HEREDOCS[@]}"}; do
        tabs=0; [[ $hd == -* ]] && { tabs=1; hd=${hd#-}; }
        while ((i + 1 < n)); do
          rest=${s:i+1}; line=${rest%%$'\n'*}
          ((i += ${#line} + 1))
          cmp=$line
          ((tabs)) && while [[ $cmp == $'\t'* ]]; do cmp=${cmp#$'\t'}; done
          [[ $cmp == "$hd" ]] && break
        done
      done
      HEREDOCS=() ;;
    *) word+=$c; inword=1 ;;
  esac
  ((i++))
done
endseg

if [ -n "$DENY" ]; then
  jq -n --arg r "$DENY" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:("bash-guard: " + $r)}}'
elif [ -n "$WARN" ]; then
  jq -n --arg r "$WARN" '{systemMessage:("bash-guard: " + $r), hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:("bash-guard: " + $r)}}'
fi
exit 0
