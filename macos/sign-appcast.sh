#!/bin/bash
# Create the signed appcast after the release ZIP has a GitHub asset ID.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo 'Usage: bash macos/sign-appcast.sh /path/to/update.zip github-asset-id' >&2
  exit 2
fi
: "${CODEXBRIDGE_SPARKLE_TOOLS_DIR:?Set this to the bin directory of the Sparkle distribution.}"
ZIP="$1"
ASSET_ID="$2"
ACCOUNT=com.danielebogo.codexbridge
SIGN="$CODEXBRIDGE_SPARKLE_TOOLS_DIR/sign_update"
[ -f "$ZIP" ] && [ -x "$SIGN" ] || { echo 'Update ZIP or sign_update is unavailable.' >&2; exit 1; }
[[ "$ASSET_ID" =~ ^[1-9][0-9]*$ ]] || { echo 'Expected a numeric GitHub release asset ID.' >&2; exit 1; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/codexbridge-appcast.XXXXXXXX")"
trap 'rm -rf "$WORK"' EXIT
INFO="$WORK/Info.plist"
unzip -p "$ZIP" 'Codex Bridge.app/Contents/Info.plist' > "$INFO"
VERSION="$(plutil -extract CFBundleShortVersionString raw -o - "$INFO")"
BUILD="$(plutil -extract CFBundleVersion raw -o - "$INFO")"
BUNDLE="$(plutil -extract CFBundleIdentifier raw -o - "$INFO")"
EXPECTED_KEY="$("$CODEXBRIDGE_SPARKLE_TOOLS_DIR/generate_keys" --account "$ACCOUNT" -p)"
ARCHIVE_KEY="$(plutil -extract SUPublicEDKey raw -o - "$INFO")"
if [ "$BUNDLE" != "$ACCOUNT" ] || [ "$ARCHIVE_KEY" != "$EXPECTED_KEY" ] ||
   ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$BUILD" =~ ^[0-9]+$ ]]; then
  echo 'The ZIP must contain the expected Codex Bridge bundle, versions, and signing key.' >&2
  exit 1
fi
SIGNATURE="$("$SIGN" --account "$ACCOUNT" -p "$ZIP")"
LENGTH="$(stat -f '%z' "$ZIP")"
FEED="$WORK/appcast.xml"
cat > "$FEED" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Codex Bridge Updates</title>
    <item>
      <title>Codex Bridge $VERSION</title>
      <description>Finish active Codex turns before installing. Codex Bridge will restart its bundled service after the update.</description>
      <sparkle:version>$BUILD</sparkle:version>
      <sparkle:shortVersionString>$VERSION</sparkle:shortVersionString>
      <sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>
      <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
      <enclosure url="https://api.github.com/repos/danielebogo/codexbridge/releases/assets/$ASSET_ID"
                 sparkle:edSignature="$SIGNATURE"
                 length="$LENGTH"
                 type="application/octet-stream" />
    </item>
  </channel>
</rss>
XML
"$SIGN" --account "$ACCOUNT" "$FEED"
"$SIGN" --account "$ACCOUNT" --verify "$FEED"
mv -f "$FEED" "$(dirname "$ZIP")/appcast.xml"
printf '%s\n' "$(dirname "$ZIP")/appcast.xml"
