#!/bin/bash
# Adopt an existing bridge without changing Codex routing, auth or provider state.
set -euo pipefail
umask 077
DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
source "$DIR/scripts/launch-agent.sh"
NODE="$(cd "$DIR/../../Helpers" && pwd -P)/node"
LABEL="com.codex-claude-bridge"
DOMAIN="gui/$(id -u)"
JOB="$DOMAIN/$LABEL"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BRIDGE_HOME="$HOME/.codex-claude-bridge"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ -x "$NODE" ] && [ -f "$DIR/src/server.js" ] || die "The app bundle is incomplete."
lock_service || exit 1
[ -f "$PLIST" ] && [ ! -L "$PLIST" ] && [ -O "$PLIST" ] || die "No user-owned bridge LaunchAgent found. Use Install Bridge instead."
[ "$(plutil -extract Label raw -o - "$PLIST")" = "$LABEL" ] || die "The saved LaunchAgent has an unexpected label."
PORT="$("$NODE" "$DIR/scripts/bridge-endpoint.js" installed-port "$BRIDGE_HOME")"
"$NODE" "$DIR/scripts/app-state.js" check-migration "$PORT"
OLD_NODE="$(plutil -extract ProgramArguments.0 raw -o - "$PLIST")"
OLD_SERVER="$(plutil -extract ProgramArguments.1 raw -o - "$PLIST")"
[ -x "$OLD_NODE" ] && [ -r "$OLD_SERVER" ] || die "The previous bridge is unavailable for rollback. Repair it before migrating."
SERVICE_PATH="$(plutil -extract EnvironmentVariables.PATH raw -o - "$PLIST")"
SAVE="$(mktemp -d "$(dirname "$PLIST")/.codexbridge-migration.XXXXXXXX")"
WAS_LOADED=no
STOPPED=no
SWAPPED=no
COMPLETE=no
if launchctl print "$JOB" >/dev/null 2>&1; then WAS_LOADED=yes; fi
if agent_disabled "$DOMAIN" "$LABEL"; then
  rm -rf "$SAVE"
  die "The bridge is stopped. Choose Start Bridge in the menu bar app before migrating."
fi

finish() {
  local result="$?"
  trap - EXIT
  if [ "$COMPLETE" != yes ] && [ "$STOPPED" = yes ]; then
    if [ "$SWAPPED" = yes ]; then
      if ! unload_agent "$JOB"; then
        printf 'The new LaunchAgent did not unload. The previous configuration is backed up in %s.\n' "$SAVE" >&2
        exit 1
      fi
      if ! mv -f "$SAVE/previous.plist" "$PLIST"; then
        printf 'Could not restore the previous LaunchAgent. Its backup is in %s.\n' "$SAVE" >&2
        exit 1
      fi
    fi
    if [ "$WAS_LOADED" = yes ]; then
      if load_agent "$DOMAIN" "$PLIST" && wait_for_bridge "$OLD_NODE" "$BRIDGE_HOME" "$PORT"; then
        printf 'The previous bridge is running again.\n' >&2
      else
        printf 'The previous LaunchAgent file was restored, but its service did not become healthy.\n' >&2
      fi
    fi
  fi
  rm -rf "$SAVE"
  exit "$result"
}
trap finish EXIT
trap 'exit 1' INT TERM
cp "$PLIST" "$SAVE/previous.plist"
cp "$PLIST" "$SAVE/replacement.plist"
plutil -replace ProgramArguments.0 -string "$NODE" "$SAVE/replacement.plist"
plutil -replace ProgramArguments.1 -string "$DIR/src/server.js" "$SAVE/replacement.plist"
plutil -replace EnvironmentVariables.PATH -string "$(dirname "$NODE"):$SERVICE_PATH" "$SAVE/replacement.plist"
plutil -lint "$SAVE/replacement.plist" >/dev/null

unload_agent "$JOB" || die "Could not stop the previous bridge."
STOPPED=yes
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  die "Port $PORT is still in use."
fi
mv -f "$SAVE/replacement.plist" "$PLIST"
SWAPPED=yes
load_agent "$DOMAIN" "$PLIST" || die "Could not load the app's bridge."
wait_for_bridge "$NODE" "$BRIDGE_HOME" "$PORT" || die "The app's bridge did not become healthy."
COMPLETE=yes
if ! "$NODE" "$DIR/scripts/codexbridge.js" setup "$HOME/.local/bin"; then
  printf 'Bridge migrated. The terminal launcher could not be updated.\n' >&2
fi
printf 'Bridge migrated and healthy on port %s.\n' "$PORT"
