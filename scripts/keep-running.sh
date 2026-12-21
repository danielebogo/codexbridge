#!/bin/bash
# Choose whether the macOS bridge starts at login and after an error, or only on request.
# Failure modes: no LaunchAgent, an unknown choice, and a LaunchAgent that cannot be saved.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
source "$DIR/scripts/launch-agent.sh"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
CHOICE="${1:-}"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ "$CHOICE" = on ] || [ "$CHOICE" = off ] || die "Choose on or off."
lock_service || exit 1
read_agent_runtime "$PLIST" "$LABEL"
save_keep_running "$PLIST" "$CHOICE" || die "Could not save the choice. The bridge starts as before."
if [ "$CHOICE" = on ]; then
  printf 'The bridge starts at login and after an error, unless you stop it.\n'
else
  printf 'The bridge starts only when you start it. After a login, Codex uses its direct ChatGPT route until then.\n'
fi
printf 'A running bridge applies the change to errors the next time it starts.\n'
