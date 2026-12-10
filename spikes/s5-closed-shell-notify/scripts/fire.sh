#!/usr/bin/env bash
# fire.sh via(open|direct) APP.app ARGS...   writes t0, launches, waits for exit, prints key events
via=$1; app=$2; shift 2
out=$(mktemp /tmp/s5-fire.XXXXXX); t0=/tmp/s5-t0-$$
python3 -c 'import time;print(int(time.time()*1000))' >$t0
if [ "$via" = open ]; then /usr/bin/open -n -g -j --stdout $out --stderr $out "$app" --args "$@" --t0 $t0
else "$app/Contents/MacOS/s5app" "$@" --t0 $t0 >$out 2>&1 & fi
for i in $(seq 1 100); do grep -q '"ev":"exit"' $out 2>/dev/null && break; sleep 0.1; done
python3 - "$out" <<'PY'
import json,sys
for l in open(sys.argv[1]):
    try: d=json.loads(l)
    except: continue
    k={x:d[x] for x in d if x in("auth","granted","how","addMs","err","count","hasId","code","alertStyle","alert","policy")}
    print(f'{d["tMs"]:>6}ms {d["ev"]:<18}', k or "")
PY
rm -f $out $t0
