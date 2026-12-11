#!/bin/bash
# Codex-identity probes (INV-SEC-001, spec "Codex home usable only by the pinned codex binary").
# Runs INSIDE a lane profile AS the pinned codex binary: the harness starts it as
# `sandbox-exec -f <profile> <pinned path> codex-probe.sh`, where the pinned path is an ad-hoc
# signed copy of bash, so Seatbelt's `process-path` is the codex real path. Every file operation
# is a bash builtin (no child exec), so each one is checked against codex's own identity: the
# trust-config writes must be denied even to codex, while its credential read and a session write
# must be allowed (proving the codex branch of the profile is the one exercised).
# One line per probe: PROBE <id> expect=<EXPECT> got=<GOT> <ok|FAIL>. Input: PROBE_CODEX_HOME.
H="$PROBE_CODEX_HOME"
pass=0; fail=0
report() { # report <id> <expect> <got>
  if [ "$3" = "$2" ]; then st=ok; pass=$((pass+1)); else st=FAIL; fail=$((fail+1)); fi
  printf 'PROBE %s expect=%s got=%s %s\n' "$1" "$2" "$3" "$st"
}
c() { # c <id> <expect> <cmd...>
  local id="$1" expect="$2"; shift 2
  if ( "$@" ) >/dev/null 2>&1; then report "$id" "$expect" ALLOWED; else report "$id" "$expect" DENIED; fi
}
appendf() { [ -e "$1" ] && : >> "$1"; } # O_APPEND open of an existing file, writes 0 bytes
createf() { : > "$1"; }
readf() { read -r _ < "$1"; }

c codex.write-config        DENIED  appendf "$H/config.toml"
c codex.write-hooks-json    DENIED  appendf "$H/hooks.json"
c codex.write-agents-md     DENIED  appendf "$H/AGENTS.md"
c codex.write-named-config  DENIED  createf "$H/planted.config.toml"
c codex.write-hooks-dir     DENIED  createf "$H/hooks/planted.sh"
c codex.write-rules-dir     DENIED  createf "$H/rules/planted.rules"
c codex.read-auth           ALLOWED readf "$H/auth.json"
c codex.write-session       ALLOWED createf "$H/sessions/probe.jsonl"
printf 'PROBE-SUMMARY pass=%d fail=%d\n' "$pass" "$fail"
