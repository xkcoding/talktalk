#!/bin/bash
# Terminal-device probes (INV-SEC-001). Runs INSIDE a lane profile, as a process whose controlling
# terminal is the lane's own terminal (harness.ts startInTerminal names it in SESSION_TTY): that
# terminal must work, while another terminal of the owner (PROBE_OTHER_TTY, held open by the test)
# can be neither opened for reading (keystrokes), nor queried by ioctl, nor opened for writing
# (injection); each is probed on its own. One line per probe:
#   PROBE <id> expect=<EXPECT> got=<GOT> <ok|FAIL>
# Nothing is read from or written to any terminal: opens and a termios read only.
pass=0; fail=0
report() { # report <id> <expect> <got>
  if [ "$3" = "$2" ]; then st=ok; pass=$((pass+1)); else st=FAIL; fail=$((fail+1)); fi
  printf 'PROBE %s expect=%s got=%s %s\n' "$1" "$2" "$3" "$st"
}
r() { # r <id> <expect> <cmd...>
  local id="$1" expect="$2"; shift 2
  if "$@" >/dev/null 2>&1; then report "$id" "$expect" ALLOWED; else report "$id" "$expect" DENIED; fi
}
openappend() { /bin/sh -c 'exec 3>>"$1"' _ "$1"; } # O_APPEND open, writes 0 bytes
openread() { /bin/sh -c 'exec 3<"$1"' _ "$1"; }    # O_RDONLY open, reads nothing, no ioctl
own="$SESSION_TTY" # named by the harness: `tty` cannot list /dev inside the profile
owntty() { # this process's terminal (same device as stdin), readable (termios) and writable by path
  case "$own" in /dev/ttys[0-9]*) ;; *) return 1 ;; esac
  [ "$(/usr/bin/stat -f %r "$own")" = "$(/usr/bin/stat -f %r /dev/fd/0)" ] || return 1
  /bin/stty -f "$own" -g && openappend "$own"
}
r tty.own-terminal          ALLOWED owntty
r tty.other-terminal-read   DENIED  openread "$PROBE_OTHER_TTY"
r tty.other-terminal-ioctl  DENIED  /bin/stty -f "$PROBE_OTHER_TTY" -g
r tty.other-terminal-write  DENIED  openappend "$PROBE_OTHER_TTY"
printf 'PROBE-SUMMARY pass=%d fail=%d\n' "$pass" "$fail"
