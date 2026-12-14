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
shell="$CARGO_TARGET_DIR/release/bundle/macos/$product.app"
nested="$shell/Contents/Helpers/Notifier.app"

check_placement() {
  local copies
  copies=$(find "$CARGO_TARGET_DIR" -name Notifier.app -prune -print)
  if [[ $copies != "$nested" || ! -x "$nested/Contents/MacOS/notifier" ]]; then
    echo "Expected only the nested Notifier.app under target/" >&2
    printf '%s\n' "$copies" >&2
    exit 1
  fi
  local marker="$nested/Contents/Resources/notification-activation"
  if [[ -L $marker || ! -f $marker || -s $marker ]]; then
    echo "Expected a regular empty marker at $marker" >&2
    exit 1
  fi
}

sign_bundle() {
  /usr/bin/codesign --force -s - --identifier "$2" \
    --options runtime --timestamp=none "$1"
  /usr/bin/codesign --verify --strict "$1"
}

stage_helper() (
  cargo build --release --locked -p talktalk-notifier
  [[ ! -L $CARGO_TARGET_DIR && ! -L $out ]]
  mkdir -p "$out"
  local stage helper
  stage=$(mktemp -d "${TMPDIR:-/tmp}/talktalk-notifier.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT
  helper="$stage/Notifier.app"
  bun --cwd=apps/shell run tauri icon "src-tauri/$icon" --output "$out/icons"
  local contents="$helper/Contents"
  mkdir -p "$contents/MacOS" "$contents/Resources"
  install -m 755 "$CARGO_TARGET_DIR/release/notifier" "$contents/MacOS/notifier"
  install -m 644 "$out/icons/icon.icns" "$contents/Resources/icon.icns"
  install -m 644 /dev/null "$contents/Resources/notification-activation"
  local plist="$contents/Info.plist"
  install -m 644 apps/notifier/Info.plist "$plist"
  plutil -insert CFBundleIdentifier -string "$identifier.notifier" "$plist"
  plutil -insert CFBundleVersion -string "$version" "$plist"
  plutil -insert CFBundleShortVersionString -string "$version" "$plist"
  plutil -lint "$plist"
  sign_bundle "$helper" "$identifier.notifier"
  # Tauri copies the signed Contents tree. Leave no standalone app for
  # LaunchServices, including the staging copy from older builds.
  rm -rf "$out/Notifier.app" "$out/Contents"
  mv "$contents" "$out/Contents"
)

if [[ $# == 1 && $1 == --check ]]; then
  check_placement
  exit 0
fi
if [[ $# == 1 && $1 == --stage ]]; then
  # The unsigned CI bundle still needs a runnable arm64 executable.
  stage_helper
  exit 0
fi
if [[ $# != 0 ]]; then
  echo "Usage: bash apps/notifier/bundle.sh [--stage|--check]" >&2
  exit 2
fi

bun --cwd=apps/shell run tauri build --bundles app --no-sign
sign_bundle "$shell" "$identifier"
/usr/bin/codesign --verify --strict --deep "$shell"
check_placement
details=$(/usr/bin/codesign -dv --verbose=2 "$nested" 2>&1)
grep -Fx "Identifier=$identifier.notifier" <<<"$details"
grep -Fx 'Signature=adhoc' <<<"$details"
cmp "$out/Contents/MacOS/notifier" "$nested/Contents/MacOS/notifier"
state=$("$nested/Contents/MacOS/notifier" status)
case "$state" in
  authorized|provisional|denied|not_determined) printf '%s\n' "$state" ;;
  *) echo "Unexpected notifier status" >&2; exit 1 ;;
esac
