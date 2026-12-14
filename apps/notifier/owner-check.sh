#!/bin/bash
# Inspect the installed bytes without rebuilding or changing authorization.
# Only the owner runs --banner, after quitting the onboarding shell.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="/usr/bin:/bin"

if [[ $# != 1 || ($1 != --status && $1 != --banner) ]]; then
  echo 'Usage: bash apps/notifier/owner-check.sh --status | --banner' >&2
  exit 2
fi

app="$PWD/target/release/bundle/macos/talktalk.app"
nested="$app/Contents/Helpers/Notifier.app"
helper="$nested/Contents/MacOS/notifier"
plist="$nested/Contents/Info.plist"
codesign --verify --strict --deep "$app"
verify_identity() {
  local details
  details=$(codesign -dv --verbose=2 "$1" 2>&1)
  grep -Fx "Identifier=$2" <<<"$details"
  grep -Fx 'Signature=adhoc' <<<"$details"
}
verify_identity "$app" dev.talktalk.shell
verify_identity "$nested" dev.talktalk.shell.notifier
test "$(plutil -extract LSUIElement raw -o - "$plist")" = true
test "$(plutil -extract CFBundleDisplayName raw -o - "$plist")" = 躬行
test -s "$nested/Contents/Resources/$(plutil -extract CFBundleIconFile raw -o - "$plist")"
marker="$nested/Contents/Resources/notification-activation"
if [[ -L $marker || ! -f $marker || -s $marker ]]; then
  echo "Expected a regular empty marker at $marker" >&2
  exit 1
fi

state=$("$helper" status)
printf 'status=%s\n' "$state"
case "$state" in
  authorized) ;;
  denied|not_determined|provisional)
    if [[ $1 == --banner ]]; then
      echo 'No post. Check the onboarding result and notification settings.' >&2
      exit 1
    fi ;;
  *) exit 1 ;;
esac
if [[ $1 == --banner ]]; then
  if pgrep -x talktalk-shell >/dev/null; then
    echo 'Quit the shell with Command-Q before the banner check.' >&2
    exit 1
  else
    test "$?" = 1
  fi
  "$helper" post --id "notify:task:c15:awaiting_review:$(date -u +%FT%T.000Z)" \
    --title '躬行 · 通知验证' --body '通知测试已完成，等待你确认。'
  echo 'Request accepted. Check the banner and icon before clicking.'
fi
