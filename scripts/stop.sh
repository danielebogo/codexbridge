#!/bin/bash
# Stop the macOS bridge and keep it stopped until codexbridge start or install.
# The Codex route and bridge configuration stay in place.
# Failure modes: no LaunchAgent, launchd refusing the change, a service that does
# not unload, and a bridge started outside launchd.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
source "$DIR/scripts/launch-agent.sh"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BRIDGE_HOME="$HOME/.codex-claude-bridge"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

lock_service || exit 1
read_agent_runtime "$PLIST" "$LABEL"
DOMAIN="gui/$(id -u)"
JOB="$DOMAIN/$LABEL"
WAS_DISABLED=no
if agent_disabled "$DOMAIN" "$LABEL"; then WAS_DISABLED=yes; fi

# Disable first so nothing can load the service between the stop and the next login.
launchctl disable "$JOB" || die "Could not keep the bridge stopped. It is still running."
if ! unload_agent "$JOB"; then
  if [ "$WAS_DISABLED" = no ]; then launchctl enable "$JOB" || true; fi
  die "Could not unload the bridge LaunchAgent. It may still be running."
fi
# Only a listener that proves this installation's identity is a surviving bridge. A broken
# configuration must not prevent stopping, so a port that can't be read skips the check.
if PORT="$("$NODE" "$DIR/scripts/bridge-endpoint.js" installed-port "$BRIDGE_HOME" 2>/dev/null)" &&
   "$NODE" "$DIR/scripts/bridge-endpoint.js" verify "$BRIDGE_HOME" "$PORT" >/dev/null 2>&1; then
  die "The bridge LaunchAgent is stopped, but a bridge started outside it still responds on port $PORT."
fi
printf 'Bridge stopped. Run codexbridge start to start it.\n'
