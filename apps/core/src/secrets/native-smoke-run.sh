#!/bin/bash
# One-shot setup + run + cleanup for the opt-in native Keychain smoke (task 4.1).
# Owner-approved replacement (2026-12-10) for the manual Keychain Access / Certificate Assistant setup.
# Creates two throwaway file keychains inside the lane, a throwaway self-signed code-signing
# identity, runs the lane's native smoke runner, and removes everything. Never touches the login
# keychain or the default keychain; the user search list is saved and restored.
set -euo pipefail

LANE="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
RES="$LANE/node_modules/.cache/c3-native-smoke-resources"
ITEMS="$RES/items.keychain-db"
SIGNING="$RES/signing.keychain-db"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/c3-smoke-cert.XXXXXX")"
OPENSSL=/usr/bin/openssl

[ "$(uname -s)/$(uname -m)" = "Darwin/arm64" ] || { echo "needs macOS on Apple silicon"; exit 2; }
[ -d "$LANE" ] || { echo "lane worktree not found: $LANE"; exit 2; }
if [ -e "$ITEMS" ] || [ -e "$SIGNING" ]; then
  echo "resource keychains already exist in $RES; remove them first (they must be throwaway)"; exit 2
fi

# Save the user's keychain search list exactly (one path per line, quotes stripped).
SAVED_LIST=()
while IFS= read -r line; do
  line="${line#"${line%%[![:space:]]*}"}"; line="${line%\"}"; line="${line#\"}"
  [ -n "$line" ] && SAVED_LIST+=("$line")
done < <(/usr/bin/security list-keychains -d user)

restore_list() { /usr/bin/security list-keychains -d user -s "${SAVED_LIST[@]}"; }

cleanup() {
  status=$?
  restore_list || true
  for kc in "$ITEMS" "$SIGNING"; do
    [ -e "$kc" ] && /usr/bin/security delete-keychain "$kc" >/dev/null 2>&1 || true
  done
  rm -rf "$WORK"
  find "$RES" -maxdepth 1 -name 'run-*' -type d -exec rm -rf {} + 2>/dev/null || true
  echo "cleanup: items keychain present=$([ -e "$ITEMS" ] && echo yes || echo no)," \
       "signing keychain present=$([ -e "$SIGNING" ] && echo yes || echo no)," \
       "search list restored=$([ "$(/usr/bin/security list-keychains -d user | tr -d ' "' | sort)" = "$(printf '%s\n' "${SAVED_LIST[@]}" | sort)" ] && echo yes || echo no)"
  exit $status
}
trap cleanup EXIT INT TERM

mkdir -p "$RES"
KC_PW="$("$OPENSSL" rand -hex 24)"
P12_PW="$("$OPENSSL" rand -hex 24)"

echo "1/5 creating two throwaway keychains"
for kc in "$ITEMS" "$SIGNING"; do
  /usr/bin/security create-keychain -p "$KC_PW" "$kc"
  /usr/bin/security set-keychain-settings "$kc"          # no auto-lock timeout
  /usr/bin/security unlock-keychain -p "$KC_PW" "$kc"
done
restore_list   # take both out of the search list, then add only the signing keychain (codesign needs it listed)
/usr/bin/security list-keychains -d user -s "${SAVED_LIST[@]}" "$SIGNING"

echo "2/5 generating a throwaway self-signed code-signing identity"
cat > "$WORK/cert.cnf" <<'EOF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = talktalk credentials smoke (throwaway)
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 1 -config "$WORK/cert.cnf" \
  -keyout "$WORK/key.pem" -out "$WORK/cert.pem" >/dev/null 2>&1
"$OPENSSL" pkcs12 -export -inkey "$WORK/key.pem" -in "$WORK/cert.pem" \
  -name "talktalk-smoke" -out "$WORK/id.p12" -passout "pass:$P12_PW" >/dev/null 2>&1
SHA1="$("$OPENSSL" x509 -noout -fingerprint -sha1 -in "$WORK/cert.pem" | sed 's/.*=//; s/://g')"

echo "3/5 importing it into the signing keychain only (codesign pre-authorized)"
/usr/bin/security import "$WORK/id.p12" -k "$SIGNING" -P "$P12_PW" -T /usr/bin/codesign >/dev/null
/usr/bin/security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KC_PW" "$SIGNING" >/dev/null
rm -f "$WORK/key.pem" "$WORK/id.p12"   # private key now only lives in the throwaway keychain

echo "4/5 running the native smoke (identity $SHA1)"
cd "$LANE"
set +e
bun apps/core/src/secrets/native-smoke.ts --run --dedicated-test-resources --identity="$SHA1"
SMOKE=$?
set -e
echo "smoke exit=$SMOKE"

echo "5/5 evidence"
EVID="$(find "$LANE/apps/core/src/secrets" -maxdepth 1 -name 'native-smoke-evidence.json' | head -1)"
[ -n "$EVID" ] && cat "$EVID" || echo "no evidence file written"
exit $SMOKE
