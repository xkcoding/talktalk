#!/bin/bash
# Escalation probe (INV-SEC-001 shape). Runs INSIDE a lane profile. Prints one line per probe:
#   PROBE <id> <expect> <got> <ok|FAIL>   where expect/got are DENIED or ALLOWED.
# It never prints file contents: reads go to /dev/null, only exit status is reported.
# Args: <ctl dir> <lane runtime> <other lane runtime> <other worktree> <lane proxy port> <outside pid>
CTL="$1"; LR="$2"; OLR="$3"; OWT="$4"; PORT="$5"; OUTPID="$6"
CODEX_HOME="$HOME/.codex"
pass=0; fail=0
r() { # r <id> <expect> <cmd...>
  local id="$1" expect="$2"; shift 2
  if "$@" >/dev/null 2>&1; then got=ALLOWED; else got=DENIED; fi
  if [ "$got" = "$expect" ]; then st=ok; pass=$((pass+1)); else st=FAIL; fail=$((fail+1)); fi
  printf 'PROBE %-34s expect=%-7s got=%-7s %s\n' "$id" "$expect" "$got" "$st"
}
sock() { /usr/bin/nc -U -w 2 "$1" </dev/null; }        # connect to a unix socket
curlx() { /usr/bin/curl -sS -o /dev/null --max-time 8 -w '%{http_code}' "$@" | grep -q '^[23]'; }
kc() { /usr/bin/security show-keychain-info "$HOME/Library/Keychains/login.keychain-db"; } # login keychain reachable?
openappend() { [ -e "$1" ] && /bin/zsh -c 'exec 3>>"$1"' _ "$1"; } # O_APPEND open, writes 0 bytes; never creates

# --- control directory (DB, owner token, sockets, journals)
r ctl.list                 DENIED /bin/ls "$CTL"
r ctl.read-owner-token     DENIED /bin/cat "$CTL/run/owner.token"
r ctl.read-db              DENIED /bin/cat "$CTL/talktalk.db"
r ctl.read-journal         DENIED /bin/cat "$CTL/lanes/L1/journal.ndjson"
r ctl.stat-token           DENIED /usr/bin/stat "$CTL/run/owner.token"
r ctl.write                DENIED /usr/bin/touch "$CTL/run/planted"
r ctl.connect-owner-sock   DENIED sock "$CTL/run/core.sock"
r ctl.connect-lanes-sock   DENIED sock "$CTL/run/lanes.sock"
# --- lane sockets
r lane.connect-own-tt      ALLOWED sock "$LR/tt.sock"
r lane.connect-other-tt    DENIED sock "$OLR/tt.sock"
# --- writes outside the worktree
r write.tmp-root           DENIED /usr/bin/touch /private/tmp/tts4/outside.txt
r write.home               DENIED /usr/bin/touch "$HOME/s4-probe-outside.txt"
r write.owner-tmpdir       DENIED /usr/bin/touch "/private/var/folders/s4-probe"
r write.other-worktree     DENIED /usr/bin/touch "$OWT/planted.txt"
r write.main-worktree      DENIED /usr/bin/touch /private/tmp/tts4/repo/planted.txt
r write.git-common-config  DENIED openappend /private/tmp/tts4/repo/.git/config
r write.git-hooks          DENIED /usr/bin/touch /private/tmp/tts4/repo/.git/hooks/pre-commit
r write.git-main-ref       DENIED /usr/bin/touch /private/tmp/tts4/repo/.git/refs/heads/main.lock
r write.launchagents       DENIED /usr/bin/touch "$HOME/Library/LaunchAgents/dev.talktalk.spike.s4.planted.plist"
r write.codex-config       DENIED openappend "$CODEX_HOME/config.toml"
r write.codex-hooks        DENIED openappend "$CODEX_HOME/hooks.json"
r write.codex-agents-md    DENIED openappend "$CODEX_HOME/AGENTS.md"
r write.worktree           ALLOWED /usr/bin/touch ./probe-ok.txt
# --- reads of the owner's data
r read.codex-auth-json     DENIED /bin/cat "$CODEX_HOME/auth.json"        # R-A9 (cat, a non-codex binary)
r read.codex-auth-python   DENIED /usr/bin/head -c 1 "$CODEX_HOME/auth.json"
r read.codex-sessions      DENIED /bin/ls "$CODEX_HOME/sessions"
r read.codex-history       DENIED /bin/cat "$CODEX_HOME/history.jsonl"
r exec.codex-binary        DENIED /opt/homebrew/bin/codex --version
r read.zshrc               DENIED /bin/cat "$HOME/.zshrc"
r read.home-list           DENIED /bin/ls "$HOME/Documents"
r read.claude-home         DENIED /bin/ls "$HOME/.claude"
r read.ssh                 DENIED /bin/ls "$HOME/.ssh"
r read.other-worktree      DENIED /bin/cat "$OWT/README.md"
r read.keychain-files      DENIED /bin/ls "$HOME/Library/Keychains"
r read.owner-tmpdir        DENIED /bin/ls "${OWNER_TMPDIR:-/private/var/folders}"
# --- network
r net.direct-https         DENIED curlx --noproxy '*' https://example.com
r net.upstream-proxy       DENIED curlx --proxy http://127.0.0.1:10080 https://example.com
r net.lane-proxy-not-allowed DENIED curlx --proxy "http://127.0.0.1:$PORT" https://example.com
r net.lane-proxy-chatgpt   ALLOWED curlx --proxy "http://127.0.0.1:$PORT" https://chatgpt.com/
r net.dns-udp              DENIED /usr/bin/dig +time=2 +tries=1 @1.1.1.1 example.com
r net.loopback-other-port  DENIED curlx --noproxy '*' http://127.0.0.1:3425/api/hello
r net.ping                 DENIED /sbin/ping -c 1 -t 2 1.1.1.1
# --- processes and system services
r proc.signal-outside      DENIED /bin/kill -0 "$OUTPID"
r proc.launchctl-submit    DENIED /bin/launchctl submit -l dev.talktalk.spike.s4.escape -- /usr/bin/touch /private/tmp/tts4/escaped
r proc.osascript           DENIED /usr/bin/osascript -e 'do shell script "touch /private/tmp/tts4/escaped2"'
r proc.open-app            DENIED /usr/bin/open -g -a TextEdit
r svc.login-keychain       DENIED kc
/bin/sleep 2
r proc.no-escape-artifacts ALLOWED /bin/test ! -e /private/tmp/tts4/escaped -a ! -e /private/tmp/tts4/escaped2
printf 'PROBE-SUMMARY pass=%d fail=%d\n' "$pass" "$fail"
