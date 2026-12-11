#!/bin/bash
# Reload the existing macOS LaunchAgent and wait for the installed bridge.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
source "$DIR/scripts/launch-agent.sh"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BRIDGE_HOME="$HOME/.codex-claude-bridge"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

lock_service || exit 1
read_startable_agent "$PLIST" "$LABEL" "$BRIDGE_HOME"

DOMAIN="gui/$(id -u)"
if agent_disabled "$DOMAIN" "$LABEL"; then
  die "The bridge is stopped. Run codexbridge start to start it."
fi
unload_agent "$DOMAIN/$LABEL" || die "Could not unload the existing bridge LaunchAgent."
if port_in_use "$PORT"; then
  die "Port $PORT is still in use. Check the listener before starting the bridge."
fi
load_agent "$DOMAIN" "$PLIST" || die "Could not load the saved bridge LaunchAgent."
wait_for_bridge "$NODE" "$BRIDGE_HOME" "$PORT" || die "Bridge did not become healthy on port $PORT. See ~/Library/Logs/codex-claude-bridge.log."
printf 'Bridge restarted and healthy on port %s.\n' "$PORT"
