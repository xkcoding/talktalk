#!/usr/bin/env bash
# Build the spike bundle: compile the Bun core, sign it FIRST with its own identifier, hardened runtime and
# JIT entitlement, then let `tauri build` copy it in via bundle.macOS.files and sign the outer app
# (hardened runtime, no JIT).
#
#   scripts/build.sh adhoc [build-id]        Tauri signs the outer app with signingIdentity "-"
#   scripts/build.sh selfsigned [build-id]   needs S3_KEYCHAIN + S3_IDENTITY (scripts/signing-identity.sh);
#                                            tauri build --no-sign, then codesign the outer app here
#
# S3_BUNDLE_ID (default dev.talktalk.spike.s3) selects the bundle id; the agent label and the core's
# signing identifier are "<bundle id>.core". A fresh bundle id gives a fresh Background Task Management
# record (records survive unregister). A different build-id changes the core's bytes → new cdhash.
#
# Spike S3b opt-ins (defaults keep the S3 behaviour):
#   S3_CORE_ONLY=1           stop after compiling + signing build/talktalk-core (no Tauri build)
#   S3_EMBED_AGENT_PLIST=0   do not place Contents/Library/LaunchAgents/<label>.plist in the app
set -euo pipefail
cd "$(dirname "$0")/.."
MODE="${1:?usage: build.sh adhoc|selfsigned [build-id]}"
BUILD_ID="${2:-$(date +%Y%m%dT%H%M%S)}"
BUNDLE_ID="${S3_BUNDLE_ID:-dev.talktalk.spike.s3}"
LABEL="$BUNDLE_ID.core"
APP=shell/target/release/bundle/macos/TalkTalkS3.app

case "$MODE" in
  adhoc) SIGN=(--sign -) ;;
  selfsigned)
    : "${S3_KEYCHAIN:?run scripts/signing-identity.sh create first}" "${S3_IDENTITY:?}"
    SIGN=(--sign "$S3_IDENTITY" --keychain "$S3_KEYCHAIN")
    # codesign only finds the identity when its keychain is on the user search list (--keychain alone
    # reports "no identity found"). Add it for this build and restore the original list on exit.
    ORIG=()
    while IFS= read -r l; do [ -n "$l" ] && ORIG+=("$l"); done < <(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')
    trap 'security list-keychains -d user -s "${ORIG[@]}"' EXIT
    security list-keychains -d user -s "${ORIG[@]}" "$S3_KEYCHAIN"
    ;;
  *) echo "unknown mode $MODE" >&2; exit 2 ;;
esac

rm -rf build/LaunchAgents && mkdir -p build/LaunchAgents
bun build --compile --target=bun-darwin-arm64 --define "BUILD_ID=\"$BUILD_ID\"" core/main.ts --outfile build/talktalk-core

# 1. Core: inside-out signing starts here. Its entitlements are only allow-jit.
codesign --force "${SIGN[@]}" --identifier "$LABEL" --options runtime \
  --entitlements packaging/core.entitlements.plist --timestamp=none build/talktalk-core
if [ "${S3_CORE_ONLY:-0}" = 1 ]; then
  echo "built build/talktalk-core (mode=$MODE identifier=$LABEL build-id=$BUILD_ID)"
  exit 0
fi

# 2. LaunchAgent plist and the Tauri config overlay that places both files.
sed -e "s|__LABEL__|$LABEL|g" -e "s|__BUNDLE_ID__|$BUNDLE_ID|g" packaging/agent.plist.template \
  >"build/LaunchAgents/$LABEL.plist"
plutil -lint -s "build/LaunchAgents/$LABEL.plist"
EMBED=""
if [ "${S3_EMBED_AGENT_PLIST:-1}" = 1 ]; then
  EMBED=",
    \"Library/LaunchAgents/$LABEL.plist\": \"../build/LaunchAgents/$LABEL.plist\""
fi
cat >build/tauri.overlay.json <<EOF
{
  "identifier": "$BUNDLE_ID",
  "bundle": { "macOS": { "files": {
    "MacOS/talktalk-core": "../build/talktalk-core"$EMBED
  } } }
}
EOF

# 3. Shell. bundle.macOS.files are copied, not re-signed (tauri-bundler macos/app.rs).
cd shell
# tauri-bundler runs `xattr -crs`; a pip-installed xattr earlier on PATH lacks -c/-r. Use Apple's.
export PATH="/usr/bin:$PATH"
if [ "$MODE" = adhoc ]; then
  cargo tauri build --bundles app --config ../build/tauri.overlay.json
else
  cargo tauri build --bundles app --no-sign --config ../build/tauri.overlay.json
  # Same flags tauri-macos-sign uses, minus its Apple-only identity lookup; no --deep.
  codesign --force "${SIGN[@]}" --options runtime \
    --entitlements ../packaging/shell.entitlements.plist --timestamp=none "../$APP"
fi
cd ..
echo "built $APP (mode=$MODE bundle-id=$BUNDLE_ID build-id=$BUILD_ID)"
