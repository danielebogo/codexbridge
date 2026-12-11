#!/bin/bash
# Stops the bridge and removes the lines it added to ~/.codex/config.toml.
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
source "$DIR/scripts/launch-agent.sh"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
CODEX_CONFIG="$HOME/.codex/config.toml"
TAG="# codex-claude-bridge"

lock_service || exit 1
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
# A later installation must not inherit an earlier codexbridge stop.
launchctl enable "gui/$(id -u)/$LABEL" 2>/dev/null || true
echo "==> service removed"

if [ -f "$CODEX_CONFIG" ] && grep -q "$TAG" "$CODEX_CONFIG"; then
  cp "$CODEX_CONFIG" "$CODEX_CONFIG.bak-ccb-uninstall-$(date +%Y%m%d-%H%M%S)"
  node "$DIR/scripts/configure-route.js" "$CODEX_CONFIG" "" remove
  echo "==> removed bridge lines from ~/.codex/config.toml"
fi
echo "==> Done. Restart the Codex app. (~/.codex-claude-bridge is left in place.)"
