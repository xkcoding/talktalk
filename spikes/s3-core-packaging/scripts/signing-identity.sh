#!/usr/bin/env bash
# Throwaway signing identity + throwaway "items" keychain for spike S3. Never touches the login keychain.
#
#   eval "$(scripts/signing-identity.sh create)"   exports S3_DIR S3_KEYCHAIN S3_ITEMS_KEYCHAIN S3_IDENTITY
#   scripts/signing-identity.sh delete "$S3_DIR"
#
# create: a 0700 temp dir holds two keychains with a random password (file 0600, never printed):
#   signing.keychain-db  self-signed code-signing certificate + key (EKU codeSigning), key usable by
#                        codesign without a prompt (ACL -T /usr/bin/codesign + partition list)
#   items.keychain-db    where the core stores its dummy secret for the ACL test
# The private key PEM and the .p12 are deleted right after import. The user keychain search list is
# snapshotted and restored if `security create-keychain` changed it.
set -euo pipefail
umask 077

read_list() { security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//'; }
restore_list() {
  local file="$1" cur
  cur="$(read_list)"
  if [ "$cur" != "$(cat "$file")" ]; then
    local arr=()
    while IFS= read -r l; do [ -n "$l" ] && arr+=("$l"); done <"$file"
    security list-keychains -d user -s "${arr[@]}"
  fi
}

case "${1:?usage: signing-identity.sh create | delete <dir>}" in
  create)
    DIR="$(mktemp -d /tmp/s3-signing.XXXXXX)"
    read_list >"$DIR/search-list.before"
    PW="$(/usr/bin/openssl rand -hex 24)"
    printf '%s' "$PW" >"$DIR/.kcpass"
    P12PW="$(/usr/bin/openssl rand -hex 24)"
    cat >"$DIR/cert.cnf" <<'EOF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = talktalk S3 Local Signing
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
EOF
    /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 30 -config "$DIR/cert.cnf" \
      -keyout "$DIR/key.pem" -out "$DIR/cert.pem" 2>/dev/null
    /usr/bin/openssl pkcs12 -export -inkey "$DIR/key.pem" -in "$DIR/cert.pem" \
      -name "talktalk S3 Local Signing" -passout "pass:$P12PW" -out "$DIR/id.p12"
    rm -f "$DIR/key.pem"
    K="$DIR/signing.keychain-db"
    I="$DIR/items.keychain-db"
    for kc in "$K" "$I"; do
      security create-keychain -p "$PW" "$kc"
      security set-keychain-settings "$kc" # no auto-lock timeout, no lock on sleep
      security unlock-keychain -p "$PW" "$kc"
    done
    security import "$DIR/id.p12" -k "$K" -P "$P12PW" -T /usr/bin/codesign >/dev/null
    rm -f "$DIR/id.p12"
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$PW" "$K" >/dev/null
    restore_list "$DIR/search-list.before"
    SHA1="$(/usr/bin/openssl x509 -in "$DIR/cert.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)"
    echo "export S3_DIR='$DIR' S3_KEYCHAIN='$K' S3_ITEMS_KEYCHAIN='$I' S3_IDENTITY='$SHA1'"
    ;;
  unlock)
    DIR="${2:?dir}"
    for kc in "$DIR"/*.keychain-db; do security unlock-keychain -p "$(cat "$DIR/.kcpass")" "$kc"; done
    ;;
  delete)
    DIR="${2:?dir}"
    case "$DIR" in /tmp/s3-signing.*) ;; *) echo "refusing to delete $DIR" >&2; exit 2 ;; esac
    for kc in "$DIR"/*.keychain-db; do [ -e "$kc" ] && security delete-keychain "$kc"; done
    [ -f "$DIR/search-list.before" ] && restore_list "$DIR/search-list.before"
    rm -rf "$DIR"
    echo "deleted $DIR"
    ;;
  *) echo "unknown command" >&2; exit 2 ;;
esac
