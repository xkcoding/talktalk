#!/bin/bash
# Removes everything S4 created outside the spike directory and verifies it.
set -u
UIDN=$(id -u)
[ -f /private/tmp/tts4/fixtures.pid ] && kill "$(cat /private/tmp/tts4/fixtures.pid)" 2>/dev/null
for l in $(launchctl print "gui/$UIDN" 2>/dev/null | grep -o 'dev\.talktalk\.spike\.s4\.[A-Za-z0-9._-]*' | sort -u); do
  launchctl bootout "gui/$UIDN/$l" 2>/dev/null && echo "booted out $l"
done
launchctl remove dev.talktalk.spike.s4.escape 2>/dev/null
rm -f "$HOME"/Library/LaunchAgents/dev.talktalk.spike.s4.*.plist
pkill -f '/private/tmp/tts4' 2>/dev/null
pkill -f 'spikes/s4-sandboxed-codex/src/(fixtures|owner-socket|core|lane-host)\.ts' 2>/dev/null
sleep 1
rm -rf /private/tmp/tts4 "$HOME/Library/Application Support/dev.talktalk.spike.s4"
echo "--- verification"
echo "launchd jobs: $(launchctl print "gui/$UIDN" 2>/dev/null | grep -c 'dev\.talktalk\.spike\.s4')"
echo "plists: $(ls "$HOME"/Library/LaunchAgents 2>/dev/null | grep -c 'dev\.talktalk\.spike\.s4')"
echo "processes: $(pgrep -f 'tts4|s4-sandboxed-codex/src' | wc -l | tr -d ' ')"
echo "temp root: $(test -e /private/tmp/tts4 && echo present || echo removed)"
echo "control dir: $(test -e "$HOME/Library/Application Support/dev.talktalk.spike.s4" && echo present || echo removed)"
