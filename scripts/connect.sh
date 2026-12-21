#!/bin/bash
# Point Codex at the running macOS bridge again. The bridge keeps its turns.
# Failure modes: a stopped or unhealthy bridge, and a custom Codex endpoint that must stay.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
source "$DIR/scripts/launch-agent.sh"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BRIDGE_HOME="$HOME/.codex-claude-bridge"
CODEX_CONFIG="$HOME/.codex/config.toml"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

lock_service || exit 1
read_startable_agent "$PLIST" "$LABEL" "$BRIDGE_HOME"
if agent_disabled "gui/$(id -u)" "$LABEL"; then
  die "The bridge is stopped. Run codexbridge start to start it."
fi
wait_for_bridge "$NODE" "$BRIDGE_HOME" "$PORT" || die "The bridge does not answer on port $PORT. Run codexbridge restart."
"$NODE" "$DIR/scripts/configure-route.js" "$CODEX_CONFIG" "http://127.0.0.1:$PORT/backend-api/codex" local "$BRIDGE_HOME" || die "Codex's route could not be restored. Check whether config.toml uses a custom endpoint."
printf 'Codex is set up to use the bridge on port %s. Quit and reopen Codex to connect to it.\n' "$PORT"
