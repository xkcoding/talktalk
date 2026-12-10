#!/usr/bin/env bash
# owner-run.sh : the part of S5 that needs the owner's clicks. Run from the spike dir in a terminal you watch.
# Builds fresh variants (ids dev.talktalk.spike.s5.o*), then asks for permission ONE app at a time and waits
# up to 3 minutes for your click on the notification-style prompt at the top right of the screen.
#   O1 helper ad hoc      -> click ALLOW      O2 helper self-signed -> click ALLOW
#   O3 shell  ad hoc      -> click ALLOW      O4 shell  self-signed -> click ALLOW
#   O5 helper ad hoc      -> click DON'T ALLOW (denied-state test)
# Afterwards it posts one real (non-provisional) notification per allowed app and prints latency/attribution.
set -euo pipefail
cd "$(dirname "$0")/.."
eval "$(../s3-core-packaging/scripts/signing-identity.sh create)"
export S5_KEYCHAIN="$S3_KEYCHAIN" S5_IDENTITY="$S3_IDENTITY"
trap '../s3-core-packaging/scripts/signing-identity.sh delete "$S3_DIR"' EXIT
mk() { S5_ID=dev.talktalk.spike.s5.$1 S5_ROLE=$2 S5_NAME="S5 $3" scripts/build.sh "$4" "$5" b1 | tail -1; }
mk o1 helper "O1 helper adhoc - click ALLOW" O1 adhoc
mk o2 helper "O2 helper selfsigned - click ALLOW" O2 selfsigned
mk o3 shell "O3 shell adhoc - click ALLOW" O3 adhoc
mk o4 shell "O4 shell selfsigned - click ALLOW" O4 selfsigned
mk o5 helper "O5 helper adhoc - click DON'T ALLOW" O5 adhoc
for A in O1 O2 O3 O4 O5; do
  echo ">>> $A: look for the permission prompt; click as the app name says"
  out=/tmp/s5-owner-$A.out; : >$out
  /usr/bin/open -n -g -j --stdout $out --stderr $out build/$A.app --args request
  for i in $(seq 1 45); do grep -q '"ev":"exit"' $out && break; sleep 4; done
  grep -o '"granted":[a-z]*' $out || echo "no answer within 3 minutes"
  pkill -f "build/$A.app/" 2>/dev/null || true
done
for A in O1 O2 O3 O4; do python3 scripts/latency.py 5 "$A" open build/$A.app | tail -2; done
scripts/fire.sh open build/O5.app post --id denied --title "S5 denied" --body "should not show" --force-add
/usr/bin/log show --last 10m --style compact --predicate 'process == "usernoted"' | grep -E 'Presenting <NotificationRecord app:"dev.talktalk.spike.s5.o' | cut -c1-200 | tail -20
