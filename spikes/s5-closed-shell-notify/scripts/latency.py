#!/usr/bin/env python3
"""latency.py N LABEL VIA APP.app  -> runs N posts, prints per-run app-side 'added' ms and usernoted 'Delivering' ms (both since t0 = just before launch)."""
import json, os, re, subprocess, sys, time, datetime, tempfile, statistics
n, label, via, app = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
rows = []
for i in range(n):
    rid = f"lat-{label}-{i}-{int(time.time())}"
    out = tempfile.mktemp(prefix="s5-lat-"); t0 = int(time.time() * 1000)
    open(out + ".t0", "w").write(str(t0))
    args = ["post", "--id", rid, "--title", "S5 latency", "--body", label, "--t0", out + ".t0"]
    if via == "open":
        subprocess.run(["/usr/bin/open", "-n", "-g", "-j", "--stdout", out, "--stderr", out, app, "--args"] + args, check=True)
    else:
        subprocess.Popen([app + "/Contents/MacOS/s5app"] + args, stdout=open(out, "w"), stderr=subprocess.STDOUT)
    for _ in range(150):
        time.sleep(0.1)
        if os.path.exists(out) and '"ev":"exit"' in open(out).read(): break
    ev = {}
    for l in open(out):
        try: d = json.loads(l)
        except Exception: continue
        ev.setdefault(d["ev"], d)
    rows.append((rid, t0, ev))
    time.sleep(1.0)
time.sleep(1)
start = datetime.datetime.fromtimestamp(rows[0][1] / 1000 - 2).strftime("%Y-%m-%d %H:%M:%S")
log = subprocess.run(["/usr/bin/log", "show", "--start", start, "--style", "compact", "--predicate",
                      'process == "usernoted"'], capture_output=True, text=True).stdout
res = []
for rid, t0, ev in rows:
    m = re.search(r"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+).*(?:Delivering|Presenting) <NotificationRecord[^>]*req:\"%s\"" % re.escape(rid), log)
    dl = None
    if m:
        dt = datetime.datetime.strptime(m.group(1)[:23], "%Y-%m-%d %H:%M:%S.%f")
        dl = int(dt.timestamp() * 1000) - t0
    res.append((ev.get("main", {}).get("tMs"), ev.get("added", {}).get("tMs"), dl))
    print(f"{label:<14} run: main={res[-1][0]}ms added={res[-1][1]}ms usernoted-delivering={dl}ms")
for k, name in ((1, "added"), (2, "delivering")):
    v = [r[k] for r in res if r[k] is not None]
    if v: print(f"{label:<14} {name}: median={statistics.median(v)}ms min={min(v)} max={max(v)} (n={len(v)})")
