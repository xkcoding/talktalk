#!/usr/bin/env bash
# build.sh VARIANT adhoc|selfsigned BUILD_ID   (builds build/<Variant>.app)
# VARIANT: name of the app dir; env S5_ID (bundle id, dev.talktalk.spike.s5.*), S5_ROLE (helper|shell), S5_NAME (display name)
# selfsigned needs S5_KEYCHAIN + S5_IDENTITY (spikes/s3-core-packaging/scripts/signing-identity.sh create)
set -euo pipefail
cd "$(dirname "$0")/.."
V="${1:?variant}"; MODE="${2:?adhoc|selfsigned}"; BID="${3:?build id}"
ID="${S5_ID:?}"; ROLE="${S5_ROLE:?}"; NAME="${S5_NAME:-$V}"
case "$ID" in dev.talktalk.spike.s5.*) ;; *) echo "bundle id must be dev.talktalk.spike.s5.*" >&2; exit 2;; esac
mkdir -p build; APP="build/$V.app"; rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
printf 'let BUILD_ID = "%s"\n' "$BID" >build/build_id.swift
/usr/bin/swiftc -O src/main.swift build/build_id.swift -o "$APP/Contents/MacOS/s5app" -framework AppKit -framework UserNotifications
UI=""; [ "$ROLE" = helper ] && UI='<key>LSUIElement</key><true/>'
sed -e "s|__ID__|$ID|g" -e "s|__NAME__|$NAME|g" -e "s|__ROLE__|$ROLE|g" -e "s|__UIELEMENT__|$UI|" packaging/Info.plist.template >"$APP/Contents/Info.plist"
plutil -lint -s "$APP/Contents/Info.plist"
if [ ! -f build/AppIcon.icns ]; then
  /usr/bin/swiftc -O scripts/icon.swift -o build/icon-gen -framework AppKit
  build/icon-gen build/icon-png; IS=build/AppIcon.iconset; mkdir -p $IS
  P=build/icon-png
  cp $P/p16.png $IS/icon_16x16.png; cp $P/p32.png $IS/icon_16x16@2x.png; cp $P/p32.png $IS/icon_32x32.png; cp $P/p64.png $IS/icon_32x32@2x.png
  cp $P/p128.png $IS/icon_128x128.png; cp $P/p256.png $IS/icon_128x128@2x.png; cp $P/p256.png $IS/icon_256x256.png
  cp $P/p512.png $IS/icon_256x256@2x.png; cp $P/p512.png $IS/icon_512x512.png; cp $P/p1024.png $IS/icon_512x512@2x.png
  /usr/bin/iconutil -c icns $IS -o build/AppIcon.icns
fi
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
if [ "$MODE" = selfsigned ]; then
  : "${S5_KEYCHAIN:?}" "${S5_IDENTITY:?}"
  ORIG=(); while IFS= read -r l; do [ -n "$l" ] && ORIG+=("$l"); done < <(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')
  trap 'security list-keychains -d user -s "${ORIG[@]}"' EXIT
  security list-keychains -d user -s "${ORIG[@]}" "$S5_KEYCHAIN"
  SIGN=(--sign "$S5_IDENTITY" --keychain "$S5_KEYCHAIN")
else SIGN=(--sign -); fi
/usr/bin/codesign --force "${SIGN[@]}" --identifier "$ID" --options runtime --timestamp=none "$APP"
/usr/bin/codesign --verify --strict "$APP"
echo "built $APP id=$ID role=$ROLE mode=$MODE build=$BID cdhash=$(/usr/bin/codesign -dvvv "$APP" 2>&1 | sed -n 's/^CDHash=//p')"
