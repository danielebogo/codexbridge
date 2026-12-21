#!/bin/bash
# Move the macOS bridge and its Codex route to another local port.
# Failure modes: an invalid or used port, an unmanaged Codex route, and a bridge that
# does not become healthy on the new port. Every failure returns to the old port.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
source "$DIR/scripts/launch-agent.sh"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BRIDGE_HOME="$HOME/.codex-claude-bridge"
CODEX_CONFIG="$HOME/.codex/config.toml"
NEW_PORT="${1:-}"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[[ "$NEW_PORT" =~ ^[1-9][0-9]{3,4}$ ]] && [ "$NEW_PORT" -ge 1024 ] && [ "$NEW_PORT" -le 65535 ] || die "Choose a port from 1024 to 65535."

lock_service || exit 1
read_startable_agent "$PLIST" "$LABEL" "$BRIDGE_HOME"
if [ "$NEW_PORT" = "$PORT" ]; then
  printf 'The bridge already uses port %s.\n' "$PORT"
  exit 0
fi
if port_in_use "$NEW_PORT"; then die "Another app already uses port $NEW_PORT. Choose a different one."; fi
"$NODE" "$DIR/scripts/configure-route.js" "$CODEX_CONFIG" "" pause-check || die "Codex's route cannot be updated. The port was not changed."

DOMAIN="gui/$(id -u)"
JOB="$DOMAIN/$LABEL"
LOADED=no
STOPPED=no
CHANGED=no
# A service that is loaded without a process has nothing to restart.
if agent_running "$JOB"; then LOADED=yes; fi
if agent_disabled "$DOMAIN" "$LABEL"; then STOPPED=yes; fi

save_port() { "$NODE" "$DIR/scripts/bridge-endpoint.js" save-port "$BRIDGE_HOME" "$1"; }
route_to() { "$NODE" "$DIR/scripts/configure-route.js" "$CODEX_CONFIG" "http://127.0.0.1:$1/backend-api/codex" resume "$BRIDGE_HOME"; }

finish() {
  local result="$?"
  trap - EXIT
  if [ "$CHANGED" = yes ]; then
    # The route is the last thing to change, so it still names the old port here.
    if [ "$LOADED" = yes ]; then unload_agent "$JOB" || true; fi
    save_port "$PORT" || printf 'Could not restore port %s in config.json.\n' "$PORT" >&2
    if [ "$LOADED" = yes ]; then
      if load_agent "$DOMAIN" "$PLIST" && wait_for_bridge "$NODE" "$BRIDGE_HOME" "$PORT"; then
        printf 'The bridge is running again on port %s.\n' "$PORT" >&2
      else
        printf 'The bridge did not restart on port %s. Run codexbridge restart.\n' "$PORT" >&2
      fi
    fi
  fi
  exit "$result"
}
trap finish EXIT
trap 'exit 1' INT TERM

CHANGED=yes
if [ "$LOADED" = yes ]; then
  unload_agent "$JOB" || die "Could not unload the bridge LaunchAgent."
fi
save_port "$NEW_PORT" || die "Could not save the new port."
if [ "$LOADED" = yes ]; then
  load_agent "$DOMAIN" "$PLIST" || die "Could not load the saved bridge LaunchAgent."
  wait_for_bridge "$NODE" "$BRIDGE_HOME" "$NEW_PORT" || die "The bridge did not become healthy on port $NEW_PORT."
fi
# Start restores the route of a stopped bridge, with the port saved above.
if [ "$STOPPED" = no ]; then route_to "$NEW_PORT" || die "Codex's route could not be updated."; fi
CHANGED=no
printf 'The bridge now uses port %s. Quit and reopen Codex to connect to it.\n' "$NEW_PORT"
