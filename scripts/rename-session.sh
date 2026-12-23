#!/usr/bin/env bash
# rename-session.sh — set the current Claude Code session's display name.
#
# Ships from the beadcause checkout (bc-tnd4y.2); `npm run install-service` links it to
# ~/.claude/rename-session.sh (and $CLAUDE_CONFIG_DIR/rename-session.sh), so every caller
# that names that path — the global CLAUDE.md, skills/deploy, b7e-signoff — gets this
# copy, and a `git pull` updates it. Runs on macOS and Linux alike: bash, `ps -o ppid=`
# (BSD and procps both take it) and python3, nothing else. lib/claudescripts.js links it.
#
# Writes the name to BOTH places a name is read from, because they are separate
# stores and only one of them survives the session:
#
#   1. <config dir>/sessions/<pid>.json   "name" — the live registry. Feeds the
#      status line, /sessions and beadcause's /api/live-sessions. Keyed by pid, so it
#      dies with the process.
#   2. the session transcript jsonl      a {"type":"custom-title"} entry — what
#      the /resume picker labels the session with, forever. Exactly what /rename
#      appends; entries are last-wins, so appending again overrides.
#
# lib/retitle.js is the same write in JS (the daemon's DONE- rename, b7e-rename); the
# two are kept in step by test/renamesession.mjs, which runs both on one fixture.
#
# Usage:
#   rename-session.sh "Project - fixing the email fallback"
#   rename-session.sh "<title>" <session-uuid>  # retitle some OTHER session
#   rename-session.sh --done                 # prefix this session's title with "done- "
#   rename-session.sh --done <session-uuid>   # ...or some other session's
#   rename-session.sh --undone [<uuid>]       # strip the prefix again
#   rename-session.sh --show [<uuid>]         # print the title and where it came from
#
# A title is only ever appended, never edited in place, so a wrong one is fixed by
# writing another (last-wins) — not by rewriting the transcript.
#
# Resolves the current session by walking up the process tree from this shell
# until it finds a pid that owns <config dir>/sessions/<pid>.json (that pid is the
# `claude` process driving this shell) — the walk lib/window.js's ownClaudePid does.
# Falls back to $CLAUDE_SESSION_ID. The config dir is $CLAUDE_CONFIG_DIR, then
# ~/.claude; both are searched, since a Mac with a per-login config dir links its
# sessions/ to ~/.claude/sessions and a Linux box usually has only ~/.claude.
#
# Exit: 0 renamed (or shown), 1 no session / no title, 2 usage, 3 the self-test read
# back something other than what was written.

set -u

DONE_PREFIX="done- "
MODE="set"
NAME=""
TARGET_SID=""

case "${1:-}" in
  --done)   MODE="done";   TARGET_SID="${2:-}" ;;
  --undone) MODE="undone"; TARGET_SID="${2:-}" ;;
  --show)   MODE="show";   TARGET_SID="${2:-}" ;;
  ""|-h|--help)
            echo "usage: rename-session.sh \"<new name>\" [<session-uuid>]" >&2
            echo "       rename-session.sh --done|--undone|--show [<session-uuid>]" >&2
            exit 2 ;;
  *)        NAME="$1"; TARGET_SID="${2:-}" ;;
esac

# The config dirs to look in, $CLAUDE_CONFIG_DIR first. Newline-separated for python.
CONFIG_DIRS="$HOME/.claude"
if [ -n "${CLAUDE_CONFIG_DIR:-}" ] && [ "${CLAUDE_CONFIG_DIR%/}" != "$HOME/.claude" ]; then
  CONFIG_DIRS="${CLAUDE_CONFIG_DIR%/}
$HOME/.claude"
fi

# The record for a pid, in whichever config dir has it.
record_for() {
  local d
  while IFS= read -r d; do
    if [ -f "$d/sessions/$1.json" ]; then printf '%s\n' "$d/sessions/$1.json"; return 0; fi
  done <<EOF
$CONFIG_DIRS
EOF
  return 1
}

FILE=""

# Locate this session's registry file (skipped when acting on another session by uuid).
if [ -z "$TARGET_SID" ]; then
  # 1) walk the process tree — the same twelve hops as ownClaudePid in lib/window.js
  p=$PPID
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    [ -z "$p" ] && break
    [ "$p" = "0" ] && break
    [ "$p" = "1" ] && break
    if FILE=$(record_for "$p"); then break; fi
    FILE=""
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done

  # 2) fall back to a session id supplied by the environment
  if [ -z "$FILE" ] && [ -n "${CLAUDE_SESSION_ID:-}" ]; then
    while IFS= read -r d; do
      FILE=$(grep -l "\"sessionId\": *\"$CLAUDE_SESSION_ID\"" "$d"/sessions/*.json 2>/dev/null | head -1)
      [ -n "$FILE" ] && break
    done <<EOF
$CONFIG_DIRS
EOF
  fi

  if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then
    echo "rename-session: could not locate this session's file in $(echo "$CONFIG_DIRS" | sed 's|$|/sessions|' | paste -sd ' ' -)" >&2
    exit 1
  fi
fi

MODE="$MODE" NAME="$NAME" SESSFILE="$FILE" TARGET_SID="$TARGET_SID" \
DONE_PREFIX="$DONE_PREFIX" CONFIG_DIRS="$CONFIG_DIRS" python3 - <<'PY'
import glob, json, os, re, sys, uuid
from datetime import datetime, timezone

mode   = os.environ["MODE"]
name   = os.environ["NAME"]
sfile  = os.environ["SESSFILE"]
sid    = os.environ["TARGET_SID"]
PREFIX = os.environ["DONE_PREFIX"]

PROJECT_ROOTS = [os.path.join(d, "projects") for d in os.environ["CONFIG_DIRS"].split("\n") if d]


def die(msg):
    print(f"rename-session: {msg}", file=sys.stderr)
    sys.exit(1)


def load_record(path):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception as e:
        die(f"could not read {path}: {e}")


def transcript_for(session_id):
    """The transcript is <projects>/<cwd-slug>/<session-id>.jsonl. Glob rather than
    recompute the slug — the slug encoding is the CLI's business, and a worktree
    session lives under a different one than its repo."""
    for root in PROJECT_ROOTS:
        hits = glob.glob(os.path.join(glob.escape(root), "*", f"{session_id}.jsonl"))
        if hits:
            return hits[0]
    return None


def prompt_text(entry):
    """The typed text of a real user turn, or None. Rejects tool results, meta
    entries, sidechain (subagent) turns and slash-command envelopes — a naive
    regex for "content":"..." matches the tool_result nested inside a user turn
    and lands a chunk of bash output in the title."""
    if entry.get("type") != "user" or entry.get("isMeta") or entry.get("isSidechain"):
        return None
    content = (entry.get("message") or {}).get("content")
    if isinstance(content, list):
        parts = [b.get("text", "") for b in content
                 if isinstance(b, dict) and b.get("type") == "text"]
        content = " ".join(p for p in parts if p)
    if not isinstance(content, str):
        return None
    t = " ".join(content.split())
    if len(t) <= 3 or t.startswith("<"):
        return None
    return t[:200]


def current_title(path, session_id):
    """Effective /resume label: the last custom-title wins; otherwise fall back to
    what the picker would have shown on its own (the first user prompt)."""
    title = None
    first_prompt = None
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if len(line) < 10:
                continue
            is_title = '"type":"custom-title"' in line or '"type": "custom-title"' in line
            is_user = first_prompt is None and '"type":"user"' in line
            if not (is_title or is_user):
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if is_title and d.get("type") == "custom-title" and d.get("customTitle"):
                title = d["customTitle"]
            elif is_user:
                first_prompt = prompt_text(d)
    return title, first_prompt


def append_title(path, session_id, title):
    """One O_APPEND write of one complete line, because the live session has this
    file open and is appending to it too."""
    entry = {
        "type": "custom-title",
        "customTitle": title,
        "sessionId": session_id,
        "uuid": str(uuid.uuid4()),
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    blob = (json.dumps(entry) + "\n").encode("utf-8")
    st = os.stat(path)
    fd = os.open(path, os.O_WRONLY | os.O_APPEND)
    try:
        os.write(fd, blob)
    finally:
        os.close(fd)
    # Keep mtime: /resume orders by it, so retitling an old session must not
    # shove it to the top of the list as if it had just been worked on. os.utime
    # rather than `touch -r`, whose flags (and stat's) differ between BSD and GNU.
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))


# ---- resolve which session, and what its new title is -----------------------

record = None
if sfile:
    record = load_record(sfile)
    sid = record.get("sessionId") or ""
if not sid:
    die("no sessionId to work with")

tpath = transcript_for(sid)

if mode == "set":
    new = name
else:
    base = None
    title = first_prompt = None
    if tpath:
        title, first_prompt = current_title(tpath, sid)
        base = title or (record or {}).get("name") or first_prompt
    else:
        base = (record or {}).get("name")
    if mode == "show":
        src = "custom-title" if title else ("session record" if (record or {}).get("name") else "first prompt")
        print(f"{sid}\n  title:      {base or '(none)'}\n  from:       {src}"
              f"\n  transcript: {tpath or '(none found)'}")
        sys.exit(0)
    if not base:
        die(f"session {sid[:8]} has no title yet — name it first")
    if mode == "done":
        new = base if base.startswith(PREFIX.strip()) else PREFIX + base
    else:  # undone
        new = re.sub(r"^" + re.escape(PREFIX.strip()) + r"\s*", "", base)

new = " ".join(new.split()).strip()
if not new:
    die("refusing to write an empty title")

# ---- write both stores ------------------------------------------------------

wrote = []

if record is not None:
    record["name"] = new
    record["nameSource"] = "user"
    # Stamp which session this name was chosen for. /clear rewrites this record in
    # place with a new sessionId but keeps `name`, so without this the status line
    # would keep flying the previous conversation's task name.
    if record.get("sessionId"):
        record["nameSessionId"] = record["sessionId"]
    tmp = f"{sfile}.tmp.{os.getpid()}"
    with open(tmp, "w") as f:
        json.dump(record, f, indent=2)
        f.write("\n")
    os.replace(tmp, sfile)
    wrote.append(os.path.basename(sfile))

if tpath:
    append_title(tpath, sid, new)
    wrote.append("/resume")
else:
    print(f"rename-session: no transcript found for {sid[:8]} — /resume unchanged", file=sys.stderr)

# ---- self-test: read both stores back ---------------------------------------
# Both stores are Claude Code internals with no published contract. If a release
# changes either layout, the writes above can "succeed" and change nothing anyone
# sees. Read back through the same parsers /resume and the status line depend on,
# and fail LOUDLY (exit 3) rather than let the name silently stop flying.
# lib/retitle.js reads back the same way and reports a store that did not hold as
# not written.
problems = []
if record is not None:
    back = load_record(sfile) or {}
    if back.get("name") != new:
        problems.append(f"session record {os.path.basename(sfile)} reads back name={back.get('name')!r}")
if tpath:
    t_back, _ = current_title(tpath, sid)
    if t_back != new:
        problems.append(f"transcript custom-title reads back {t_back!r}")
if problems:
    print("rename-session: SELF-TEST FAILED — Claude Code's session/transcript format may have "
          "changed: " + "; ".join(problems), file=sys.stderr)
    sys.exit(3)

print(f"renamed: {new}  ({', '.join(wrote) or 'nothing'})")
PY
