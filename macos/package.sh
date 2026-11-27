#!/bin/bash
# Build the Apple Silicon disk image with the pinned Node runtime.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/codexbridge-release.XXXXXXXX")"
trap 'rm -rf "$WORK"' EXIT

NODE_RELEASE=node-v24.22.3-darwin-arm64
NODE_SHA256=1d64136c8a43d648d1b3bad10797a4c995b1ca032d2bde8799de43b37f058fe5
ARCHIVE="${CODEXBRIDGE_NODE_ARCHIVE:-$WORK/$NODE_RELEASE.tar.xz}"
if [ -z "${CODEXBRIDGE_NODE_ARCHIVE:-}" ]; then
  curl --fail --location --retry 2 --output "$ARCHIVE" "https://nodejs.org/dist/v24.22.3/$NODE_RELEASE.tar.xz"
fi
if [ "$(shasum -a 256 < "$ARCHIVE" | cut -d ' ' -f 1)" != "$NODE_SHA256" ]; then
  echo "The Apple Silicon Node archive did not match the pinned SHA-256." >&2
  exit 1
fi
tar -xJf "$ARCHIVE" -C "$WORK" "$NODE_RELEASE/bin/node" "$NODE_RELEASE/LICENSE"

(
  cd "$ROOT/macos"
  flowdeck project generate --path .
  if ! flowdeck config get --json > /dev/null; then
    flowdeck config set -w CodexBridge.xcodeproj -s CodexBridge -C Release -D 'My Mac'
  fi
  flowdeck build -w CodexBridge.xcodeproj -s CodexBridge -C Release -D 'My Mac' -d "$WORK/DerivedData"
)

mkdir "$WORK/image"
APP="$WORK/image/Codex Bridge.app"
ditto "$WORK/DerivedData/Build/Products/Release/Codex Bridge.app" "$APP"
BUNDLE_NODE="$APP/Contents/Helpers/node"
PAYLOAD="$APP/Contents/Resources/bridge"
mkdir -p "$(dirname "$BUNDLE_NODE")" "$PAYLOAD"
cp "$WORK/$NODE_RELEASE/bin/node" "$BUNDLE_NODE"
cp "$WORK/$NODE_RELEASE/LICENSE" "$APP/Contents/Resources/Node-LICENSE"
cp -R "$ROOT/src" "$ROOT/scripts" "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/LICENSE" "$PAYLOAD/"
(
  cd "$PAYLOAD"
  PATH="$(dirname "$BUNDLE_NODE"):$PATH" npm ci --omit=dev --ignore-scripts --no-audit --no-fund
)

codesign --force --sign - "$BUNDLE_NODE"
# Xcode's embedded copy strips framework headers, so seal the copy before sealing the app.
codesign --force --sign - "$APP/Contents/Frameworks/Sparkle.framework"
codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"

VERSION="$(plutil -extract CFBundleShortVersionString raw -o - "$APP/Contents/Info.plist")"
# Sparkle installs the same signed app from a ZIP without mounting a disk image.
UPDATE_ARCHIVE="Codex.Bridge-$VERSION-arm64.zip"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$WORK/$UPDATE_ARCHIVE"
ln -s /Applications "$WORK/image/Applications"
hdiutil create -volname "Codex Bridge" -srcfolder "$WORK/image" -format UDZO "$WORK/Codex Bridge.dmg"
mkdir -p "$ROOT/macos/dist"
OUTPUT="$ROOT/macos/dist/Codex Bridge-$VERSION-arm64.dmg"
mv -f "$WORK/Codex Bridge.dmg" "$OUTPUT"
mv -f "$WORK/$UPDATE_ARCHIVE" "$ROOT/macos/dist/$UPDATE_ARCHIVE"
printf '%s\n' "$OUTPUT" "$ROOT/macos/dist/$UPDATE_ARCHIVE"
