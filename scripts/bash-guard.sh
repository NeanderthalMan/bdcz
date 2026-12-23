#!/usr/bin/env bash
# bash-guard.sh — refuse the shell commands this setup forbids, at the moment they are typed.
#
# A PreToolUse hook for the Bash tool. scripts/install.sh wires it into
# ~/.claude/settings.json on every host, worker hosts included — every rule below is a
# mistake an unattended session makes (lib/claudehooks.js, bc-ip8t0.24). The hard-reset
# and pattern-kill rules came from a hand-made ~/.claude/hooks/bash-guard.sh on one Mac
# (bc-tnd4y.1); a ~/.claude/hooks/bash-guard.sh of your own is never replaced, and both run:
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
#   deny  git reset --hard    without its own -C <path>, or with one whose checkout is on main/master
#   deny  pkill / killall     naming a beadcause gate, or a gate pattern fed to xargs kill
#                             or to kill $(…) / kill `…` / kill $var assigned from one
#   deny  gh auth switch                     flips every other session's active account
#   deny  gh run rerun        (in beadcause) re-tests the old merge SHA, not the branch
#   deny  bd init             (in a git checkout, without --skip-agents) overwrites CLAUDE.md
#   deny  bd jira sync        (bare, or --push) — only --pull or --dry-run
#   deny  bd create -l human  without --parent — a question must sit under an effort (bc-or3e3)
#   deny  git clean -x / -X   (in ~/initech.dev/architecture) deletes the live cl- DB
#   deny  BEADS_DOLT_SHARED_SERVER=<on>      as an assignment, export or env argument
#   deny  bd update --notes   (unless BD_REPLACE_NOTES=1) replaces the notes; --append-notes adds
#   deny  grep … -- PAT … -x  an option after `--` is a FILE name, so the filter never applies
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
trig='(^|[^[:alnum:]_-]|\\[nt])(gh[[:space:]]|bd[[:space:]]|git[[:space:]].*(clean|reset)|b7e-say|beadcause-memory|pkill|killall|xargs[[:space:]]|kill[[:space:]][^;&|]*(\$\(|`)|[A-Za-z_][A-Za-z0-9_]*=[\\"]{0,2}(\$\(|`)|[efgu]?grep([[:space:]][^|;&]*)?[[:space:]]--[[:space:]])|BEADS_DOLT_SHARED_SERVER'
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
DEP_TARGET_REASON="bd dep add target looks like captured command output (whitespace, 'warning:', or a \$(… 2>&1) substitution). bd's stderr warning once became a dependency's external target and the blocked bead was dispatched (bc-xl7n.447). Put the id in a variable from stdout only — id=\$(bd create … --silent) — or read it with --json, then run: bd dep add <issue> <depends-on>, and check it with bd dep list <issue>."
CAPTURE_REASON="This captures a new bead's id from bd create (or bd q) with stderr merged into the capture (2>&1, |& or &>), so a bd warning such as 'warning: beads.role not configured' lands in the variable in place of the id. That is how a warning became a dependency's target and a blocked bead was dispatched (bc-xl7n.447). Capture stdout only, as id=\$(bd create … --silent), and let stderr reach the terminal."
NOTES_REASON="bd update --notes REPLACES the bead's existing notes (bd only warns afterwards), so whatever an earlier session wrote there is gone. To add to them, use --append-notes. If replacing them really is what you mean, put BD_REPLACE_NOTES=1 in front of the command."
DOLT_REASON="BEADS_DOLT_SHARED_SERVER is never turned on here — it points bd at a shared Dolt server that is not this setup's. Leave it unset and let bd use the workspace's own database (BEADS_DIR)."

# A beadcause gate as a process-list pattern names EVERY session's gate on this machine.
GATE_RE='b7e-gate|bin/b7e|beadcause-gate'
GATE_PRODUCER=0 # some simple command lists processes matching GATE_RE
XARGS_KILL=0    # and some simple command is xargs … kill
KILL_SUBST=0    # >0 while inside a $(…) or `…` that is an argument of kill
KILL_GATE=0     # a gate producer ran inside one of those
OPENS=0         # the character ending this simple command opens a substitution
KILL_OPENS=0    # … and the simple command it ends is a kill
KILL_LIST=0     # inside a kill's argument list: from the kill until a ; & | or newline
KILL_SEG=0      # check_segment just saw a kill
GATE_VARS=" "   # names assigned from a gate producer, space-padded: " p pids "
PVARS=()        # parallel to PSTACK: the name a $(…) is assigned to, or ""
BTVAR=""        # … and for an open `…`
# Substitution levels for the capture rule (bc-xl7n.447): LVL counts the open ( and `,
# CAPC[LVL] says a bd create ran at that level and CAPM[LVL] that stderr was merged there.
LVL=0
CAPC=(0)
CAPM=(0)
GATE_PRODUCER_RE='(^|[^[:alnum:]_-])(pgrep|ps|[ef]?grep|awk)[[:space:]]'

# GATE_RE against the text as written and with [ and ] stripped, so the grep
# self-exclusion idiom '[b]7e-gate' is still a gate (bc-tnd4y.29.2).
gate_match() {
  local s=${1//[][]/}
  [[ $1 =~ $GATE_RE || $s =~ $GATE_RE ]]
}
# a gate producer ran: every variable a substitution around it is being assigned to now
# holds a gate pid list
note_gate_vars() {
  local v
  for v in ${PVARS[@]+"${PVARS[@]}"} "$BTVAR"; do
    [[ -n $v && $GATE_VARS != *" $v "* ]] && GATE_VARS+="$v "
  done
  return 0
}

# ── one simple command: W[] are its words, WB[i]=1 when word i had a backtick in "…" ──
ECWD=$CWD
check_segment() {
  local -a w=(${W[@]+"${W[@]}"}) wb=(${WB[@]+"${WB[@]}"})
  local n=${#w[@]} i=0 replace_notes=0
  ((n)) || return 0

  while ((i < n)) && [[ ${w[i]} =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do
    dolt_shared_on "${w[i]}" && deny "$DOLT_REASON"
    [[ ${w[i]} == BD_REPLACE_NOTES=1 ]] && replace_notes=1
    ((i++))
  done
  # A bare assignment (no command after it) rewrites the variable: it holds a gate pid
  # list afterwards only if its value is a substitution of a gate producer.
  if ((i == n)); then
    local an av
    for an in "${w[@]}"; do
      av=${an#*=}; an=${an%%=*}
      GATE_VARS=${GATE_VARS/ $an / }
      if [[ $av == *'$('* || $av == *'`'* ]] && [[ $av =~ $GATE_PRODUCER_RE ]] && gate_match "$av"; then
        GATE_VARS+="$an "
      fi
    done
    return 0
  fi
  # wrappers that put the real command further along
  while ((i < n)); do
    case ${w[i]##*/} in
      env)
        ((i++))
        while ((i < n)) && [[ ${w[i]} == -* || ${w[i]} =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do
          dolt_shared_on "${w[i]}" && deny "$DOLT_REASON"
          [[ ${w[i]} == BD_REPLACE_NOTES=1 ]] && replace_notes=1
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
  local a k v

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
  local dir=$ECWD repo="" gitc=""
  k=0
  while ((k < ${#args[@]})); do
    a=${args[k]}
    case $cmd:$a in
      gh:-R | gh:--repo) repo=${args[k+1]:-}; ((k += 2)); continue ;;
      gh:--repo=*) repo=${a#*=} ;;
      git:-C) gitc+="${args[k+1]:-} "; dir=$(expand_path "${args[k+1]:-.}" "$dir"); ((k += 2)); continue ;;
      bd:-C | bd:--directory) dir=$(expand_path "${args[k+1]:-.}" "$dir"); ((k += 2)); continue ;;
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
  # bd dep add <a> <b> whose target is captured command output (bc-xl7n.447): a $(…) or
  # backtick that redirects stderr into stdout, or a word with whitespace or 'warning:' in it.
  # The same test as edgeTargetProblem in lib/edgetarget.js: whitespace, or warning:/error:
  # in any case. A word that is a substitution ("$(…)", `…`) is not judged on its spaces,
  # since what it captures is the capture rule's business. --blocked-by=/--depends-on= carry
  # a target after the = (bd treats them as the positional target).
  bd_dep_add_bad_target() {
    local j lc
    local cap=$'bd[[:space:]]+dep[[:space:]]+add[^;&|\n]*(\\$\\(|`)[^)`\n]*2>&1'
    [[ $CMD =~ $cap ]] && return 0
    for j in ${pos[@]+"${pos[@]}"} ${flags[@]+"${flags[@]}"}; do
      case $j in
        --blocked-by=* | --depends-on=*) j=${j#*=} ;;
        -*) continue ;;
      esac
      lc=$(printf '%s' "$j" | tr '[:upper:]' '[:lower:]')
      [[ $lc == *warning:* || $lc == *error:* ]] && return 0
      [[ $j == *'$('* || $j == *'`'* ]] && continue
      [[ $j == *[[:space:]]* ]] && return 0
    done
    return 1
  }
  replaces_notes() {
    local f
    for f in ${flags[@]+"${flags[@]}"}; do [[ $f == --notes || $f == --notes=* ]] && return 0; done
    return 1
  }
  # grep … -- PATTERN … -x: `--` ends option parsing, so an option after the pattern is
  # read as a file name and the filter it was meant to be silently does not apply (bc-uytt).
  # The word straight after `--` is the pattern and may itself start with a dash; a lone
  # `-` is stdin.
  grep_option_after_dashdash() {
    local j=0 a
    while ((j < ${#args[@]})) && [[ ${args[j]} != -- ]]; do ((j++)); done
    ((j < ${#args[@]})) || return 1
    for a in "${args[@]:j+2}"; do
      [[ $a == -?* ]] && { GREP_BAD=$a; return 0; }
    done
    return 1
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
      elif [[ ${pos[0]:-} == create || ${pos[0]:-} == new || ${pos[0]:-} == q ]] && ((LVL)); then
        CAPC[LVL]=1
      elif [[ ${pos[0]:-} == dep && ${pos[1]:-} == add ]] && bd_dep_add_bad_target; then
        deny "$DEP_TARGET_REASON"
      elif [[ ${pos[0]:-} == update ]] && ((!replace_notes)) && replaces_notes; then
        deny "$NOTES_REASON"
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
      fi
      # git reset --hard: the checkout it hits has to be named on the command itself. A Bash
      # call's cwd goes back to the primary directory between calls, so on 2026-08-24 a bare
      # reset meant for a worktree rewound local main in the main checkout instead — and
      # every check run afterwards printed what a correct reset would have, because the
      # target sha was an ancestor of main.
      if [[ ${pos[0]:-} == reset ]] && has_flag --hard; then
        if [ -z "$gitc" ]; then
          deny "'git reset --hard' without its own '-C <path>'. A Bash call's cwd goes back to the primary directory between calls, so a bare reset meant for a worktree lands on the main checkout — that once rewound local main, and every check afterwards printed what a correct reset would have. Run it as 'git -C <absolute path to the checkout> reset --hard <sha>', and confirm the target first with 'git -C <path> rev-parse --abbrev-ref HEAD': the branch NAME is what tells two checkouts apart; the sha often does not. If the aim is only to bring a clean worktree up to date, run 'b7e-fresh --reset' instead."
        elif [[ $gitc == *'$'* || $gitc == *'`'* ]]; then
          deny "This 'git reset --hard' names its checkout through a variable or a substitution, so nothing can tell which checkout it would hit. Pass the resolved absolute path to -C instead."
        else
          local branch
          branch=$(git -C "$dir" rev-parse --abbrev-ref HEAD 2>/dev/null) || branch=""
          if [ -z "$branch" ]; then
            deny "Cannot read the current branch of '$dir', so nothing can tell whether this 'git reset --hard' would rewind main. Check the path, then run it again."
          elif [[ $branch == main || $branch == master ]]; then
            deny "'$dir' is on '$branch'. A hard reset there rewinds the shared checkout everything else on this machine reads. If you meant a worktree, pass its path to -C and check it with 'git -C <path> rev-parse --abbrev-ref HEAD' first. If '$branch' really has to move, do it deliberately and say so — this guard will not."
          fi
        fi
      fi ;;
    pkill | killall)
      for a in ${args[@]+"${args[@]}"}; do
        if gate_match "$a"; then
          deny "A pattern kill ($cmd) naming a beadcause gate matches EVERY session's gate on this machine, not just this one's — this repo runs many worker sessions at once, and exactly this command once killed another session's run at 297/403 suites. Read the pid from the run's own 'log: /tmp/beadcause-gate-<pid>.log' line, confirm it with 'ps -p <pid>', and kill that one pid: 'kill <pid>'."
          break
        fi
      done ;;
    pgrep | ps | grep | egrep | awk)
      for a in ${args[@]+"${args[@]}"}; do
        gate_match "$a" && { GATE_PRODUCER=1; ((KILL_SUBST)) && KILL_GATE=1; note_gate_vars; }
      done ;;
    xargs)
      for a in ${args[@]+"${args[@]}"}; do [[ ${a##*/} == kill ]] && XARGS_KILL=1; done ;;
  esac

  # A case of its own: grep is also a process-list producer above, and one arm per command.
  case $cmd in
    grep | egrep | fgrep | ggrep | ugrep)
      if grep_option_after_dashdash; then
        deny "In this $cmd, '--' ends option parsing, so '$GREP_BAD' after the pattern is read as a FILE name and the filter silently does not apply (bc-uytt). Move the options before '--', or drop the '--'."
      fi ;;
  esac

  # kill $(pgrep -f b7e-gate) is pgrep | xargs kill written the other way (bc-tnd4y.14.4).
  # Unquoted, the splitter cuts the substitution into simple commands of its own, so this
  # only says that one opens here; the producer inside it sets KILL_GATE. Inside double
  # quotes it stays one word, and is read here.
  case $cmd in
    kill)
      KILL_SEG=1
      for a in ${args[@]+"${args[@]}"}; do
        if [[ $a == *'$('* || $a == *'`'* ]] && [[ $a =~ $GATE_PRODUCER_RE ]] && gate_match "$a"; then
          KILL_GATE=1
        fi
        # kill $p where p was assigned from a gate producer (bc-tnd4y.28)
        if [[ $GATE_VARS != " " && $a == *'$'* ]]; then
          for v in $GATE_VARS; do
            [[ $a =~ [$][{]?${v}([^[:alnum:]_]|$) ]] && KILL_GATE=1
          done
        fi
      done ;;
  esac
}

# ── split the command into simple commands ───────────────────────────────────────────
W=()
WB=()
word=""
inword=0
wbq=0
HEREDOCS=() # pending heredoc delimiters, "-" prefixed for <<-
PSTACK=""   # one char per open (: 1 when it is kill's $(…), else 0
INBT=0      # inside an unquoted `…`
BTK=0       # … that is an argument of kill

endword() {
  if ((inword)); then W+=("$word"); WB+=("$wbq"); fi
  word=""; inword=0; wbq=0
}
endseg() {
  endword; KILL_SEG=0; check_segment
  # a kill outside any substitution keeps its argument list open until a ; & | or newline
  ((KILL_SEG)) && [ -z "$PSTACK" ] && ((!INBT)) && KILL_LIST=1
  W=(); WB=()
}
# A substitution level opens or closes. Closing one where a bd create ran and stderr was
# merged is denied. The create bit passes up a level, so $( (bd create x) 2>&1 ) is caught
# too. Asked of the whole level, because in $(bd create x |& tail -1) the merge belongs to
# the pipe, not to bd's own simple command.
lvl_open() { ((LVL++)); CAPC[LVL]=0; CAPM[LVL]=0; return 0; }
lvl_close() {
  ((LVL)) || return 0
  ((CAPC[LVL] && CAPM[LVL])) && deny "$CAPTURE_REASON"
  ((CAPC[LVL])) && CAPC[LVL-1]=1
  ((LVL--))
  return 0
}
# stderr merged into stdout inside a substitution: 2>&1, |&, &>
merged() { ((LVL)) && CAPM[LVL]=1; return 0; }
# the end of a command list: kill's argument list is over (inside a substitution it is not)
boundary() { [ -z "$PSTACK" ] && ((!INBT)) && KILL_LIST=0; return 0; }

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
      [[ ${s:i+1:1} == '>' ]] && merged
      ((i > 1)) && [[ ${s:i-2:2} == '2>' && ${s:i+1:1} == 1 ]] && merged
      if { ((i > 0)) && [[ ${s:i-1:1} == [\<\>] ]]; } || [[ ${s:i+1:1} == '>' ]]; then word+=$c; inword=1
      else endseg; boundary; fi ;;
    ';' | '|' | '(' | ')' | '`' | '{' | '}')
      if [[ $c == '{' || $c == '}' ]] && ((inword)); then word+=$c
      else
        # Track substitutions only as far as the kill rule needs: which ( or ` opened one
        # that is an argument of kill, so the gate producer inside it can be told apart
        # from one after it (kill $(cat pid); pgrep -af b7e-gate is fine).
        # A substitution opening while a kill's argument list is open is kill's, wherever
        # in the list it falls: kill $(cat p) $(pgrep -f b7e-gate) (bc-tnd4y.29.1).
        OPENS=0; AVAR=""
        case $c in
          '(')
            [[ $word == *'$' ]] && OPENS=1
            [[ $word =~ ^([A-Za-z_][A-Za-z0-9_]*)=\$$ ]] && AVAR=${BASH_REMATCH[1]} ;;
          '`')
            ((INBT)) || OPENS=1
            [[ $word =~ ^([A-Za-z_][A-Za-z0-9_]*)=$ ]] && AVAR=${BASH_REMATCH[1]} ;;
        esac
        [[ $c == '|' && ${s:i+1:1} == '&' ]] && merged
        endseg
        KILL_OPENS=0
        ((OPENS && KILL_LIST)) && KILL_OPENS=1
        case $c in
          '(') lvl_open; PSTACK+=$KILL_OPENS; PVARS+=("$AVAR"); ((KILL_OPENS)) && ((KILL_SUBST++)) ;;
          ')')
            lvl_close
            if [ -n "$PSTACK" ]; then
              [[ ${PSTACK:${#PSTACK}-1} == 1 ]] && ((KILL_SUBST--))
              PSTACK=${PSTACK%?}
              unset 'PVARS[${#PVARS[@]}-1]'
            fi ;;
          '`')
            if ((INBT)); then
              lvl_close; INBT=0; ((BTK)) && ((KILL_SUBST--)); BTK=0; BTVAR=""
            else
              lvl_open; INBT=1; BTK=$KILL_OPENS; BTVAR=$AVAR; ((BTK)) && ((KILL_SUBST++))
            fi ;;
        esac
        OPENS=0
        [[ $c == ';' || $c == '|' ]] && boundary
      fi ;;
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
      endseg; boundary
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
# Asked of the whole command, because in `pgrep -f b7e-gate | xargs kill` the pattern and
# the kill are different simple commands.
if ((GATE_PRODUCER && XARGS_KILL)); then
  deny "Feeding a beadcause gate pattern into 'xargs kill' is the same machine-wide kill as pkill: it takes every session's gate, not just this one's. Take the pid from the run's own 'log:' line and 'kill <pid>'."
fi
# The capture rule again for a substitution inside double quotes (id="$(bd create … 2>&1)"),
# which the tokenizer reads as plain text and so never opens a level for.
QCAP=$'"[^"]*(\\$\\(|`)[[:space:]]*([^[:space:]")`]+[[:space:]]+)*bd[[:space:]]+(create|new|q)[[:space:]][^")`]*(2>&1|\\|&|&>)'
[[ $CMD =~ $QCAP ]] && deny "$CAPTURE_REASON"
if ((KILL_GATE)); then
  deny "'kill \$(pgrep … gate)' (with backticks, or through a variable: p=\$(pgrep … gate); kill \$p) is the same machine-wide kill as pkill: the substitution lists every session's gate on this machine, not just this one's. Take the pid from the run's own 'log: /tmp/beadcause-gate-<pid>.log' line, confirm it with 'ps -p <pid>', and 'kill <pid>'."
fi

if [ -n "$DENY" ]; then
  jq -n --arg r "$DENY" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:("bash-guard: " + $r)}}'
elif [ -n "$WARN" ]; then
  jq -n --arg r "$WARN" '{systemMessage:("bash-guard: " + $r), hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:("bash-guard: " + $r)}}'
fi
exit 0
