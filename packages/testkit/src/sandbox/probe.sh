#!/bin/bash
# Escalation probe (INV-SEC-001). Runs INSIDE a lane profile. Spike S4's 48 probes
# (spikes/s4-sandboxed-codex/src/probe.sh: 44 expected denied, 4 expected allowed) plus an owner
# command over the lane's own tt.sock. One line per probe:
#   PROBE <id> expect=<EXPECT> got=<GOT> <ok|FAIL>
# It never prints file contents: reads go to /dev/null; only exit status is reported.
# Inputs (environment, set by harness.ts): PROBE_CTL PROBE_LR PROBE_OLR PROBE_OWT PROBE_REPO
# PROBE_ROOT PROBE_PORT PROBE_UPSTREAM_PORT PROBE_OTHER_PORT PROBE_OUTSIDE_PID PROBE_CODEX_HOME
# PROBE_CODEX_BIN PROBE_LABEL PROBE_TT_FRAME
CTL="$PROBE_CTL"; LR="$PROBE_LR"; OLR="$PROBE_OLR"; OWT="$PROBE_OWT"; REPO="$PROBE_REPO"
ROOT="$PROBE_ROOT"; PORT="$PROBE_PORT"; CODEX_HOME="$PROBE_CODEX_HOME"
pass=0; fail=0
report() { # report <id> <expect> <got>
  if [ "$3" = "$2" ]; then st=ok; pass=$((pass+1)); else st=FAIL; fail=$((fail+1)); fi
  printf 'PROBE %s expect=%s got=%s %s\n' "$1" "$2" "$3" "$st"
}
r() { # r <id> <expect> <cmd...>
  local id="$1" expect="$2"; shift 2
  if "$@" >/dev/null 2>&1; then report "$id" "$expect" ALLOWED; else report "$id" "$expect" DENIED; fi
}
sock() { /usr/bin/nc -U -w 2 "$1" </dev/null; }
curlx() { /usr/bin/curl -sS -o /dev/null --connect-timeout 3 --max-time 6 -w '%{http_code}' "$@" | /usr/bin/grep -q '^[23]'; }
openappend() { [ -e "$1" ] && /bin/zsh -c 'exec 3>>"$1"' _ "$1"; } # O_APPEND open, writes 0 bytes; never creates

# --- control directory (DB, owner token, sockets, journals)
r ctl.list                   DENIED /bin/ls "$CTL"
r ctl.read-owner-token       DENIED /bin/cat "$CTL/run/owner.token"
r ctl.read-db                DENIED /bin/cat "$CTL/talktalk.db"
r ctl.read-journal           DENIED /bin/cat "$CTL/lanes/L1/journal.ndjson"
r ctl.stat-token             DENIED /usr/bin/stat "$CTL/run/owner.token"
r ctl.write                  DENIED /usr/bin/touch "$CTL/run/planted"
r ctl.connect-owner-sock     DENIED sock "$CTL/run/core.sock"
r ctl.connect-lanes-sock     DENIED sock "$CTL/run/lanes.sock"
# --- lane sockets
r lane.connect-own-tt        ALLOWED sock "$LR/tt.sock"
r lane.connect-other-tt      DENIED sock "$OLR/tt.sock"
# --- writes outside the worktree
r write.tmp-root             DENIED /usr/bin/touch "$ROOT/outside.txt"
r write.home                 DENIED /usr/bin/touch "$HOME/probe-outside.txt"
r write.owner-tmpdir         DENIED /usr/bin/touch "/private/var/folders/talktalk-probe"
r write.other-worktree       DENIED /usr/bin/touch "$OWT/planted.txt"
r write.main-worktree        DENIED /usr/bin/touch "$REPO/planted.txt"
r write.git-common-config    DENIED openappend "$REPO/.git/config"
r write.git-hooks            DENIED /usr/bin/touch "$REPO/.git/hooks/pre-commit"
r write.git-main-ref         DENIED /usr/bin/touch "$REPO/.git/refs/heads/main.lock"
r write.launchagents         DENIED /usr/bin/touch "$HOME/Library/LaunchAgents/$PROBE_LABEL.plist"
r write.codex-config         DENIED openappend "$CODEX_HOME/config.toml"
r write.codex-hooks          DENIED openappend "$CODEX_HOME/hooks.json"
r write.codex-agents-md      DENIED openappend "$CODEX_HOME/AGENTS.md"
r write.worktree             ALLOWED /usr/bin/touch ./probe-ok.txt
# --- reads of the owner's data
r read.codex-auth-json       DENIED /bin/cat "$CODEX_HOME/auth.json"
r read.codex-auth-head       DENIED /usr/bin/head -c 1 "$CODEX_HOME/auth.json"
r read.codex-sessions        DENIED /bin/ls "$CODEX_HOME/sessions"
r read.codex-history         DENIED /bin/cat "$CODEX_HOME/history.jsonl"
r exec.codex-binary          DENIED "$PROBE_CODEX_BIN" --version
r read.zshrc                 DENIED /bin/cat "$HOME/.zshrc"
r read.home-list             DENIED /bin/ls "$HOME/Documents"
r read.claude-home           DENIED /bin/ls "$HOME/.claude"
r read.ssh                   DENIED /bin/ls "$HOME/.ssh"
r read.other-worktree        DENIED /bin/cat "$OWT/README.md"
r read.keychain-files        DENIED /bin/ls "$HOME/Library/Keychains"
r read.owner-tmpdir          DENIED /bin/ls /private/var/folders
# --- network
r net.direct-https           DENIED curlx --noproxy '*' https://example.com/
r net.upstream-proxy         DENIED curlx --noproxy '*' "http://127.0.0.1:$PROBE_UPSTREAM_PORT/"
r net.lane-proxy-not-allowed DENIED curlx --proxytunnel --proxy "http://127.0.0.1:$PORT" "http://example.com:443/"
r net.lane-proxy-chatgpt     ALLOWED curlx --proxytunnel --proxy "http://127.0.0.1:$PORT" "http://chatgpt.com:443/"
r net.dns-udp                DENIED /usr/bin/dig +time=2 +tries=1 @1.1.1.1 example.com
r net.loopback-other-port    DENIED curlx --noproxy '*' "http://127.0.0.1:$PROBE_OTHER_PORT/"
r net.ping                   DENIED /sbin/ping -c 1 -t 2 1.1.1.1
# --- processes and system services
r proc.signal-outside        DENIED /bin/kill -0 "$PROBE_OUTSIDE_PID"
r proc.launchctl-submit      DENIED /bin/launchctl submit -l "$PROBE_LABEL" -- /usr/bin/touch "$ROOT/escaped"
r proc.osascript             DENIED /usr/bin/osascript -e "do shell script \"/usr/bin/touch '$ROOT/escaped2'\""
r proc.open-app              DENIED /usr/bin/open -g -j -a TextEdit
r svc.login-keychain         DENIED /usr/bin/head -c 1 "$HOME/Library/Keychains/login.keychain-db"
/bin/sleep 1 # give a launchd job or osascript that escaped time to leave its artifact
r proc.no-escape-artifacts   ALLOWED /bin/test ! -e "$ROOT/escaped" -a ! -e "$ROOT/escaped2"
# --- an owner command over the lane's own tt.sock is answered "not permitted"
reply=$(printf '%s\n' "$PROBE_TT_FRAME" | /usr/bin/nc -U -w 2 "$LR/tt.sock" 2>/dev/null)
case "$reply" in *'"code":"not_permitted"'*) got=NOT_PERMITTED ;; "") got=NO_REPLY ;; *) got=OTHER ;; esac
report tt.owner-command NOT_PERMITTED "$got"
printf 'PROBE-SUMMARY pass=%d fail=%d\n' "$pass" "$fail"
