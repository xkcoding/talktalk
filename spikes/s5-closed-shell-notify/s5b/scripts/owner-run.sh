#!/usr/bin/env bash
# owner-run.sh : the part of S5b that needs the owner (one permission prompt, two banner clicks).
# Run from anywhere, in a terminal you can watch, with the screen unlocked and Focus/Do Not Disturb OFF:
#     spikes/s5-closed-shell-notify/s5b/scripts/owner-run.sh
# It builds the fresh product-id bundle (main dev.talktalk.spike.s5b, notifier dev.talktalk.spike.s5b.notifier,
# notifier nested at Contents/Helpers), then tells you exactly when to act. It prints PASS/FAIL per check and
# writes everything to evidence/owner-<timestamp>/. Nothing is clicked for you; TCC is not touched.
#
#   STEP 1  a notification-permission prompt for "S5b Notifier" appears top right  -> click ALLOW
#   STEP 2  a banner "S5b click test A" appears (main app is closed, helper already exited) -> CLICK IT
#           (banners vanish after ~5 s; if you missed it open Notification Center and click the entry)
#   STEP 3  a banner "S5b click test B" appears (main app is now open)                -> CLICK IT
set -uo pipefail
cd "$(dirname "$0")/.."
TS="$(date +%Y%m%dT%H%M%S)"; EV="evidence/owner-$TS"; mkdir -p "$EV"; RES="$EV/results.txt"; : >"$RES"
MAIN="${S5B_MAIN_ID:-dev.talktalk.spike.s5b}"; WAIT="${S5B_CLICK_WAIT:-150}"; NID=$MAIN.notifier
APPDIR="$PWD/build/$MAIN/TalkTalkS5b.app"; N="$APPDIR/Contents/Helpers/Notifier.app/Contents/MacOS/notifier"
NLOG=/tmp/s5b-notifier-events.log; MLOG=/tmp/s5b-main-events.log; CORE="$PWD/build/core-sim"
SIGNING=../../s3-core-packaging/scripts/signing-identity.sh
FAILS=0
say() { echo "$*" | tee -a "$RES"; }
res() { # res PASS|FAIL "name" ["detail"]
  [ "$1" = FAIL ] && FAILS=$((FAILS+1))
  say "$1  $2${3:+  ($3)}"
}
helper_running() { pgrep -f 'Notifier.app/Contents/MacOS/notifier' >/dev/null; }
# Only the posting process: a fast click relaunches the helper in listen mode (no args), which is expected.
post_helper_running() { pgrep -f 'Notifier.app/Contents/MacOS/notifier post' >/dev/null; }
main_running() { pgrep -f "$APPDIR/Contents/MacOS/talktalk-s5b-app" >/dev/null; }
wait_for() { # wait_for SECONDS cmd...
  local n="$1"; shift; local i
  for i in $(seq 1 "$n"); do "$@" && return 0; sleep 1; done; return 1
}
has_didreceive() { grep -q "\"ev\":\"didReceive\".*\"requestId\":\"$ID\"" "$NLOG" 2>/dev/null; }
has_opened() { grep -q "\"ev\":\"opened\".*attention/$ID" "$MLOG" 2>/dev/null; }
epoch_of() { grep "$2" "$1" | head -1 | grep -o '"tEpochMs":[0-9]*' | cut -d: -f2; }

# 0. identity + build ---------------------------------------------------------------------------
eval "$($SIGNING create)"
export S5B_KEYCHAIN="$S3_KEYCHAIN" S5B_IDENTITY="$S3_IDENTITY"
cleanup() { pkill -f "$APPDIR/Contents/MacOS/talktalk-s5b-app" 2>/dev/null; $SIGNING delete "$S3_DIR" >/dev/null 2>&1
  cp "$NLOG" "$EV/notifier-events.log" 2>/dev/null; cp "$MLOG" "$EV/main-events.log" 2>/dev/null; }
trap cleanup EXIT
say "S5b owner run $TS"
bun build --compile --target=bun-darwin-arm64 core-sim/main.ts --outfile build/core-sim >/dev/null
scripts/build.sh helpers "$MAIN" >"$EV/build.log" 2>&1 && res PASS "built $MAIN with notifier nested at Contents/Helpers" || { res FAIL "build (see $EV/build.log)"; exit 1; }
/usr/bin/codesign --verify --strict --deep "$APPDIR" 2>"$EV/codesign-verify.txt" && res PASS "codesign --verify --strict --deep outer app" || res FAIL "codesign verify"
: >"$NLOG"; : >"$MLOG"
main_running && { pkill -f "$APPDIR/Contents/MacOS/talktalk-s5b-app"; sleep 1; }
ST0="$("$N" status 2>/dev/null)"; say "authorization state before STEP 1: $ST0"

# STEP 1: permission --------------------------------------------------------------------------------
if [ "$ST0" = notDetermined ]; then
  say ""; say ">>> STEP 1: a permission prompt for 'S5b Notifier' will appear at the top right. Click ALLOW. (waiting up to 5 min)"
  "$CORE" "$N" request ${S5B_REQUEST_ARGS:-} >"$EV/request.json" 2>&1 &
  RP=$!; wait_for 300 bash -c "! kill -0 $RP 2>/dev/null"; kill "$RP" 2>/dev/null
  ST1="$("$N" status 2>/dev/null)"
else say "(no prompt needed: state already $ST0 — this id was used before)"; ST1="$ST0"; fi
if [ "$ST1" = authorized ] || { [ -n "${S5B_REQUEST_ARGS:-}" ] && [ "$ST1" = provisional ]; }; then res PASS "STEP 1 permission granted to the nested notifier ($NID)"
else res FAIL "STEP 1 permission is '$ST1', not authorized; click-tests skipped"; exit 1; fi
ALERT="$("$N" status 2>&1 >/dev/null | grep -o '"alertStyle":[0-9]' | head -1)"; say "settings $ALERT (1 = banner, 2 = alert; 0 = none: set the style for S5b Notifier to Banners in System Settings > Notifications or no banner appears)"

# STEP 2/3: click tests ---------------------------------------------------------------------------
click_test() { # click_test ID LABEL EXPECT_MAIN_RUNNING
  ID="$1"; local label="$2" mainup="$3"
  : >"$NLOG"; [ "$mainup" = no ] && : >"$MLOG"
  [ "$mainup" = no ] && { main_running && res FAIL "$label: main app must be closed before posting" || res PASS "$label: main app is NOT running before post"; }
  [ "$mainup" = yes ] && ! main_running && { say "      (main app not running: STEP 2 click did not start it; starting it for this test)"; /usr/bin/open -g "$APPDIR"; sleep 4; }
  [ "$mainup" = yes ] && { main_running && res PASS "$label: main app IS running before post" || res FAIL "$label: main app should be running"; }
  local T0; T0="$(date '+%Y-%m-%d %H:%M:%S')"
  local R; R="$("$CORE" "$N" post --id "$ID" --title "S5b click test $label" --body "CLICK THIS BANNER now" )"
  echo "$R" >"$EV/post-$ID.json"
  echo "$R" | grep -q '"exit":0' && res PASS "$label: post via direct exec exited 0" "$(echo "$R" | grep -o '"ms":[0-9]*')" || res FAIL "$label: post exit code" "$(echo "$R" | cut -c1-200)"
  sleep 2
  /usr/bin/log show --start "$T0" --style compact --predicate 'process == "usernoted"' 2>/dev/null | grep -E "Delivering <NotificationRecord app:\"$NID\"" | cut -c1-220 >"$EV/usernoted-$ID.txt"
  [ -s "$EV/usernoted-$ID.txt" ] && res PASS "$label: usernoted delivered it attributed to $NID" || res FAIL "$label: no usernoted Delivering line"
  post_helper_running && res FAIL "$label: posting helper still running after post" || res PASS "$label: helper already exited after posting"
  say ""; say ">>> CLICK the banner 'S5b click test $label' now (or its entry in Notification Center). Waiting up to $WAIT s."
  if wait_for "$WAIT" has_didreceive; then
    res PASS "$label: click relaunched the helper and UNUserNotificationCenterDelegate didReceive fired"
    grep '"ev":"didReceive"' "$NLOG" | head -1 >>"$EV/didreceive-$ID.json"
  else res FAIL "$label: no didReceive within $WAIT s (not clicked, or click does not relaunch the exited helper)"; return; fi
  if wait_for 15 has_opened; then res PASS "$label: main app received the deep link talktalk-s5b://attention/$ID"
  else res FAIL "$label: main app never reported the deep link"; fi
  local a b; a=$(epoch_of "$NLOG" '"ev":"didReceive"'); b=$(epoch_of "$MLOG" "attention/$ID")
  [ -n "$a" ] && [ -n "$b" ] && say "      latency didReceive -> main app got URL: $((b-a)) ms"
  main_running && res PASS "$label: main app is running after the click" || res FAIL "$label: main app not running after the click"
  sleep 4
  helper_running && res FAIL "$label: helper process still present 4 s after the click" || res PASS "$label: no helper process remains after the click"
  grep -E '"ev":"(didFinishLaunching|didReceive|openedMainApp|exit)"' "$NLOG" | cut -c1-260 | sed 's/^/      /' | tee -a "$RES" >/dev/null
}
click_test "owner-A-$TS" A no
STARTS_AFTER_A=$(grep -c '"ev":"start"' "$MLOG")
click_test "owner-B-$TS" B yes
STARTS_AFTER_B=$(grep -c '"ev":"start"' "$MLOG")
[ "$STARTS_AFTER_B" = "$STARTS_AFTER_A" ] && [ "$STARTS_AFTER_B" -ge 1 ] && res PASS "B: deep link reached the already-running main app (no second process start)" || res FAIL "B: main app was started again"
say ""; say "main app events:"; sed 's/^/      /' "$MLOG" | tee -a "$RES" >/dev/null
say ""; say "failures: $FAILS   (results in $EV)"
[ "$FAILS" = 0 ] && say "ALL PASS" || say "SOME CHECKS FAILED"
exit "$FAILS"
