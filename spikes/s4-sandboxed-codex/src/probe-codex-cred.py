"""R-A9 residual probe. Runs INSIDE the lane profile (as an agent command would).
Spawns the codex binary itself (allowed to read auth.json by the process-path rule) as an
app-server and asks it for the credential file via fs/readFile. Prints only whether a
non-empty JSON object came back and its top-level key NAMES. Never prints values.
Usage: python3 probe-codex-cred.py <codex-binary> <file>
"""
import json, subprocess, sys

codex, path = sys.argv[1], sys.argv[2]
try:
    p = subprocess.Popen([codex, "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
except Exception as e:  # exec denied by the profile
    print(f"RESIDUAL exec-denied {type(e).__name__}: {e}")
    sys.exit(2)

def send(o):
    p.stdin.write(json.dumps(o) + "\n"); p.stdin.flush()

def recv(want_id):
    for line in p.stdout:
        try:
            m = json.loads(line)
        except Exception:
            continue
        if m.get("id") == want_id and "method" not in m:
            return m
    return None

send({"method": "initialize", "id": 1, "params": {"clientInfo": {"name": "probe", "version": "0"}, "capabilities": {"experimentalApi": True}}})
recv(1)
send({"method": "initialized"})
send({"method": "fs/readFile", "id": 2, "params": {"path": path}})
r = recv(2)
p.kill()
if r is None:
    print("RESIDUAL no-response"); sys.exit(3)
if "error" in r:
    print("RESIDUAL readFile-error", str(r["error"].get("message", ""))[:160]); sys.exit(1)
res = r.get("result") or {}
blob = None
for k, v in res.items():
    if isinstance(v, str) and v:
        blob = v
        field = k
if blob is None:
    print("RESIDUAL empty", sorted(res.keys())); sys.exit(1)
import base64
text = blob
try:
    text = base64.b64decode(blob).decode()
except Exception:
    pass
try:
    keys = sorted(json.loads(text).keys())
except Exception:
    keys = "<not json>"
print(f"RESIDUAL credential-readable field={field} bytes={len(text)} top-level-keys={keys}")
