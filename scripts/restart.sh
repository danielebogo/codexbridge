#!/bin/bash
# Reload the existing macOS LaunchAgent and wait for the installed bridge.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
source "$DIR/scripts/launch-agent.sh"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BRIDGE_HOME="$HOME/.codex-claude-bridge"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

command -v launchctl >/dev/null 2>&1 || die "restart requires a macOS LaunchAgent."
[ -f "$PLIST" ] || die "Bridge LaunchAgent is not installed. Run codexbridge install."
[ "$(plutil -extract Label raw -o - "$PLIST")" = "$LABEL" ] || die "The saved LaunchAgent has an unexpected label."
NODE="$(plutil -extract ProgramArguments.0 raw -o - "$PLIST")" || die "Could not read Node from the saved LaunchAgent."
SERVER="$(plutil -extract ProgramArguments.1 raw -o - "$PLIST")" || die "Could not read the bridge server from the saved LaunchAgent."
[[ "$NODE" = /* && -x "$NODE" ]] || die "The saved LaunchAgent's Node executable is unavailable. Run codexbridge install."
[[ "$SERVER" = /* && -f "$SERVER" && -r "$SERVER" ]] || die "The saved bridge server is unavailable. Run codexbridge install from the intended checkout."
PORT="$("$NODE" "$DIR/scripts/bridge-endpoint.js" installed-port "$BRIDGE_HOME")" || die "Check the installed bridge configuration before restarting."

DOMAIN="gui/$(id -u)"
unload_agent "$DOMAIN/$LABEL" || die "Could not unload the existing bridge LaunchAgent."
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  die "Port $PORT is still in use. Check the listener before starting the bridge."
fi
load_agent "$DOMAIN" "$PLIST" || die "Could not load the saved bridge LaunchAgent."
wait_for_bridge "$NODE" "$BRIDGE_HOME" "$PORT" || die "Bridge did not become healthy on port $PORT. See ~/Library/Logs/codex-claude-bridge.log."
printf 'Bridge restarted and healthy on port %s.\n' "$PORT"
