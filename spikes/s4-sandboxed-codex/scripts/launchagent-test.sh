#!/bin/bash
# RA6: does a lane host started detached by a LaunchAgent core survive `launchctl kickstart -k`?
# Usage: scripts/launchagent-test.sh <case> <setsid 0|1> <abandon true|false> <mode codex|dummy>
# Label: dev.talktalk.spike.s4.<case>. Boots out and removes the plist at the end.
set -uo pipefail
CASE="$1"; SETSID="$2"; ABANDON="$3"; MODE="$4"
SPIKE="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="dev.talktalk.spike.s4.${S4_LABEL:-$CASE}"
DIR="/private/tmp/tts4/la/$CASE"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BUN="$(readlink -f "$HOME/.bun/bin/bun")"
UIDN="$(id -u)"
rm -rf "$DIR"; mkdir -p "$DIR"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>Program</key><string>$BUN</string>
  <key>ProgramArguments</key><array><string>$BUN</string><string>$SPIKE/src/core.ts</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>AbandonProcessGroup</key><$ABANDON/>
  <key>ProcessType</key><string>Standard</string>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>$HOME</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>S4_DIR</key><string>$DIR</string>
    <key>S4_SETSID</key><string>$SETSID</string>
    <key>S4_MODE</key><string>$MODE</string>
  </dict>
  <key>StandardOutPath</key><string>$DIR/core.out</string>
  <key>StandardErrorPath</key><string>$DIR/core.err</string>
</dict></plist>
EOF

waitfor() { # waitfor <file> <pattern> <timeout s> [min count]
  local n=0 min="${4:-1}"
  while :; do local c; c=$(grep -c "$2" "$1" 2>/dev/null); [ "${c:-0}" -ge "$min" ] && return 0; sleep 1; n=$((n+1)); [ $n -ge "$3" ] && return 1; done
}
jobpid() { launchctl print "gui/$UIDN/$LABEL" 2>/dev/null | awk '/^\tpid = /{print $3}'; }
alive() { kill -0 "$1" 2>/dev/null && echo alive || echo GONE; }
pinfo() { ps -o pid=,ppid=,pgid=,comm= -p "$1" 2>/dev/null | sed 's/^ *//' || echo "$1 (gone)"; }

echo "== case $CASE: setsid=$SETSID AbandonProcessGroup=$ABANDON mode=$MODE"
launchctl bootstrap "gui/$UIDN" "$PLIST" || { echo "bootstrap failed"; exit 1; }
waitfor "$DIR/core.ndjson" lanehost.connected 90 || echo "WARN: lane host did not connect"
CORE1=$(jobpid); LH=$(cat "$DIR/lanehost.pid"); AG=$(grep -o '"agentPid":[0-9]*' "$DIR/lanehost.ndjson" | head -1 | cut -d: -f2)
echo "before (pid ppid pgid comm): core $(pinfo "$CORE1")"; echo "        lane host $(pinfo "$LH")"; echo "        agent $(pinfo "$AG")"
if [ "$MODE" = codex ]; then
  echo '{"turn":"Reply with exactly one word: alpha"}' > "$DIR/cmd"
  waitfor "$DIR/core.ndjson" turnCompleted 180 && grep turnCompleted "$DIR/core.ndjson" | tail -1 | grep -o '"status":"[a-z]*","text":"[^"]*"' | sed 's/^/turn-1 /'
fi
T0=$(date +%s)
launchctl kickstart -k "gui/$UIDN/$LABEL"
sleep 4
CORE2=$(jobpid)
echo "after kickstart -k: core pid $CORE1 -> ${CORE2:-none}; lane host $LH $(alive "$LH"); agent $AG $(alive "$AG")"
grep -c core.start "$DIR/core.ndjson" | sed 's/^/core starts: /'
grep '"event":"lanehost.found"' "$DIR/core.ndjson" | tail -1 | grep -o '"laneHostPid":[0-9]*' | sed 's/^/new core found lane host: /'
if waitfor "$DIR/core.ndjson" lanehost.connected 30 2; then echo "lane host reconnected to the new core"; else echo "lane host did NOT reconnect"; fi
if [ "$MODE" = codex ] && [ "$(alive "$LH")" = alive ]; then
  echo '{"turn":"Reply with exactly one word: beta"}' > "$DIR/cmd"
  waitfor "$DIR/core.ndjson" turnCompleted 180 2 && grep turnCompleted "$DIR/core.ndjson" | tail -1 | grep -o '"status":"[a-z]*","text":"[^"]*"' | sed 's/^/turn-2 (same thread, after core restart) /'
  grep -o '"threadId":"[^"]*"' "$DIR/lanehost.ndjson" | head -1 | sed 's/^/thread /'
  echo "journal lines: $(wc -l < "$DIR/journal.ndjson")"
fi
# teardown
launchctl bootout "gui/$UIDN/$LABEL" 2>/dev/null; rm -f "$PLIST"
sleep 1
echo "after bootout (job's group handling): lane host $(alive "$LH"); agent $(alive "$AG")"
kill "$LH" "$AG" 2>/dev/null; sleep 1; kill -9 "$LH" "$AG" 2>/dev/null
pkill -f "$DIR" 2>/dev/null
echo "cleanup: lane host $(alive "$LH"); agent $(alive "$AG"); job listed: $(launchctl print "gui/$UIDN/$LABEL" >/dev/null 2>&1 && echo yes || echo no); plist: $(test -e "$PLIST" && echo present || echo removed)"
