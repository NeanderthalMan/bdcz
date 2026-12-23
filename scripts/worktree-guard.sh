#!/usr/bin/env bash
# worktree-guard.sh — keep concurrent Claude sessions out of each other's way.
#
# Two modes, both wired into Claude Code's user settings by lib/claudehooks.js
# (scripts/install.sh, and the backend's refresh at every promotion):
#
#   report   SessionStart  — print where this session is, so a session that has drifted
#                            into the main checkout, or into somebody else's worktree, is
#                            obvious on the first screen instead of at ship time.
#   guard    PreToolUse    — DENY Edit/Write against the main checkout of a repo that
#            (Write|Edit|    uses the .claude/worktrees/ workflow, and against a worktree
#             NotebookEdit)  whose lock names a LIVE pid that is not this session's, with
#                            a reason telling the agent to make a worktree of its own.
#
# The rule the guard exists to serve is "your OWN worktree, claimed by YOU", and until
# bc-tstol it enforced only the first half of that — not the main checkout. On 2026-08-30
# a handoff opened its successor inside a still-live predecessor's locked worktree; the
# successor got no denial, and a SessionStart line that affirmatively told it the worktree
# was its own, because "<- you" was chosen by directory alone. Two sessions then committed
# to one branch out of one index. Both halves are fixed here: the deny below compares the
# lock's pid to this process's ancestry, and so does the banner.
#
# A STALE lock is deliberately NOT a denial. That is the prunable case — the session that
# held it is gone, the worktree is inherited or swept, and it has to stay editable. So is
# a lock with no "pid <n>" in it: cannot tell is permissive.
#
# A repo opts in simply by having a .claude/worktrees directory in its main checkout.
# Every other repo, and every path outside a git repo, is left alone. A worktree that lives
# elsewhere (a sibling directory) is still a worktree of that repo and is judged by its lock.
#
# Why a hook can do this at all: hooks cannot relocate the agent's working directory,
# so nothing here *creates* a worktree — EnterWorktree is agent-invoked. But a
# PreToolUse deny is a hard stop on the first edit, which is the moment that matters.
#
# Portable on purpose (bc-tnd4y.1): macOS /bin/bash 3.2 and BSD ps, Linux bash 5 and procps
# ps alike — only `ps -p`, `ps -o ppid=` and `ps -o lstart=`, which both have. Needs git
# 2.31+ (--path-format) and jq; without jq it says nothing and the edit goes ahead.
# test/foreignworktree.mjs runs it against real worktrees and real pids.

set -uo pipefail

MODE="${1:-report}"
command -v jq >/dev/null 2>&1 || exit 0

# Paths under the main checkout that are legitimately edited there, never in a
# worktree: handoffs are written to the main repo on purpose, and the ship/prune
# machinery reads its own config. Matched against the repo-relative path.
allowlisted() {
  case "$1" in
    .claude/*|CLAUDE.md|.gitignore) return 0 ;;
    *) return 1 ;;
  esac
}

# Echo "<repo toplevel>|<main checkout root>" for a directory, or nothing.
repo_roots() {
  local dir="$1" top common
  top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || return 1
  common=$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 1
  printf '%s|%s\n' "$top" "$(dirname "$common")"
}

# The pid out of a worktree lock reason, or nothing. EnterWorktree writes
# "claude session <name> (pid 56422 start Sat Aug 29 21:18:39 2026)", b7e-branch writes
# "b7e-branch pid <n>"; older ones say only "claude session <name>" and some are written by
# other tooling entirely. Anything without a literal "pid <n>" is unreadable rather than
# absent, so it yields nothing and every caller treats that as "cannot tell" — which is the
# permissive direction, on purpose.
lock_pid() {
  local reason="$1" pid
  case "$reason" in *"pid "*) ;; *) return 0 ;; esac
  pid="${reason##*pid }"; pid="${pid%% *}"; pid="${pid%%)*}"; pid="${pid%%$'\n'*}"
  [[ "$pid" =~ ^[0-9]+$ ]] && printf '%s\n' "$pid"
}

# Is $1 somewhere in this process's parent chain? The lock names the *claude* process and
# the hook runs as a descendant of it (claude -> shell -> this script), so "is it my
# ancestor" is the question — `$$` never equals the lock pid and comparing them would deny
# every session its own worktree. Bounded, because a pid cycle would hang the hook.
is_ancestor() {
  local want="$1" p="$$" hops=0
  while [ -n "$p" ] && [ "$p" != 0 ] && [ "$p" != 1 ] && [ "$hops" -lt 40 ]; do
    [ "$p" = "$want" ] && return 0
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
    hops=$((hops+1))
  done
  return 1
}

# The pid of the live session holding <worktree dir>'s lock, when that session is not this
# one. Empty for an unlocked worktree, an unparseable lock, a stale lock, or our own.
foreign_lock_pid() {
  local dir="$1" gitdir pid
  gitdir=$(git -C "$dir" rev-parse --path-format=absolute --git-dir 2>/dev/null) || return 0
  [ -r "$gitdir/locked" ] || return 0
  pid=$(lock_pid "$(cat "$gitdir/locked" 2>/dev/null)")
  [ -n "$pid" ] || return 0
  ps -p "$pid" >/dev/null 2>&1 || return 0     # stale — prunable, and must stay editable
  is_ancestor "$pid" && return 0               # our own claim
  printf '%s\n' "$pid"
}

# Deepest existing ancestor of a path — Write targets need not exist yet.
existing_dir() {
  local p="$1"
  [ -d "$p" ] || p=$(dirname "$p")
  while [ ! -d "$p" ] && [ "$p" != "/" ]; do p=$(dirname "$p"); done
  printf '%s\n' "$p"
}

# ── guard ────────────────────────────────────────────────────────────────────
if [ "$MODE" = guard ]; then
  payload=$(cat)
  file=$(printf '%s' "$payload" | jq -r '.tool_input.file_path // .tool_input.notebook_path // empty' 2>/dev/null)
  [ -n "$file" ] || exit 0
  case "$file" in /*) ;; *) file="$PWD/$file" ;; esac

  roots=$(repo_roots "$(existing_dir "$file")") || exit 0
  top=${roots%%|*}
  main=${roots##*|}

  # Repo does not use the worktree workflow → not our business.
  [ -d "$main/.claude/worktrees" ] || exit 0

  # Already in a worktree — but whose? bc-tstol. Only a lock naming a LIVE pid that is not
  # in this process's ancestry is a denial; unlocked, unreadable and stale all pass.
  if [ "$top" != "$main" ]; then
    other=$(foreign_lock_pid "$top")
    [ -n "$other" ] || exit 0
    lockdir=$(git -C "$top" rev-parse --path-format=absolute --git-dir 2>/dev/null)
    lock=$(cat "$lockdir/locked" 2>/dev/null)
    since=$(ps -o lstart= -p "$other" 2>/dev/null | sed 's/^ *//; s/ *$//')
    jq -nc --arg rel "${file#"$top"/}" --arg wt "${top##*/}" --arg pid "$other" \
           --arg since "$since" --arg lock "$lock" '{
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: (
          "Blocked: \($rel) is inside worktree \($wt), which is LOCKED BY ANOTHER LIVE SESSION — " +
          "pid \($pid)" + (if $since == "" then "" else ", started \($since)" end) +
          (if $lock == "" then "" else ", lock reads \"\($lock)\"" end) + ". " +
          "You have not claimed this worktree. Two sessions in one worktree share " +
          "one index and one branch, and their edits cannot be split apart afterwards (bc-utyr, bc-tstol). " +
          "Call EnterWorktree (or the worktree command this repo documents) to create a NEW, " +
          "uniquely-named worktree of your own (slug from the task plus a short unique tag, e.g. " +
          "hero-openings-a3f) and edit there. If you believe that session is gone, `ps -p \($pid)` " +
          "says otherwise — a stale lock is never blocked. If you were sent into this worktree " +
          "deliberately, say that it is held by pid \($pid) and let the person who sent you decide: " +
          "do not take the lock, unlock it, or edit around this by absolute path."
        )
      }
    }'
    exit 0
  fi

  rel=${file#"$main"/}
  allowlisted "$rel" && exit 0

  jq -nc --arg rel "$rel" --arg main "$main" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: (
        "Blocked: \($rel) is in the MAIN CHECKOUT of \($main), which several sessions share. " +
        "Call EnterWorktree (or the worktree command this repo documents) to create a NEW, " +
        "uniquely-named worktree (slug from the task plus a short unique tag, e.g. hero-openings-a3f), " +
        "run `b7e-fresh` there (`b7e-fresh --reset` if it says behind) rather than a hand-written git log and reset, " +
        "then edit there. " +
        "Never reuse or edit another session'"'"'s worktree by path. " +
        "Only .claude/** (handoffs, settings), CLAUDE.md and .gitignore may be edited in the main checkout."
      )
    }
  }'
  exit 0
fi

# ── report ───────────────────────────────────────────────────────────────────
roots=$(repo_roots "$PWD") || exit 0
top=${roots%%|*}
main=${roots##*|}
[ -d "$main/.claude/worktrees" ] || exit 0

branch=$(git -C "$top" rev-parse --abbrev-ref HEAD 2>/dev/null)
head=$(git -C "$top" rev-parse --short HEAD 2>/dev/null)

# Whether the worktree this session came up in belongs to somebody else. Asked once, here,
# and used for the banner — the banner and the old "<- you" mark disagreed before bc-tstol,
# and the combination read as a positive assertion that a sibling's lock was ours.
MINE_FOREIGN=""
[ "$top" = "$main" ] || MINE_FOREIGN=$(foreign_lock_pid "$top")

if [ "$top" = "$main" ]; then
  text="⚠ MAIN CHECKOUT — $branch @ $head. No worktree entered yet.
  Call EnterWorktree (or the worktree command this repo documents) for a NEW uniquely-named worktree before the first edit;
  Edit/Write in the main checkout is blocked until you do (except .claude/**, CLAUDE.md, .gitignore)."
elif [ -n "$MINE_FOREIGN" ]; then
  text="⛔ worktree ${top##*/} — $branch @ $head — LOCKED BY ANOTHER LIVE SESSION (pid $MINE_FOREIGN).
  You have not claimed this worktree — you were started in it. Edit/Write here is DENIED.
  Call EnterWorktree for a NEW uniquely-named worktree of your own before the first edit."
else
  text="✓ worktree ${top##*/} — $branch @ $head"
fi

jq -nc --arg t "$text" '{
  systemMessage: $t,
  hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: $t }
}'
