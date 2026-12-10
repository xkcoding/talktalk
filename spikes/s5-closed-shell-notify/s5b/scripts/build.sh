#!/usr/bin/env bash
# build.sh PLACEMENT MAIN_ID   ->   build/<MAIN_ID>/TalkTalkS5b.app
#   PLACEMENT  helpers      nested at Contents/Helpers/Notifier.app
#              loginitems   nested at Contents/Library/LoginItems/Notifier.app
#   MAIN_ID    dev.talktalk.spike.s5b[.suffix]; the notifier id is MAIN_ID.notifier
# Needs S5B_KEYCHAIN + S5B_IDENTITY (spikes/s3-core-packaging/scripts/signing-identity.sh create).
# Inside-out: notifier executable+bundle signed first (own identifier, hardened runtime), placed with
# bundle.macOS.files (tauri does not re-sign them), then the outer app signed last WITHOUT --deep after
# `tauri build --no-sign` (S3 recipe).
set -euo pipefail
cd "$(dirname "$0")/.."
PLACEMENT="${1:?helpers|loginitems}"; MAIN_ID="${2:?main bundle id}"
case "$MAIN_ID" in dev.talktalk.spike.s5b|dev.talktalk.spike.s5b.*) ;; *) echo "id must be dev.talktalk.spike.s5b[.*]" >&2; exit 2 ;; esac
case "$PLACEMENT" in helpers) DEST="Helpers/Notifier.app" ;; loginitems) DEST="Library/LoginItems/Notifier.app" ;; *) echo bad placement >&2; exit 2 ;; esac
: "${S5B_KEYCHAIN:?}" "${S5B_IDENTITY:?}"
NID="$MAIN_ID.notifier"
OUT="build/$MAIN_ID"; rm -rf "$OUT"; mkdir -p "$OUT/Notifier.app/Contents/MacOS" "$OUT/Notifier.app/Contents/Resources"

ORIG=(); while IFS= read -r l; do [ -n "$l" ] && ORIG+=("$l"); done < <(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')
trap 'security list-keychains -d user -s "${ORIG[@]}"' EXIT
security list-keychains -d user -s "${ORIG[@]}" "$S5B_KEYCHAIN"
SIGN=(--sign "$S5B_IDENTITY" --keychain "$S5B_KEYCHAIN")

# 1. notifier (innermost): compile, bundle, sign.
/usr/bin/swiftc -O notifier/main.swift -o "$OUT/Notifier.app/Contents/MacOS/notifier" -framework AppKit -framework UserNotifications
sed -e "s|__ID__|$NID|g" packaging/notifier-Info.plist.template >"$OUT/Notifier.app/Contents/Info.plist"
plutil -lint -s "$OUT/Notifier.app/Contents/Info.plist"
cp app/icons/icon.icns "$OUT/Notifier.app/Contents/Resources/AppIcon.icns"
/usr/bin/codesign --force "${SIGN[@]}" --identifier "$NID" --options runtime --timestamp=none "$OUT/Notifier.app"
/usr/bin/codesign --verify --strict "$OUT/Notifier.app"

# 2. main app via tauri, notifier placed by bundle.macOS.files.
cat >"$OUT/tauri.overlay.json" <<EOF
{ "identifier": "$MAIN_ID",
  "bundle": { "macOS": { "files": { "$DEST": "../$OUT/Notifier.app" } } } }
EOF
# Tauri resolves config-relative paths from app/; keep the overlay path absolute-ish via ../
cd app
export PATH="/usr/bin:$PATH"   # tauri-bundler runs `xattr -crs`; use Apple's
cargo tauri build --bundles app --no-sign --config "../$OUT/tauri.overlay.json"
cd ..
APP="app/target/release/bundle/macos/TalkTalkS5b.app"
/usr/bin/codesign --force "${SIGN[@]}" --identifier "$MAIN_ID" --options runtime --timestamp=none "$APP"
rm -rf "$OUT/TalkTalkS5b.app"; cp -R "$APP" "$OUT/TalkTalkS5b.app"
echo "built $OUT/TalkTalkS5b.app placement=$PLACEMENT main=$MAIN_ID notifier=$NID"
