#!/usr/bin/env bash
# worktree-setup.sh — the new-worktree chores a session used to be asked to remember.
#
# Wired by lib/claudehooks.js (bc-xfjr7) on two events:
#
#   bash "<checkout>/scripts/worktree-setup.sh" enter   PostToolUse(EnterWorktree)
#   bash "<checkout>/scripts/worktree-setup.sh" start   SessionStart
#
# Each chore is silent when there is nothing to do, and every one of them used to be a
# sentence in a CLAUDE.md or a memory that a session followed only when it remembered:
#
#  1. **Stale base.** Claude Code's EnterWorktree branches from origin/main, which on a
#     busy day is behind local main. If the worktree is clean, on a `worktree-*` branch
#     (EnterWorktree's own naming) and HEAD is a strict ancestor of local main, it is
#     fast-forwarded (--ff-only, so nothing can be lost). **Only on `enter`**: at
#     SessionStart the worktree may be a resumed session's, already pushed as a PR
#     branch, and moving it would drag main's commits into that PR. A base that is
#     behind but cannot be moved (changes, another branch name, start mode) only warns;
#     a branch with commits of its own is work in progress and says nothing.
#  2. **node_modules.** A linked worktree of a Node project has none, so a pre-commit
#     hook that runs lint-staged dies. Symlink the main checkout's and add
#     `/node_modules` to the shared info/exclude — a `node_modules/` ignore pattern does
#     not match a symlink, and an untracked symlink invites `git add .`. The note says it
#     is the main checkout's install, because an install run in the worktree changes it.
#  3. **A relative core.hooksPath that only exists in the main checkout.** `husky` (via
#     a package manager's install) writes `core.hooksPath=.husky/_`, relative and
#     untracked. Git resolves a relative hooksPath inside each worktree, where `.husky/_`
#     does not exist, so every hook is silently skipped there. Whatever the path is, if
#     it is relative, missing in this worktree and present in the main checkout, it is
#     rewritten to the main checkout's absolute path (shared config: one fix covers every
#     worktree). A relative path to a tracked hooks directory exists in every worktree
#     and is left alone.
#  4. **(start only) env.BEADS_DIR in Claude Code's settings.** It is injected into every
#     session whatever its directory, so beads land in the wrong tracker. Warn.
#
# Reports through hookSpecificOutput.additionalContext. Fails open: a chore that cannot
# run is skipped, and the script always exits 0. test/worktreesetup.mjs drives it.
set -uo pipefail

mode=${1:-start}
input=$(cat 2>/dev/null) || input='{}'
notes=()
command -v jq >/dev/null 2>&1 || exit 0

wt=""
if [ "$mode" = enter ]; then
  # EnterWorktree's response names the worktree's path; take the first absolute path in
  # it that is a git work tree. Its shape is not documented, so look at every string.
  while IFS= read -r p; do
    [ -n "$p" ] && [ -d "$p" ] && { wt=$p; break; }
  done < <(printf '%s' "$input" | jq -r '[.tool_response | .. | strings | scan("/[^\\s\"'"'"'`]+")] | .[]' 2>/dev/null)
fi
[ -n "$wt" ] || wt=$(printf '%s' "$input" | jq -r '.cwd // empty' 2>/dev/null)
[ -n "$wt" ] || wt=$PWD

top=$(git -C "$wt" rev-parse --show-toplevel 2>/dev/null) || top=""
if [ -n "$top" ]; then
  common=$(cd "$top" && cd "$(git rev-parse --git-common-dir)" 2>/dev/null && pwd -P) || common=""
  gitdir=$(cd "$top" && cd "$(git rev-parse --git-dir)" 2>/dev/null && pwd -P) || gitdir=""
  main=${common%/.git}

  # 3. a relative hooksPath that resolves only in the main checkout
  hp=$(git -C "$top" config --get core.hooksPath 2>/dev/null) || hp=""
  if [ -n "$hp" ] && [ -n "$main" ] && [ "$main" != "$common" ] && [ "${hp#/}" = "$hp" ] && [ "${hp#\~}" = "$hp" ] \
     && [ ! -d "$top/$hp" ] && [ -d "$main/$hp" ]; then
    abs=$(cd "$main/$hp" && pwd -P)
    if git -C "$main" config core.hooksPath "$abs" 2>/dev/null; then
      notes+=("Fixed git hooks: core.hooksPath was the relative '$hp', which exists only in the main checkout, so every hook was silently skipped in worktrees. Set it to '$abs'.")
    fi
  fi

  # Only a linked worktree: its git dir is not the common one.
  if [ -n "$gitdir" ] && [ -n "$common" ] && [ "$gitdir" != "$common" ]; then
    branch=$(git -C "$top" rev-parse --abbrev-ref HEAD 2>/dev/null) || branch=""

    # 1. stale base
    if git -C "$top" rev-parse -q --verify main >/dev/null 2>&1; then
      head=$(git -C "$top" rev-parse HEAD 2>/dev/null); mainsha=$(git -C "$top" rev-parse main)
      if [ -n "$head" ] && [ "$head" != "$mainsha" ]; then
        behind=$(git -C "$top" rev-list --count HEAD..main 2>/dev/null || echo 0)
        # Only a branch with no commits of its own is a stale *base*; one with its own
        # commits behind main is ordinary work in progress and says nothing.
        if [ "$behind" -gt 0 ] 2>/dev/null && git -C "$top" merge-base --is-ancestor HEAD main; then
          moved=0
          if [ "$mode" = enter ] && [[ $branch == worktree-* ]] && [ -z "$(git -C "$top" status --porcelain 2>/dev/null)" ] \
             && git -C "$top" merge --ff-only -q main >/dev/null 2>&1; then
            moved=1
            notes+=("Base was $behind commit(s) behind local main (a fresh worktree branches from origin/main). Fast-forwarded $branch to main ($(git -C "$top" log --oneline -1)).")
          fi
          if [ "$moved" = 0 ]; then
            notes+=("WARNING: this worktree's base is $behind commit(s) behind local main and was not moved (uncommitted changes, not a fresh worktree-* branch, or a resumed session). Run git merge --ff-only main if the work should start from current main.")
          fi
        fi
      fi
    fi

    # 2. node_modules
    if [ -f "$top/package.json" ] && [ ! -e "$top/node_modules" ] && [ ! -L "$top/node_modules" ] && [ -d "$main/node_modules" ]; then
      if ln -s "$main/node_modules" "$top/node_modules" 2>/dev/null; then
        ex="$common/info/exclude"
        mkdir -p "$common/info" 2>/dev/null
        grep -qxF '/node_modules' "$ex" 2>/dev/null || printf '/node_modules\n' >>"$ex" 2>/dev/null
        notes+=("Symlinked node_modules from $main so git hooks and lint-staged run here (ignored via info/exclude). It IS the main checkout's install: do not run npm/pnpm/yarn install in this worktree while the link exists — remove it first (rm node_modules).")
      fi
    fi
  fi
fi

# 4. env.BEADS_DIR in Claude Code's user settings
if [ "$mode" = start ]; then
  for f in "${CLAUDE_CONFIG_DIR:-}/settings.json" "$HOME/.claude/settings.json"; do
    [ "$f" = /settings.json ] && continue
    if jq -e '.env.BEADS_DIR' "$f" >/dev/null 2>&1; then
      notes+=("WARNING: $f has env.BEADS_DIR. It is injected into every session whatever its directory, so beads land in the wrong tracker. Remove it and choose the workspace per directory in the shell instead.")
      break
    fi
  done
fi

[ ${#notes[@]} -gt 0 ] || exit 0
ev=$([ "$mode" = enter ] && echo PostToolUse || echo SessionStart)
msg=$(printf '[worktree-setup] %s\n' "${notes[@]}")
jq -nc --arg e "$ev" --arg m "$msg" '{hookSpecificOutput:{hookEventName:$e,additionalContext:$m}}' 2>/dev/null
exit 0
