#!/bin/bash
# From the repository root run bash apps/notifier/bundle.sh. For the first
# permission check, export VITE_NOTIFIER_ONBOARDING=1 before building.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$HOME/.cargo/bin:/usr/bin:$PATH"
export CARGO_TARGET_DIR="$PWD/target"

config=apps/shell/src-tauri/tauri.conf.json
identifier=$(plutil -extract identifier raw -o - "$config")
product=$(plutil -extract productName raw -o - "$config")
version=$(plutil -extract version raw -o - "$config")
icon=$(plutil -extract bundle.icon.0 raw -o - "$config")
out="$CARGO_TARGET_DIR/notifier"
helper="$out/Notifier.app"
shell="$CARGO_TARGET_DIR/release/bundle/macos/$product.app"

sign_bundle() {
  /usr/bin/codesign --force -s - --identifier "$2" \
    --options runtime --timestamp=none "$1"
  /usr/bin/codesign --verify --strict "$1"
}

stage_helper() {
  cargo build --release --locked -p talktalk-notifier
  mkdir -p "$out"
  bun --cwd=apps/shell run tauri icon "src-tauri/$icon" --output "$out/icons"
  local contents="$helper/Contents"
  mkdir -p "$contents/MacOS" "$contents/Resources"
  install -m 755 "$CARGO_TARGET_DIR/release/notifier" "$contents/MacOS/notifier"
  install -m 644 "$out/icons/icon.icns" "$contents/Resources/icon.icns"
  local plist="$contents/Info.plist"
  install -m 644 apps/notifier/Info.plist "$plist"
  plutil -insert CFBundleIdentifier -string "$identifier.notifier" "$plist"
  plutil -insert CFBundleVersion -string "$version" "$plist"
  plutil -insert CFBundleShortVersionString -string "$version" "$plist"
  plutil -lint "$plist"
  sign_bundle "$helper" "$identifier.notifier"
}

if [[ $# == 1 && $1 == --stage ]]; then
  # The unsigned CI bundle still needs a runnable arm64 executable.
  stage_helper
  exit 0
fi
if [[ $# != 0 ]]; then
  echo "Usage: bash apps/notifier/bundle.sh [--stage]" >&2
  exit 2
fi

bun --cwd=apps/shell run tauri build --bundles app --no-sign
sign_bundle "$shell" "$identifier"
/usr/bin/codesign --verify --strict --deep "$shell"
nested="$shell/Contents/Helpers/Notifier.app"
details=$(/usr/bin/codesign -dv --verbose=2 "$nested" 2>&1)
grep -Fx "Identifier=$identifier.notifier" <<<"$details"
grep -Fx 'Signature=adhoc' <<<"$details"
cmp "$helper/Contents/MacOS/notifier" "$nested/Contents/MacOS/notifier"
state=$("$nested/Contents/MacOS/notifier" status)
case "$state" in
  authorized|provisional|denied|not_determined) printf '%s\n' "$state" ;;
  *) echo "Unexpected notifier status" >&2; exit 1 ;;
esac
