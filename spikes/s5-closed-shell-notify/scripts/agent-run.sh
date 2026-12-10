#!/usr/bin/env bash
# agent-run.sh LABEL OUT MODE APP : bootstrap a classic LaunchAgent (plist in /tmp, no BTM) that runs build/core-sim once
set -euo pipefail
cd "$(dirname "$0")/.."
LABEL=$1; OUT=$2; MODE=$3; APP=$4
PL=/tmp/$LABEL.plist
cat >$PL <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$LABEL</string>
<key>Program</key><string>$PWD/build/core-sim</string>
<key>ProgramArguments</key><array><string>$PWD/build/core-sim</string><string>$OUT</string><string>$MODE</string><string>$PWD/$APP</string></array>
<key>RunAtLoad</key><true/><key>ProcessType</key><string>Standard</string>
<key>StandardOutPath</key><string>$OUT.agent</string><key>StandardErrorPath</key><string>$OUT.agent</string>
</dict></plist>
PLIST
/bin/launchctl bootout gui/$UID/$LABEL 2>/dev/null || true
: >$OUT; /bin/launchctl bootstrap gui/$UID $PL
for i in $(seq 1 60); do grep -q '"ev":"exit"' $OUT 2>/dev/null && break; sleep 0.1; done
sleep 0.3
/bin/launchctl bootout gui/$UID/$LABEL 2>/dev/null || true; rm -f $PL
cat $OUT.agent; cut -c1-220 $OUT
