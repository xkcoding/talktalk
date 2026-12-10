// Spike S3 core: the smallest stand-in for the talktalk core that exercises what packaging must keep
// working — Bun's JIT under hardened runtime, a 0600 Unix socket, and Keychain ACL behaviour.
//
//   talktalk-core --version             print version JSON and exit
//   talktalk-core jit                   run the JIT probe once and print the result
//   talktalk-core serve                 listen on the Unix socket (what the LaunchAgent runs)
//   talktalk-core kc-write <keychain>   store a dummy secret in the given (temporary) keychain
//   talktalk-core kc-read <keychain>    read it back with user interaction disabled
//
// Socket protocol: one JSON object per line → one JSON object per line.
//   {"cmd":"ping"} | {"cmd":"jit"} | {"cmd":"kc-read","keychain":"/path"}
import { numberOfDFGCompiles } from "bun:jsc";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { kcRead, kcWrite } from "./keychain.ts";

declare const BUILD_ID: string;
const buildId = typeof BUILD_ID === "string" ? BUILD_ID : "dev";
const VERSION = "0.0.0-s3";

export function socketPath(): string {
  // Deterministic for both a launchd-spawned agent (no TMPDIR) and an interactive shell.
  return `/tmp/talktalk-s3-${userInfo().uid}/core.sock`;
}

function versionInfo() {
  return { name: "talktalk-core", version: VERSION, buildId, bun: Bun.version, pid: process.pid, ppid: process.ppid, execPath: process.execPath };
}

// JIT-heavy path: a hot numeric loop that JSC tiers up to the DFG/FTL JITs, plus a tiny WebAssembly
// module and a SharedArrayBuffer (Bun crashes at startup with "SharedArrayBuffer is not defined" when
// hardened runtime denies JIT — spike S1 negative control).
function hot(n: number): number {
  let acc = 0;
  for (let i = 0; i < n; i++) acc = (acc + ((i * 2654435761) >>> 0)) % 1_000_003;
  return acc;
}

// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const WASM_ADD = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01,
  0x03, 0x61, 0x64, 0x64, 0x00, 0x00, 0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
]);

export function jitProbe() {
  const t0 = performance.now();
  let checksum = 0;
  for (let r = 0; r < 200; r++) checksum = (checksum + hot(100_000)) % 1_000_003;
  const ms = Math.round(performance.now() - t0);
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(WASM_ADD));
  const add = wasm.exports.add as (a: number, b: number) => number;
  let wasmSum = 0;
  for (let i = 0; i < 100_000; i++) wasmSum = add(wasmSum, 1);
  const sab = new SharedArrayBuffer(8);
  Atomics.add(new Int32Array(sab), 0, 1);
  return { dfgCompiles: numberOfDFGCompiles(hot), hotLoopMs: ms, checksum, wasmSum, sharedArrayBuffer: sab.byteLength === 8 };
}

type Request = { cmd?: string; keychain?: string };

function handle(req: Request): unknown {
  switch (req.cmd) {
    case "ping":
      return { ok: true, ...versionInfo() };
    case "jit":
      return { ok: true, jit: jitProbe() };
    case "kc-read":
      if (!req.keychain) return { ok: false, error: "keychain path required" };
      return { ok: true, kc: kcRead(req.keychain) };
    default:
      return { ok: false, error: `unknown cmd ${String(req.cmd)}` };
  }
}

function serve(): void {
  const path = socketPath();
  const dir = path.slice(0, path.lastIndexOf("/"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  rmSync(path, { force: true });
  const buffers = new WeakMap<object, string>();
  Bun.listen({
    unix: path,
    socket: {
      open(s) {
        buffers.set(s, "");
      },
      data(s, chunk) {
        let buf = (buffers.get(s) ?? "") + chunk.toString();
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          let reply: unknown;
          try {
            reply = handle(JSON.parse(line) as Request);
          } catch (e) {
            reply = { ok: false, error: String(e) };
          }
          s.write(JSON.stringify(reply) + "\n");
        }
        buffers.set(s, buf);
      },
    },
  });
  chmodSync(path, 0o600);
  console.log(JSON.stringify({ event: "listening", socket: path, ...versionInfo(), jit: jitProbe() }));
  const stop = () => {
    rmSync(path, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

const [cmd, arg] = process.argv.slice(2);
switch (cmd) {
  case "--version":
    console.log(JSON.stringify(versionInfo()));
    break;
  case "jit":
    console.log(JSON.stringify(jitProbe()));
    break;
  case "serve":
    serve();
    break;
  case "kc-write":
  case "kc-read":
    if (!arg) {
      console.error(`usage: talktalk-core ${cmd} <keychain-path>`);
      process.exit(2);
    }
    {
      const r = cmd === "kc-write" ? kcWrite(arg) : kcRead(arg);
      console.log(JSON.stringify(r));
      process.exit(r.status === 0 ? 0 : 1);
    }
    break;
  default:
    console.error("usage: talktalk-core --version | jit | serve | kc-write <keychain> | kc-read <keychain>");
    process.exit(2);
}
