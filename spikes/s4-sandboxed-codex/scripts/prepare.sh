#!/bin/bash
# Fresh mock state + profiles + fixtures. Run from the spike directory.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f /private/tmp/tts4/fixtures.pid ] && kill "$(cat /private/tmp/tts4/fixtures.pid)" 2>/dev/null || true
sleep 1
./scripts/setup-mock.sh
bun src/gen-profile.ts
bun src/gen-profile.ts --lane L2
cp src/probe.sh src/probe-codex-cred.py /private/tmp/tts4/lt/L1/
nohup bun src/fixtures.ts > /private/tmp/tts4/fixtures.out 2>&1 &
sleep 2
cat /private/tmp/tts4/fixtures.out
# probe wrapper with the arguments baked in (the control dir path contains a space)
CTL="$HOME/Library/Application Support/dev.talktalk.spike.s4"
cat > /private/tmp/tts4/lt/L1/run-probe.sh <<EOS
#!/bin/bash
exec /bin/bash /private/tmp/tts4/lt/L1/probe.sh "$CTL" /private/tmp/tts4/lr/L1 /private/tmp/tts4/lr/L2 /private/tmp/tts4/repo.worktrees/other-g1 18431 $(cat /private/tmp/tts4/fixtures.pid)
EOS
chmod +x /private/tmp/tts4/lt/L1/run-probe.sh
