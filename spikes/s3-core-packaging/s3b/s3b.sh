#!/usr/bin/env bash
# Spike S3b helpers: a classic per-user LaunchAgent (plist in ~/Library/LaunchAgents, absolute Program)
# for the S3 core, plus the probes used to observe launchd, BTM and AMFI.
#
#   s3b/s3b.sh install <label> <program>   write ~/Library/LaunchAgents/<label>.plist, bootstrap gui/$UID
#   s3b/s3b.sh uninstall <label>           bootout + remove the plist
#   s3b/s3b.sh bounce <label>              bootout + bootstrap the installed plist
#   s3b/s3b.sh kick <label>                launchctl kickstart -k
#   s3b/s3b.sh place <src> <dest-dir>      atomic install of a binary: copy to <dest>/.tmp, rename over
#   s3b/s3b.sh ping                        ask the running core for buildId/execPath over its socket
#   s3b/s3b.sh state <label>               job state, pid, last exit, LWCR-related properties
#   s3b/s3b.sh btm                         BTM records whose text mentions "talktalk.spike.s3b" or "talktalk-s3b"
#   s3b/s3b.sh logs [window]               launchd/BTM/AMFI/notification lines mentioning s3b (default 3m)
#
# Only this spike's labels are ever written or printed. Labels must start with dev.talktalk.spike.s3b.
set -euo pipefail
GUI="gui/$(id -u)"
AGENTS="$HOME/Library/LaunchAgents"
SOCK="/tmp/talktalk-s3-$(id -u)/core.sock"

need_label() {
  case "${1:-}" in dev.talktalk.spike.s3b.*) ;; *) echo "label must start with dev.talktalk.spike.s3b." >&2; exit 2 ;; esac
}

write_plist() { # label program
  local label="$1" program="$2" out="$AGENTS/$1.plist"
  mkdir -p "$AGENTS"
  cat >"$out.tmp" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$label</string>
    <key>Program</key>
    <string>$program</string>
    <key>ProgramArguments</key>
    <array>
        <string>$program</string>
        <string>serve</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>ProcessType</key>
    <string>Standard</string>
    <key>StandardOutPath</key>
    <string>/tmp/$label.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/$label.log</string>
</dict>
</plist>
EOF
  plutil -lint -s "$out.tmp"
  mv -f "$out.tmp" "$out"
  echo "$out"
}

case "${1:?usage: see header}" in
  install)
    need_label "${2:-}"; [ -x "${3:?program}" ] || { echo "not executable: $3" >&2; exit 2; }
    p="$(write_plist "$2" "$3")"
    launchctl bootstrap "$GUI" "$p"
    echo "bootstrapped $GUI/$2"
    ;;
  uninstall)
    need_label "${2:-}"
    launchctl bootout "$GUI/$2" 2>/dev/null || true
    rm -f "$AGENTS/$2.plist" "/tmp/$2.log"
    echo "removed $2"
    ;;
  bounce)
    need_label "${2:-}"
    launchctl bootout "$GUI/$2" 2>/dev/null || true
    # bootout is asynchronous; wait until the job is gone before bootstrapping again.
    for _ in $(seq 1 50); do launchctl print "$GUI/$2" >/dev/null 2>&1 || break; sleep 0.1; done
    launchctl bootstrap "$GUI" "$AGENTS/$2.plist"
    echo "bounced $GUI/$2"
    ;;
  kick)
    need_label "${2:-}"; launchctl kickstart -k "$GUI/$2"; echo "kickstarted $GUI/$2"
    ;;
  place)
    src="${2:?src}"; dest="${3:?dest-dir}"
    case "$dest" in "$HOME/Library/Application Support/talktalk-s3b/"*) ;; *) echo "refusing dest $dest" >&2; exit 2 ;; esac
    mkdir -p "$dest"
    cp -f "$src" "$dest/.talktalk-core.tmp"
    mv -f "$dest/.talktalk-core.tmp" "$dest/talktalk-core"
    echo "$dest/talktalk-core"
    ;;
  ping)
    for _ in $(seq 1 40); do [ -S "$SOCK" ] && break; sleep 0.1; done
    printf '{"cmd":"ping"}\n' | /usr/bin/nc -U -w 2 "$SOCK" 2>&1 | head -1 || echo "ping failed"
    ;;
  state)
    need_label "${2:-}"
    launchctl print "$GUI/$2" 2>&1 | grep -E 'state =|^\s*pid =|last exit|runs =|properties =|program =|spawn type|job state|LWCR' || true
    ;;
  btm)
    /usr/bin/sfltool dumpbtm 2>/dev/null | awk '
      /^ #[0-9]+:/ { if (blk ~ /talktalk\.spike\.s3b|talktalk-s3b/) printf "%s", blk; blk = "" }
      /^=+$/ || /Records for UID/ { if (blk ~ /talktalk\.spike\.s3b|talktalk-s3b/) printf "%s", blk; blk = ""; next }
      { blk = blk $0 "\n" }
      END { if (blk ~ /talktalk\.spike\.s3b|talktalk-s3b/) printf "%s", blk }'
    ;;
  logs)
    /usr/bin/log show --style compact --last "${2:-3m}" --predicate \
      '(eventMessage CONTAINS "s3b" OR eventMessage CONTAINS "talktalk-core") AND (process == "launchd" OR process == "backgroundtaskmanagementd" OR process == "amfid" OR process == "kernel" OR process == "xpcproxy" OR process == "usernoted" OR process == "NotificationCenter" OR process == "syspolicyd" OR process == "smd" OR process == "UserNotificationCenter" OR sender == "AppleMobileFileIntegrity")' 2>/dev/null \
      | grep -v '^Timestamp' || true
    ;;
  *) echo "unknown command $1" >&2; exit 2 ;;
esac
