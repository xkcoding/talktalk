#!/usr/bin/env bash
# Compile the S1 core with Bun, wrap it in a minimal .app bundle, ad-hoc sign it with
# hardened runtime + Bun's JIT entitlements, and verify the signature.
set -euo pipefail
cd "$(dirname "$0")/.."
BUN="${BUN:-$HOME/.bun/bin/bun}"
APP=build/TalkTalkS1.app
rm -rf build && mkdir -p "$APP/Contents/MacOS"

"$BUN" build --compile --target=bun-darwin-arm64 src/main.ts --outfile build/s1-core
cp packaging/Info.plist "$APP/Contents/Info.plist"
cp build/s1-core "$APP/Contents/MacOS/s1-core"

# Ad-hoc identity ("-"), hardened runtime (required for notarization later), JIT entitlements.
codesign --force --sign - --options runtime --entitlements packaging/entitlements.plist --timestamp=none "$APP"

codesign --verify --strict --verbose=4 "$APP"
codesign --display --verbose=2 "$APP" 2>&1 | grep -E "Identifier|Format|CodeDirectory|Signature|flags|TeamIdentifier"
codesign --display --entitlements - --xml "$APP" 2>/dev/null | plutil -p - || true
ls -l build/s1-core "$APP/Contents/MacOS/s1-core"
