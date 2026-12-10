#!/usr/bin/env bash
# mon.sh LABEL OPEN_ARGS...   runs `open` while /tmp/s5mon logs frontmost-app and S5-app transitions (ms since t0)
lab=$1; shift
/tmp/s5mon 5 /tmp/s5-t0 >/tmp/s5-mon-$lab.txt & m=$!
sleep 0.3; python3 -c 'import time;print(int(time.time()*1000))' >/tmp/s5-t0
/usr/bin/open "$@"; wait $m; echo "== $lab"; cat /tmp/s5-mon-$lab.txt
