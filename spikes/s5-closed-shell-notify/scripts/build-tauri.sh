#!/usr/bin/env bash
# build-tauri.sh VARIANT adhoc|selfsigned   (needs tauri-shell/target/release/talktalk-s5-shell built by cargo build --release)
# env S5_ID = dev.talktalk.spike.s5.*  ; wraps the raw Tauri binary in a hand-written bundle and signs it like build.sh
set -euo pipefail
cd "$(dirname "$0")/.."
V="${1:?}"; MODE="${2:?}"; ID="${S5_ID:?}"; NAME="${S5_NAME:-$V}"
case "$ID" in dev.talktalk.spike.s5.*) ;; *) echo bad id >&2; exit 2;; esac
APP=build/$V.app; rm -rf $APP; mkdir -p $APP/Contents/MacOS $APP/Contents/Resources
cp tauri-shell/target/release/talktalk-s5-shell $APP/Contents/MacOS/s5app
cp build/AppIcon.icns $APP/Contents/Resources/AppIcon.icns
sed -e "s|__ID__|$ID|g" -e "s|__NAME__|$NAME|g" -e "s|__ROLE__|tauri-shell|g" -e "s|__UIELEMENT__||" packaging/Info.plist.template >$APP/Contents/Info.plist
if [ "$MODE" = selfsigned ]; then
  ORIG=(); while IFS= read -r l; do [ -n "$l" ] && ORIG+=("$l"); done < <(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')
  trap 'security list-keychains -d user -s "${ORIG[@]}"' EXIT
  security list-keychains -d user -s "${ORIG[@]}" "$S5_KEYCHAIN"; SIGN=(--sign "$S5_IDENTITY" --keychain "$S5_KEYCHAIN")
else SIGN=(--sign -); fi
/usr/bin/codesign --force "${SIGN[@]}" --identifier "$ID" --options runtime --timestamp=none $APP
/usr/bin/codesign --verify --strict $APP && echo "built $APP id=$ID mode=$MODE"
