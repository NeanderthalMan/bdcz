#!/usr/bin/env bash
# worktree-branch-release.sh — free the branch names idle worktrees are holding, so the main
# checkout (or an IDE, or a script looping over repos) can check them out without
# "fatal: '<branch>' is already checked out at ...".
#
# For every worktree under <repo>/.claude/worktrees/ whose branch is not already a private
# worktree-* name, and which is neither held by a live session lock, nor touched within the
# idle window, nor still tracking a same-named remote branch that main has not yet taken
# in, the branch is RENAMED to worktree-<dir>. Nothing else changes: same commit, same files, same upstream config.
# Every rename is logged, old -> new, in ~/.claude/logs/worktree-branch-release.log.
#
# A branch with a live upstream is left on purpose (bc-tnd4y.14.1). Its name is its pull
# request's name: bin/deliver.js reads the branch from `rev-parse --abbrev-ref HEAD` and
# pushes HEAD:<that>, so a resumed session on a renamed branch would open a second pull
# request on worktree-<dir>, and a plain `git push` only follows the upstream where
# push.default=upstream, which nothing sets. deliver.js pushes with --set-upstream, so every
# delivered branch has one. "Live" is read from local remote-tracking refs — no network, no
# gh — and means all three of:
#   - the upstream is the branch of the same name (bc-tnd4y.37.2): that is what makes it the
#     PR's. A branch made with `checkout -b x origin/main` tracks main, which always exists,
#     and no pull request carries its name.
#   - that remote-tracking ref still exists: a remote branch deleted and pruned is gone.
#   - the branch tip and its upstream are not both already in the remote's main
#     (bc-tnd4y.37.1, .41.1). GitHub here does not delete a head on merge and nothing runs
#     fetch --prune, so the ref alone would keep every delivered branch forever. Once main
#     holds both the PR has merged, and a resumed session has nothing left to push to it;
#     the local tip alone is not enough, because the remote head may have moved on. No
#     remote main to compare with reads as not merged, so the branch is kept.
#
# Usage: worktree-branch-release.sh [detach] [--dry-run] [--idle-hours N] [root ...]
#   detach   return at once and sweep in the background — what the SessionStart hook
#            lib/claudehooks.js wires runs, so no session waits on it
#   roots    default to $BEADCAUSE_WORKTREE_ROOTS (colon-separated) or, without it, the
#            directory this checkout sits in; each repo directly under a root that has a
#            .claude/worktrees directory is swept
# Safe to run by hand any time; --dry-run prints what it would rename and changes nothing.
#
# Portable on purpose (bc-tnd4y.1): the copy that ran by hand on one Mac read mtimes with
# `stat -f %m || stat -c %Y`. On GNU coreutils `stat -f` is --file-system: it prints the
# file system's details to stdout, fails on the "%m" operand, and the fallback's answer is
# appended to that, so every mtime read as garbage, every worktree looked idle since 1970,
# and a Linux host would have renamed the branch of every unlocked worktree it swept. An
# mtime that cannot be read now means "in use", never "idle".

if [ "${1:-}" = detach ]; then
  shift
  # Double fork with every stream closed, so the hook returns at once and Claude Code is
  # not left holding a pipe the sweep writes to.
  #
  # No nohup (bc-zlg1s): macOS /usr/bin/nohup first detaches from the console session and
  # exits "can't detach from console" where there is none — a launchd job such as the Mac's
  # GitHub Actions runner — and with every stream on /dev/null the sweep then died without a
  # word. An ignored SIGHUP survives exec, so the trap is all nohup was doing here.
  ( trap '' HUP; bash "$0" "$@" </dev/null >/dev/null 2>&1 & )
  exit 0
fi

dry_run=0
idle_hours=24
roots=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1; shift ;;
    --idle-hours) idle_hours="$2"; shift 2 ;;
    *) roots+=("$1"); shift ;;
  esac
done
if [ ${#roots[@]} -eq 0 ]; then
  if [ -n "${BEADCAUSE_WORKTREE_ROOTS:-}" ]; then
    IFS=: read -r -a roots <<<"$BEADCAUSE_WORKTREE_ROOTS"
  else
    here=$(cd "$(dirname "$0")/.." 2>/dev/null && pwd -P) || exit 0
    roots=("$(dirname "$here")")
  fi
fi

log="$HOME/.claude/logs/worktree-branch-release.log"
now=$(date +%s)
idle_secs=$((idle_hours * 3600))

# One sweep at a time: a burst of sessions starting together would otherwise race the same
# renames. mkdir is atomic on both platforms (flock is not on macOS); a lock older than an
# hour is a sweep that died, and is taken over.
lockdir="${TMPDIR:-/tmp}"; lockdir="${lockdir%/}/worktree-branch-release.$(id -u).lock"
if ! mkdir "$lockdir" 2>/dev/null; then
  [ -n "$(find "$lockdir" -maxdepth 0 -mmin +60 2>/dev/null)" ] || exit 0
  rm -rf "$lockdir"
  mkdir "$lockdir" 2>/dev/null || exit 0
fi
trap 'rmdir "$lockdir" 2>/dev/null' EXIT
[ $dry_run -eq 1 ] || mkdir -p "$(dirname "$log")"

# Seconds since the epoch a file was last modified, or nothing when that cannot be read.
# GNU first and the answer checked to be a number; see the header for what the other order
# cost.
mtime() {
  local m
  m=$(stat -c %Y "$1" 2>/dev/null)
  [[ "$m" =~ ^[0-9]+$ ]] || m=$(stat -f %m "$1" 2>/dev/null)
  [[ "$m" =~ ^[0-9]+$ ]] && printf '%s\n' "$m"
}

# Newest mtime among the worktree's own git files: any commit, checkout, add or status
# touches one. Nothing when none of them could be read — the caller treats that as busy.
last_activity() {
  local gitdir="$1" newest="" f m
  for f in "$gitdir/HEAD" "$gitdir/index" "$gitdir/logs/HEAD"; do
    [ -e "$f" ] || continue
    m=$(mtime "$f") || continue
    [ -n "$m" ] || continue
    if [ -z "$newest" ] || [ "$m" -gt "$newest" ]; then newest=$m; fi
  done
  printf '%s\n' "$newest"
}

# 0 when a session may still own the worktree: a live pid in the lock, or a lock we cannot read.
in_use_by_lock() {
  local gitdir="$1" reason pid
  # -e, not -r (bc-tnd4y.14.5): a lock that is there but cannot be read is a claim we cannot
  # judge, so it counts as in use.
  [ -e "$gitdir/locked" ] || return 1
  reason=$(cat "$gitdir/locked" 2>/dev/null) || return 0
  case "$reason" in *"pid "*) ;; *) return 0 ;; esac
  pid="${reason##*pid }"; pid="${pid%% *}"; pid="${pid%%)*}"; pid="${pid%%$'\n'*}"
  case "$pid" in ''|*[!0-9]*) return 0 ;; esac
  ps -p "$pid" >/dev/null 2>&1
}

# 0 when the branch tracks the same-named branch on a remote, that remote branch is still
# there as far as the last fetch knows, and the remote's main does not yet hold the tip: an
# open pull request's head. The header says why each of the three.
has_live_upstream() {
  local wt="$1" branch="$2" remote merge upstream main
  remote=$(git -C "$wt" config "branch.$branch.remote" 2>/dev/null) || return 1
  merge=$(git -C "$wt" config "branch.$branch.merge" 2>/dev/null) || return 1
  case "$remote" in ''|.) return 1 ;; esac
  [ "${merge#refs/heads/}" = "$branch" ] || return 1
  # The upstream as git resolves it, so a non-default fetch refspec is respected; this fails
  # when its remote-tracking ref is not there.
  upstream=$(git -C "$wt" rev-parse --verify --quiet --symbolic-full-name "$branch@{upstream}" 2>/dev/null) || return 1
  [ -n "$upstream" ] || return 1
  git -C "$wt" show-ref --verify --quiet "$upstream" || return 1
  main=$(git -C "$wt" symbolic-ref --quiet "refs/remotes/$remote/HEAD" 2>/dev/null) || main=""
  if [ -z "$main" ] || ! git -C "$wt" show-ref --verify --quiet "$main"; then
    main="refs/remotes/$remote/main"
    git -C "$wt" show-ref --verify --quiet "$main" || return 0
  fi
  # Merged only when main holds BOTH the local tip and the upstream (bc-tnd4y.41.1). A local
  # tip sitting on a merged commit says nothing about origin/<branch>, which may have taken
  # newer commits since — a live PR head the rename would cut off. A branch pushed with
  # --set-upstream before it had a commit of its own has both equal to main and reads as
  # merged: that is fine, it has nothing for a resumed session to lose.
  git -C "$wt" merge-base --is-ancestor "refs/heads/$branch" "$main" 2>/dev/null &&
    git -C "$wt" merge-base --is-ancestor "$upstream" "$main" 2>/dev/null && return 1
  return 0
}

# One "<worktree>\t<branch>" line per worktree of the repo that sits under a .claude/worktrees
# directory and has a branch checked out. From `git worktree list`, and — when that fails —
# from the worktrees' admin directories directly (bc-tnd4y.41.2). git 2.43 exits 128 on the
# whole list when a single worktree's `locked` file cannot be read, and failing the repo then
# left every other idle worktree in it unswept for as long as that one lock stayed. Per
# worktree, the unreadable lock still reaches in_use_by_lock and keeps only its own branch.
worktree_rows() {
  local repo="$1" list common admin wt head
  if list=$(git -C "$repo" worktree list --porcelain 2>/dev/null); then
    printf '%s\n' "$list" | awk '
      /^worktree /{w=substr($0, 10); b=""}
      /^branch /{b=substr($0, 8); sub("^refs/heads/", "", b)}
      /^$/{ if (b != "" && index(w, "/.claude/worktrees/") > 0) print w "\t" b; b="" }
      END{ if (b != "" && index(w, "/.claude/worktrees/") > 0) print w "\t" b }'
    return
  fi
  common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return
  for admin in "$common"/worktrees/*/; do
    admin="${admin%/}"
    wt=$(cat "$admin/gitdir" 2>/dev/null) || continue
    wt="${wt%/.git}"
    case "$wt" in */.claude/worktrees/*) ;; *) continue ;; esac
    head=$(cat "$admin/HEAD" 2>/dev/null) || continue
    case "$head" in "ref: refs/heads/"*) printf '%s\t%s\n' "$wt" "${head#ref: refs/heads/}" ;; esac
  done
}

for root in "${roots[@]}"; do
  [ -d "$root" ] || continue
  for repo in "$root"/*/; do
    repo="${repo%/}"
    [ -d "$repo/.claude/worktrees" ] || continue
    worktree_rows "$repo" |
    while IFS=$'\t' read -r wt branch; do
      case "$branch" in worktree-*) continue ;; esac
      gitdir=$(git -C "$wt" rev-parse --path-format=absolute --git-dir 2>/dev/null) || continue
      in_use_by_lock "$gitdir" && continue
      last=$(last_activity "$gitdir")
      [ -n "$last" ] || continue
      [ $((now - last)) -lt "$idle_secs" ] && continue

      if has_live_upstream "$wt" "$branch"; then
        # Not logged: it holds every session start until main takes it in. --dry-run says so.
        [ $dry_run -eq 1 ] && printf 'keep\t%s\t%s (tracks a live, unmerged remote branch)\n' "$wt" "$branch"
        continue
      fi

      new="worktree-$(basename "$wt")"
      if git -C "$wt" show-ref --verify --quiet "refs/heads/$new"; then
        [ $dry_run -eq 1 ] || echo "$(date '+%F %T') SKIP $wt: $branch (worktree-name $new already exists)" >>"$log"
        continue
      fi
      if [ $dry_run -eq 1 ]; then
        printf 'would rename\t%s\t%s -> %s\n' "$wt" "$branch" "$new"
        continue
      fi
      # branch -m can exit non-zero after a successful rename, so judge by where HEAD ends up.
      git -C "$wt" branch -m "$branch" "$new" >/dev/null 2>&1
      if [ "$(git -C "$wt" symbolic-ref --short HEAD 2>/dev/null)" = "$new" ]; then
        echo "$(date '+%F %T') RENAMED $wt: $branch -> $new (tracks $(git -C "$wt" config "branch.$new.merge" 2>/dev/null || echo nothing))" >>"$log"
      else
        echo "$(date '+%F %T') FAILED $wt: $branch -> $new" >>"$log"
      fi
    done
  done
done
exit 0
