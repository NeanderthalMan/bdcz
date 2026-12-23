#!/usr/bin/env bash
#
# Remove the beadcause background service.
#
#   npm run uninstall-service
#
# Deliberately leaves ~/.config/beadcause alone: it holds your token, and deleting
# it would silently un-pair every phone you have set up. Remove it by hand if you
# actually want a clean slate.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LABEL="n12n.beadcause"

# The Claude Code status line goes first, on both platforms: it is only removed when it
# is the one install.sh set (lib/statusline.js), and a segment left pointing at a daemon
# that is gone would show a red dot in every session for ever.
( cd "$ROOT" && node lib/statusline.js uninstall 2>/dev/null | sed 's/^/==> /' ) || true
LEGACY_LABELS=("com.neo.beadcause" "com.beadcause" "n8l.beadcause" "m4m.beadcause")

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The Claude Code allow rules install.sh merged in for bd (bc-eg9tj) — only the ones it
# added, from its ledger in ~/.config/beadcause; rules you had already are kept. First,
# because the systemd branch below exits early. Never fatal.
( cd "$ROOT" && node scripts/claude-permissions.mjs --uninstall ) || \
  echo " warn could not remove the Claude Code allow rules for bd — carrying on." >&2

# The Claude Code hooks install.sh wired (bc-ip8t0.24) — claim-guard and bash-guard,
# from any checkout; hooks of your own are kept. Never fatal.
( cd "$ROOT" && node scripts/claude-hooks.mjs --uninstall ) || \
  echo " warn could not remove the Claude Code hooks — carrying on." >&2

# The Claude Code skills install.sh linked from skills/ (bc-eszkl) — only its own links.
( cd "$ROOT" && node scripts/claude-skills.mjs --uninstall ) || \
  echo " warn could not remove the Claude Code skill links — carrying on." >&2

# The session scripts install.sh linked into ~/.claude (bc-tnd4y.2) — only its own links;
# a hand-made copy it moved aside stays in ~/.config/beadcause/replaced-scripts.
( cd "$ROOT" && node scripts/claude-scripts.mjs --uninstall ) || \
  echo " warn could not remove the session-script links — carrying on." >&2

# The rules import install.sh added to the global CLAUDE.md (bc-tnd4y.3) — only its two
# marked lines; the rest of the file is yours and stays.
( cd "$ROOT" && node scripts/claude-md.mjs --uninstall ) || \
  echo " warn could not remove the beadcause rules import from CLAUDE.md — carrying on." >&2

# The command shims install.sh wrote into ~/.local/bin, and its PATH block (bc-rqxn7) —
# only those still marked as beadcause's.
( cd "$ROOT" && node scripts/bin-shims.mjs --uninstall ) || \
  echo " warn could not remove the beadcause command shims — carrying on." >&2

# Linux: a systemd user unit (bc-obucr.3), chosen the way install.sh chooses it.
SERVICE_MANAGER="${BEADCAUSE_SERVICE_MANAGER:-}"
if [ -z "$SERVICE_MANAGER" ]; then
  case "$(uname -s)" in Linux) SERVICE_MANAGER=systemd ;; *) SERVICE_MANAGER=launchd ;; esac
fi
if [ "$SERVICE_MANAGER" = systemd ]; then
  unit="beadcause.service"
  unit_file="$HOME/.config/systemd/user/$unit"
  echo "==> stopping $unit"
  systemctl --user disable --now "$unit" 2>/dev/null || true
  [ -f "$unit_file" ] && { echo "==> removing $unit_file"; rm -f "$unit_file"; }
  systemctl --user daemon-reload 2>/dev/null || true
  # Lingering is left on: it is a per-user setting other services may rely on, and
  # install.sh may not have been what turned it on. `loginctl disable-linger` undoes it.
  echo "==> done. Config and token kept at ~/.config/beadcause (delete it by hand to fully reset)."
  echo "    lingering was left as it is; 'loginctl disable-linger' turns it off."
  exit 0
fi

# The monitor agent goes first: it is a child of this install, and leaving it loaded
# would open a window at every login for a daemon that is no longer there. The same
# holds for each legacy label's monitor.
AGENTS=("$LABEL.tray" "$LABEL.monitor" "$LABEL")
for legacy in "${LEGACY_LABELS[@]}"; do AGENTS+=("$legacy.monitor" "$legacy"); done
for label in "${AGENTS[@]}"; do
  plist="$HOME/Library/LaunchAgents/$label.plist"
  # Here-string, not a pipe — see the same note in install.sh. Under `set -o pipefail` a
  # `… | grep -q` that *matches* can report 141 via SIGPIPE, and a false "not loaded"
  # here skips the bootout while the plist is deleted anyway: the daemon then runs on
  # until logout with nothing left on disk to explain it.
  if grep -qF -- "$label" <<<"$(launchctl list 2>/dev/null)"; then
    echo "==> stopping $label"
    launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  fi
  [ -f "$plist" ] && { echo "==> removing $plist"; rm -f "$plist"; }
done

# The menu bar icon's app bundle, and a directly-started icon launchd never owned
# (bc-rme1a). Its agent went with the loop above; tray.sh remove is safe to repeat.
bash "$ROOT/scripts/tray.sh" remove || true

echo "==> done. Config and token kept at ~/.config/beadcause (delete it by hand to fully reset)."
