#!/bin/bash
# Start the macOS bridge after a stop. A bridge that is already running keeps its turns.
# Failure modes: no LaunchAgent, missing runtime, port already in use, launchd
# refusing the service, and a service that never becomes healthy.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
source "$DIR/scripts/launch-agent.sh"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BRIDGE_HOME="$HOME/.codex-claude-bridge"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

read_startable_agent "$PLIST" "$LABEL" "$BRIDGE_HOME"
DOMAIN="gui/$(id -u)"
JOB="$DOMAIN/$LABEL"
WAS_DISABLED=no
if agent_disabled "$DOMAIN" "$LABEL"; then WAS_DISABLED=yes; fi
LOADED=no
if launchctl print "$JOB" >/dev/null 2>&1; then LOADED=yes; fi

if [ "$LOADED" = no ] && port_in_use "$PORT"; then
  die "Port $PORT is still in use. Check the listener before starting the bridge."
fi
launchctl enable "$JOB" || die "Could not allow the bridge LaunchAgent to start."
if [ "$LOADED" = no ] && ! load_agent "$DOMAIN" "$PLIST"; then
  # Nothing started, so a bridge that was stopped on purpose stays stopped.
  if [ "$WAS_DISABLED" = yes ]; then launchctl disable "$JOB" || true; fi
  die "Could not load the saved bridge LaunchAgent."
fi
wait_for_bridge "$NODE" "$BRIDGE_HOME" "$PORT" || die "Bridge did not become healthy on port $PORT. Run codexbridge restart or see ~/Library/Logs/codex-claude-bridge.log."
printf 'Bridge running and healthy on port %s.\n' "$PORT"
