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
CODEX_CONFIG="$HOME/.codex/config.toml"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

DOMAIN="gui/$(id -u)"
JOB="$DOMAIN/$LABEL"
LOADED=no
RESTORE_STOP=no

# A start that fails leaves an intentionally stopped bridge stopped.
finish() {
  local result="$?"
  trap - EXIT
  if [ "$RESTORE_STOP" = yes ]; then
    launchctl disable "$JOB" || printf 'Could not keep the bridge stopped. Run codexbridge stop.\n' >&2
    if [ "$LOADED" = no ] && ! unload_agent "$JOB"; then
      printf 'The bridge LaunchAgent did not unload. Run codexbridge stop.\n' >&2
    fi
  fi
  exit "$result"
}

lock_service || exit 1
read_startable_agent "$PLIST" "$LABEL" "$BRIDGE_HOME"
if launchctl print "$JOB" >/dev/null 2>&1; then
  LOADED=yes
  # launchd keeps the service of a bridge that exited and is not restarted.
  if ! agent_running "$JOB"; then
    unload_agent "$JOB" || die "Could not unload the bridge LaunchAgent."
    LOADED=no
  fi
fi
if [ "$LOADED" = no ] && port_in_use "$PORT"; then
  die "Port $PORT is still in use. Check the listener before starting the bridge."
fi

trap finish EXIT
trap 'exit 1' INT TERM
if agent_disabled "$DOMAIN" "$LABEL"; then RESTORE_STOP=yes; fi
launchctl enable "$JOB" || die "Could not allow the bridge LaunchAgent to start."
if [ "$LOADED" = no ]; then
  load_agent "$DOMAIN" "$PLIST" || die "Could not load the saved bridge LaunchAgent."
fi
wait_for_bridge "$NODE" "$BRIDGE_HOME" "$PORT" || die "Bridge did not become healthy on port $PORT. See ~/Library/Logs/codex-claude-bridge.log."
"$NODE" "$DIR/scripts/configure-route.js" "$CODEX_CONFIG" "http://127.0.0.1:$PORT/backend-api/codex" resume "$BRIDGE_HOME" || die "Bridge is healthy, but Codex's route could not be restored. Check config.toml and retry codexbridge start."
RESTORE_STOP=no
printf 'Bridge running and healthy on port %s.\n' "$PORT"
