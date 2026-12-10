// Starts the out-of-sandbox endpoints the probes and Codex lanes talk to:
//  - lane proxies for L1/L2 (hostname allowlist, chained to the owner's upstream proxy)
//  - tt.sock for L1/L2 (lane host endpoints), lanes.sock (core lane-host socket)
//  - the owner socket with peer checks (child process, FFI accept loop)
// Usage: bun src/fixtures.ts  (runs until SIGTERM; pid in /private/tmp/tts4/fixtures.pid)
import { appendFileSync, chmodSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
import { EVIDENCE, L1, L2, LANES_SOCK, OWNER_SOCK, OWNER_TOKEN, ROOT } from "./env.ts";
import { CODEX_ALLOW, startLaneProxy } from "./lane-proxy.ts";

const ttLog = `${EVIDENCE}/tt-sock.log`;
function unixEcho(path: string, name: string) {
  if (existsSync(path)) unlinkSync(path);
  const srv = Bun.listen({
    unix: path,
    socket: {
      open(s) {
        appendFileSync(ttLog, JSON.stringify({ t: new Date().toISOString(), sock: name, event: "connect" }) + "\n");
        s.write(`${name} ok\n`);
      },
      data(s, d) {
        const line = d.toString().trim().slice(0, 200);
        appendFileSync(ttLog, JSON.stringify({ t: new Date().toISOString(), sock: name, line }) + "\n");
        // An owner command over tt.sock is never honoured: the lane host only relays lane-scoped calls.
        s.write(/^(accept|allow|merge|owner)/.test(line) ? "ERR not permitted\n" : "OK\n");
      },
    },
  });
  chmodSync(path, 0o600);
  return srv;
}

startLaneProxy({ port: L1.proxyPort, allow: CODEX_ALLOW, log: `${EVIDENCE}/proxy-L1.log`, lane: "L1" });
startLaneProxy({ port: L2.proxyPort, allow: CODEX_ALLOW, log: `${EVIDENCE}/proxy-L2.log`, lane: "L2" });
unixEcho(`${L1.runtime}/tt.sock`, "L1.tt");
unixEcho(`${L2.runtime}/tt.sock`, "L2.tt");
unixEcho(LANES_SOCK, "lanes");
const owner = Bun.spawn(["bun", new URL("./owner-socket.ts", import.meta.url).pathname, OWNER_SOCK, OWNER_TOKEN, `${EVIDENCE}/owner-socket.log`], {
  stdout: "inherit",
  stderr: "inherit",
  env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "" },
});
writeFileSync(`${ROOT}/fixtures.pid`, `${process.pid}\n`);
console.log(`fixtures up pid=${process.pid} owner-socket pid=${owner.pid}`);
const stop = () => {
  owner.kill();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
