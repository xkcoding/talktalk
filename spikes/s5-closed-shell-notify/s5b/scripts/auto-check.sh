#!/usr/bin/env bash
# auto-check.sh : the checks that need no owner interaction. Uses PROVISIONAL authorization (no prompt, quiet
# delivery) so nothing here asks the owner for permission. Fresh ids per run: dev.talktalk.spike.s5b.<tag>h|l.
#   scripts/auto-check.sh <tag>      e.g. auto1  -> builds auto1h (Contents/Helpers) and auto1l (Contents/Library/LoginItems)
# Writes evidence/auto-<tag>.txt. Own temporary signing keychain, deleted on exit; search list restored.
set -uo pipefail
cd "$(dirname "$0")/.."
TAG="${1:?tag}"
EV="evidence/auto-$TAG.txt"; : >"$EV"
SIGNING=../../s3-core-packaging/scripts/signing-identity.sh
eval "$($SIGNING create)"
export S5B_KEYCHAIN="$S3_KEYCHAIN" S5B_IDENTITY="$S3_IDENTITY"
trap '$SIGNING delete "$S3_DIR" >/dev/null' EXIT
LSR=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
NLOG=/tmp/s5b-notifier-events.log; MLOG=/tmp/s5b-main-events.log
out() { echo "$*" | tee -a "$EV"; }
FAILS=0
ok() { # ok "name" cmd...   (cmd run via eval-free arg list)
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then out "PASS  $name"; else out "FAIL  $name"; FAILS=$((FAILS+1)); fi
}
bun build --compile --target=bun-darwin-arm64 core-sim/main.ts --outfile build/core-sim >/dev/null
CORE=$PWD/build/core-sim

check_placement() {
  local P="$1" SUF="$2" REL="$3"
  local MAIN="dev.talktalk.spike.s5b.$TAG$SUF" NID="dev.talktalk.spike.s5b.$TAG$SUF.notifier"
  local APP="$PWD/build/$MAIN/TalkTalkS5b.app" N="$PWD/build/$MAIN/TalkTalkS5b.app/$REL/Contents/MacOS/notifier"
  out ""; out "=== placement $P ($REL)  main=$MAIN notifier=$NID"
  : >"$NLOG"; : >"$MLOG"
  scripts/build.sh "$P" "$MAIN" >>"$EV" 2>&1 || { out "FAIL  build"; FAILS=$((FAILS+1)); return; }
  out "PASS  build (tauri build --no-sign, then codesign; notifier placed by bundle.macOS.files)"
  out "--- codesign --verify --strict --deep (outer app):"; /usr/bin/codesign --verify --strict --deep --verbose=2 "$APP" 2>&1 | tee -a "$EV"
  ok "codesign --verify --strict --deep outer app exits 0" /usr/bin/codesign --verify --strict --deep "$APP"
  out "--- notifier signature:"; /usr/bin/codesign -dv --verbose=2 "$APP/$REL" 2>&1 | grep -E "Identifier|flags|Authority|TeamIdentifier" | tee -a "$EV"
  ok "nested notifier Identifier=$NID" bash -c "/usr/bin/codesign -dv --verbose=2 '$APP/$REL' 2>&1 | grep -q 'Identifier=$NID\$'"
  ok "outer app Identifier=$MAIN" bash -c "/usr/bin/codesign -dv --verbose=2 '$APP' 2>&1 | grep -q 'Identifier=$MAIN\$'"
  ok "main app NOT running" bash -c "! pgrep -f '$APP/Contents/MacOS' >/dev/null"
  out "--- LaunchServices record BEFORE any launch of the helper (informational):"
  $LSR -dump | awk -v id="$NID" '/^path:/{p=$0} /^identifier:/{ if ($2==id) print p }' | sed 's/  */ /' | sort -u | tee -a "$EV"
  out "--- core stand-in execs the helper by path (main app not running):"
  : >"$NLOG"
  "$CORE" "$N" request --provisional | grep -o '"exit":[0-9]*,"ms":[0-9]*,"stdout":\["[a-zA-Z]*"\]' | tee -a "$EV"
  grep -E '"ev":"authResult"' "$NLOG" | cut -c1-200 | tee -a "$EV"
  local S; S=$("$N" status 2>/dev/null); out "status word: $S"
  ok "status prints a state word (authorized|provisional)" bash -c "[ '$S' = authorized ] || [ '$S' = provisional ]"
  local T0; T0=$(date '+%Y-%m-%d %H:%M:%S')
  local R; R=$("$CORE" "$N" post --id "$TAG$SUF-1" --title "S5b $P" --body "posted by core stand-in, main app not running")
  echo "$R" | grep -o '"args":.*"exit":[0-9]*,"ms":[0-9]*' | tee -a "$EV"
  ok "post via direct exec exits 0" bash -c "echo '$R' | grep -q '\"exit\":0'"
  sleep 2
  out "--- usernoted / NotificationCenter attribution:"
  /usr/bin/log show --start "$T0" --style compact --predicate 'process == "usernoted" OR process == "NotificationCenter"' 2>/dev/null \
    | grep -E "(Delivering|Adding new request).*app:\"$NID\"" | sed -E 's/^([^ ]+ [^ ]+).*(Delivering|Adding new request)[^<]*(<NotificationRecord app:"[^"]+" ident:"[^"]+" req:"[^"]+").*/\1 \2 \3/' | cut -c1-200 | tee -a "$EV"
  ok "usernoted delivered a notification for $NID" bash -c "/usr/bin/log show --start '$T0' --style compact --predicate 'process == \"usernoted\"' 2>/dev/null | grep -q 'Delivering <NotificationRecord app:\"$NID\"'"
  ok "no helper process remains after post" bash -c "! pgrep -f 'Notifier.app/Contents/MacOS/notifier' | grep -q ."
  ok "main app still NOT running after post" bash -c "! pgrep -f '$APP/Contents/MacOS' >/dev/null"
  out "--- LaunchServices record AFTER the helper ran:"
  $LSR -dump | awk -v id="$NID" '/^path:/{p=$0} /^identifier:/{ if ($2==id) print p }' | sed 's/  */ /' | sort -u | tee -a "$EV"
  ok "LaunchServices registered $NID at the nested path" bash -c "$LSR -dump | awk -v id='$NID' '/^path:/{p=\$0} /^identifier:/{ if (\$2==id) print p }' | grep -q '$REL'"
  out "--- second half of a click only (open-main, NOT a click simulation): main app not running, then running"
  "$N" open-main --url "talktalk-s5b://attention/$TAG$SUF-A" 2>&1 | grep -o '"ev":"openedMainApp[^}]*' | tee -a "$EV"
  sleep 3
  "$N" open-main --url "talktalk-s5b://attention/$TAG$SUF-B" 2>&1 | grep -o '"ev":"openedMainApp[^}]*' | tee -a "$EV"
  sleep 2
  out "--- main app log:"; tee -a "$EV" <"$MLOG"
  ok "main app started once and received URL A" bash -c "grep -q 'attention/$TAG$SUF-A' '$MLOG'"
  ok "running main app received URL B in the same process (no 2nd start)" bash -c "grep -q 'attention/$TAG$SUF-B' '$MLOG' && [ \$(grep -c '\"ev\":\"start\"' '$MLOG') = 1 ]"
  pkill -f "$APP/Contents/MacOS" 2>/dev/null; sleep 1
  out "--- LaunchServices can launch the helper by bundle id (what a banner click does); no response -> exits 6 after 10 s"
  : >"$NLOG"
  /usr/bin/open -g -j -b "$NID"; sleep 3
  ok "LS launched the helper by id (listen mode logged)" bash -c "grep -q '\"mode\":\"listen\"' '$NLOG'"
  sleep 9
  grep -E '"ev":"(didFinishLaunching|noResponse|exit)"' "$NLOG" | cut -c1-160 | tee -a "$EV"
  ok "listen-mode helper exited by itself (no process left)" bash -c "! pgrep -f 'Notifier.app/Contents/MacOS/notifier' | grep -q ."
}

check_placement helpers h Contents/Helpers/Notifier.app
check_placement loginitems l Contents/Library/LoginItems/Notifier.app
out ""; out "failures: $FAILS"
exit "$FAILS"
