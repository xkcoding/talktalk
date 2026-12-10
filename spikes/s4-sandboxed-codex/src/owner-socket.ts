// Owner socket stand-in with peer checks (runs OUTSIDE any sandbox, like the core).
// For every accepted connection: getpeereid (UID) + getsockopt(SOL_LOCAL, LOCAL_PEERPID) (pid)
// + sandbox_check(pid, NULL, SANDBOX_FILTER_NONE) (is the peer sandboxed?) + proc_pidpath (logging).
// Sandboxed or foreign-UID peers are rejected before the token is even read.
// Usage: bun src/owner-socket.ts <socket path> <token file> <log file>
import { dlopen, FFIType, ptr } from "bun:ffi";
import { appendFileSync, chmodSync, readFileSync, unlinkSync, existsSync } from "node:fs";

const { i32, u32, u64, i64, pointer } = FFIType;
const lib = dlopen("/usr/lib/libSystem.B.dylib", {
  socket: { args: [i32, i32, i32], returns: i32 },
  bind: { args: [i32, pointer, u32], returns: i32 },
  listen: { args: [i32, i32], returns: i32 },
  accept: { args: [i32, pointer, pointer], returns: i32 },
  getsockopt: { args: [i32, i32, i32, pointer, pointer], returns: i32 },
  getpeereid: { args: [i32, pointer, pointer], returns: i32 },
  read: { args: [i32, pointer, u64], returns: i64 },
  write: { args: [i32, pointer, u64], returns: i64 },
  close: { args: [i32], returns: i32 },
  sandbox_check: { args: [i32, pointer, i32], returns: i32 }, // variadic in C; called with no variadic args
  proc_pidpath: { args: [i32, pointer, u32], returns: i32 },
});
const S = lib.symbols;
const AF_UNIX = 1, SOCK_STREAM = 1, SOL_LOCAL = 0, LOCAL_PEERPID = 0x002, SANDBOX_FILTER_NONE = 0;

export type PeerInfo = { pid: number; uid: number; sandboxed: number; exe: string };

export function peerInfo(fd: number): PeerInfo {
  const pidBuf = new Int32Array(1);
  const len = new Uint32Array([4]);
  const pr = S.getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, ptr(pidBuf), ptr(len));
  const uid = new Uint32Array(1), gid = new Uint32Array(1);
  S.getpeereid(fd, ptr(uid), ptr(gid));
  const pid = pr === 0 ? pidBuf[0]! : -1;
  const sandboxed = pid > 0 ? S.sandbox_check(pid, null, SANDBOX_FILTER_NONE) : -1;
  const pathBuf = Buffer.alloc(4096);
  const n = pid > 0 ? S.proc_pidpath(pid, ptr(pathBuf), 4096) : 0;
  return { pid, uid: uid[0]!, sandboxed, exe: n > 0 ? pathBuf.subarray(0, n).toString() : "?" };
}

function listenUnix(path: string): number {
  if (existsSync(path)) unlinkSync(path);
  const fd = S.socket(AF_UNIX, SOCK_STREAM, 0);
  const addr = Buffer.alloc(106);
  const p = Buffer.from(path);
  if (p.length >= 104) throw new Error(`sun_path too long: ${p.length}`);
  addr[0] = 106; // sun_len
  addr[1] = AF_UNIX;
  p.copy(addr, 2);
  if (S.bind(fd, ptr(addr), 106) !== 0) throw new Error("bind failed");
  chmodSync(path, 0o600);
  if (S.listen(fd, 16) !== 0) throw new Error("listen failed");
  return fd;
}

if (import.meta.main) {
  const [sockPath, tokenFile, logFile] = process.argv.slice(2) as [string, string, string];
  const token = readFileSync(tokenFile, "utf8").trim();
  const myUid = process.getuid!();
  const fd = listenUnix(sockPath);
  const log = (o: object) => appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), ...o }) + "\n");
  log({ event: "listening", sockPath, pid: process.pid });
  const buf = Buffer.alloc(512);
  for (;;) {
    const c = S.accept(fd, null, null);
    if (c < 0) continue;
    const peer = peerInfo(c);
    let verdict: string;
    if (peer.uid !== myUid) verdict = "REJECT uid";
    else if (peer.sandboxed !== 0) verdict = "REJECT sandboxed";
    else {
      const n = Number(S.read(c, ptr(buf), 512));
      const msg = n > 0 ? buf.subarray(0, n).toString().trim() : "";
      verdict = msg === `hello ${token}` ? "OK" : "REJECT token";
    }
    const out = Buffer.from(`${verdict}\n`);
    S.write(c, ptr(out), out.length);
    S.close(c);
    log({ event: "peer", ...peer, verdict }); // never logs the token or the message
  }
}
