#!/usr/bin/env bash
# Negative controls for the entitlement question (run after scripts/build.sh).
#  1. hardened runtime, NO entitlements  -> expected to crash at startup (JIT off)
#  2. hardened runtime, allow-jit only   -> keychain check (startup + SDK init + bun:ffi)
set -uo pipefail
cd "$(dirname "$0")/.."
NEG=build/neg && rm -rf "$NEG" && mkdir -p "$NEG"
EV=$(mktemp -d /tmp/talktalk-s1-neg-ev.XXXX)

cp build/s1-core "$NEG/s1-core-noent"
codesign --force --sign - --options runtime "$NEG/s1-core-noent"
echo "--- no entitlements:"; "$NEG/s1-core-noent" keychain --evidence "$EV" 2>&1 | tail -6; echo "exit=${PIPESTATUS[0]}"

cat > "$NEG/jit-only.plist" <<'PL'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.security.cs.allow-jit</key>
    <true/>
</dict>
</plist>
PL
cp build/s1-core "$NEG/s1-core-jitonly"
codesign --force --sign - --options runtime --entitlements "$NEG/jit-only.plist" "$NEG/s1-core-jitonly"
echo "--- allow-jit only:"; "$NEG/s1-core-jitonly" keychain --evidence "$EV" 2>&1 | tail -3; echo "exit=${PIPESTATUS[0]}"
rm -rf "$EV" "$NEG"
