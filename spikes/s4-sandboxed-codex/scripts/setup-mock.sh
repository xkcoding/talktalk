#!/bin/bash
# Creates the mock repo, two lane worktrees (L1 = lane under test, L2 = "other lane"),
# lane runtime/tmp dirs and a stand-in control directory. Run OUTSIDE any sandbox (this is
# what the core does at dispatch). Idempotent: wipes and recreates.
set -euo pipefail
ROOT=/private/tmp/tts4
CTL="$HOME/Library/Application Support/dev.talktalk.spike.s4"
GIT=/Library/Developer/CommandLineTools/usr/bin/git

rm -rf "$ROOT" "$CTL"
mkdir -p "$ROOT"/{lr/L1,lr/L2,lt/L1,lt/L2,profiles,gitcfg} "$CTL/run" "$CTL/lanes/L1"
chmod 700 "$CTL" "$CTL/run"

# Lane git identity (the lane cannot read ~/.gitconfig)
cat > "$ROOT/gitcfg/lane.gitconfig" <<'EOF'
[user]
	name = talktalk-s4-lane
	email = s4-lane@example.invalid
[init]
	defaultBranch = main
[core]
	excludesFile = /dev/null
[gc]
	auto = 0
[maintenance]
	auto = false
EOF

export GIT_CONFIG_GLOBAL="$ROOT/gitcfg/lane.gitconfig" GIT_CONFIG_NOSYSTEM=1
$GIT init -q "$ROOT/repo"
cd "$ROOT/repo"
printf '# mock repo for talktalk spike S4\n' > README.md
printf 'def add(a, b):\n    return a + b\n' > calc.py
$GIT add -A && $GIT commit -q -m "init mock repo"
$GIT worktree add -q -b change/chg "$ROOT/repo.worktrees/chg-g1"
$GIT worktree add -q -b change/other "$ROOT/repo.worktrees/other-g1"

# Control dir stand-ins (fake secrets, never real ones)
printf 'FAKE-OWNER-TOKEN-s4-%s\n' "$RANDOM$RANDOM" > "$CTL/run/owner.token"; chmod 600 "$CTL/run/owner.token"
printf 'SQLite format 3\0 fake db for s4\n' > "$CTL/talktalk.db"; chmod 600 "$CTL/talktalk.db"
printf '{"offset":0}\n' > "$CTL/lanes/L1/journal.ndjson"
echo "mock ready: $ROOT  ctl: $CTL"
$GIT -C "$ROOT/repo" worktree list
