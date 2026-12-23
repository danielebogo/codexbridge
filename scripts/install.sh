#!/bin/bash
# Installs the Codex native-provider bridge on macOS:
#  - background service (LaunchAgent) on 127.0.0.1:18787
#  - points Codex at it with one line in ~/.codex/config.toml (backed up first)
set -euo pipefail
umask 077

DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
source "$DIR/scripts/launch-agent.sh"
PORT="${CODEX_CLAUDE_BRIDGE_PORT:-18787}"
LABEL="com.codex-claude-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BRIDGE_HOME="$HOME/.codex-claude-bridge"
CODEX_CONFIG="$HOME/.codex/config.toml"
LOG="$HOME/Library/Logs/codex-claude-bridge.log"
TAG="# codex-claude-bridge"

say() {
  if [ -t 1 ]; then printf '\033[1m==>\033[0m %s\n' "$*"
  else printf '==> %s\n' "$*"; fi
}
die() {
  if [ -t 2 ]; then printf '\033[31mError:\033[0m %s\n' "$*" >&2
  else printf 'Error: %s\n' "$*" >&2; fi
  exit 1
}

[[ "$PORT" =~ ^[0-9]{1,5}$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "CODEX_CLAUDE_BRIDGE_PORT must be an integer from 1 to 65535."

# --- find Node (login shell so nvm/homebrew PATHs are loaded) ----------------
BUNDLED_NODE="$DIR/../../Helpers/node"
if [ -x "$BUNDLED_NODE" ]; then
  NODE="$(cd "$(dirname "$BUNDLED_NODE")" && pwd -P)/node"
  [ -f "$DIR/node_modules/ws/package.json" ] && [ -f "$DIR/node_modules/smol-toml/package.json" ] || die "App dependencies are missing. Install a fresh copy of Codex Bridge."
else
  NODE="$(command -v node || true)"
  [ -z "$NODE" ] && NODE="$(zsh -lic 'command -v node' 2>/dev/null | tail -1 || true)"
  [ -x "$NODE" ] || die "node not found. Install Node 22+ (brew install node)."
  NODE="$("$NODE" "$DIR/scripts/node-runtime.js")"
fi
[ -x "$NODE" ] || die "could not resolve an executable Node runtime (got '$NODE')."
NODE_MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Node $("$NODE" -v) is too old; need 20+."
HAS_ZSTD="$("$NODE" -p 'typeof require("zlib").zstdDecompressSync === "function"')"

say "node: $NODE ($("$NODE" -v))"
"$NODE" "$DIR/scripts/codexbridge.js" setup "$HOME/.local/bin"

# The bridge inspects each WebSocket message so a GPT-prewarmed side chat can
# switch to Claude without sending that Claude request to OpenAI.
if [ ! -x "$BUNDLED_NODE" ]; then
  command -v npm >/dev/null 2>&1 || die "npm not found. Install npm alongside Node.js."
  npm ci --omit=dev --prefix "$DIR"
fi

# Reject unsupported routes before changing a service or its configuration.
mkdir -p "$(dirname "$CODEX_CONFIG")"
touch "$CODEX_CONFIG"
"$NODE" "$DIR/scripts/configure-route.js" "$CODEX_CONFIG" "http://127.0.0.1:$PORT/backend-api/codex" check

# Discover before stopping a service or changing Codex's route. An unavailable
# optional provider must not block another provider that is ready to use.
# Discovery publishes config.json and its port, which the other service commands
# read under the lock. Provider CLIs must not inherit the lock and keep it held.
lock_service || exit 1
PROVIDER_PATHS="$("$NODE" "$DIR/scripts/discover-models.js" "$BRIDGE_HOME/config.json" "$PORT" "$HOME" 9<&-)"
say "updated detected providers and model catalog in $BRIDGE_HOME/config.json"
mkdir -p "$BRIDGE_HOME" "$(dirname "$PLIST")" "$(dirname "$LOG")"
"$NODE" "$DIR/scripts/bridge-endpoint.js" prepare "$BRIDGE_HOME"

# --- LaunchAgent -------------------------------------------------------------
KEEP_RUNNING=on
if [ -f "$PLIST" ] && ! keeps_running "$PLIST"; then KEEP_RUNNING=off; fi
# Without a ready provider PROVIDER_PATHS is empty, and an empty PATH entry would search the working directory.
SERVICE_PATH="$(dirname "$NODE")${PROVIDER_PATHS:+:$PROVIDER_PATHS}:$HOME/.grok/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
"$NODE" --input-type=module - "$PLIST" "$LABEL" "$NODE" "$DIR/src/server.js" "$SERVICE_PATH" "$HOME" "$LOG" <<'JS'
import fs from 'node:fs';
const [file, label, node, server, servicePath, home, log] = process.argv.slice(2);
const xml = (value) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]);
fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(server)}</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${xml(servicePath)}</string>
    <key>HOME</key><string>${xml(home)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`, { mode: 0o600 });
JS
if [ "$KEEP_RUNNING" = off ]; then
  save_keep_running "$PLIST" off || die "could not keep the choice to start the bridge only on request"
fi
DOMAIN="gui/$(id -u)"
unload_agent "$DOMAIN/$LABEL" || die "could not unload the previous $LABEL service; run: launchctl bootout $DOMAIN/$LABEL"
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  die "port $PORT is already used by: $(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | awk 'NR==2{print $1" (pid "$2")"}'). Re-run with CODEX_CLAUDE_BRIDGE_PORT=<free port>."
fi
# Installing asks for a running bridge, so it also ends an earlier codexbridge stop.
launchctl enable "$DOMAIN/$LABEL" || die "could not allow $LABEL to start"
load_agent "$DOMAIN" "$PLIST" || die "launchctl bootstrap failed; see $LOG"
say "service started (logs: $LOG)"
wait_for_bridge "$NODE" "$BRIDGE_HOME" "$PORT" || die "bridge identity could not be verified; Codex route unchanged; see $LOG"
say "bridge healthy on http://127.0.0.1:$PORT"

# --- Codex config ------------------------------------------------------------------
mkdir -p "$(dirname "$CODEX_CONFIG")"
touch "$CODEX_CONFIG"
"$NODE" "$DIR/scripts/configure-route.js" "$CODEX_CONFIG" "http://127.0.0.1:$PORT/backend-api/codex" local "$BRIDGE_HOME"
say "configured selected Codex provider"

if [ "$HAS_ZSTD" != "true" ] && ! grep -q "enable_request_compression" "$CODEX_CONFIG"; then
  # This Node can't decode Codex's zstd request bodies, so ask Codex not to compress.
  if grep -q '^\[features\]' "$CODEX_CONFIG"; then
    /usr/bin/sed -i '' "/^\[features\]/a\\
enable_request_compression = false $TAG
" "$CODEX_CONFIG"
  else
    printf '\n[features] %s\nenable_request_compression = false %s\n' "$TAG" "$TAG" >> "$CODEX_CONFIG"
  fi
  say "disabled Codex request compression (Node $("$NODE" -v) has no zstd)"
fi

say "Done. Quit and reopen the Codex app, then choose a detected Claude, Grok or Gemini model in the model picker."
