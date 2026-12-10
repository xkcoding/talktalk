// Fake core for the RA6 test, run as a classic LaunchAgent (dev.talktalk.spike.s4.*).
// On start: find a live lane host (pid file) or spawn one detached; serve a unix socket the lane
// host (re)connects to; forward "turn" commands written to <dir>/cmd by the test script.
// Env: S4_DIR (state dir), S4_SETSID ("1" = lane host in a new session), S4_MODE ("codex" | "dummy").
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { Socket } from "bun";

const dir = process.env.S4_DIR!;
const setsid = process.env.S4_SETSID === "1";
const mode = process.env.S4_MODE ?? "dummy";
const log = (o: object) => appendFileSync(`${dir}/core.ndjson`, JSON.stringify({ t: new Date().toISOString(), pid: process.pid, ...o }) + "\n");
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const ps = (pid: number) => Bun.spawnSync(["/bin/ps", "-o", "pid=,ppid=,pgid=,sess=", "-p", String(pid)], { stdout: "pipe" }).stdout.toString().trim();

log({ event: "core.start", ps: ps(process.pid), setsid, mode });
const pidFile = `${dir}/lanehost.pid`;
const known = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
if (known && alive(known)) log({ event: "lanehost.found", laneHostPid: known, ps: ps(known) });
else {
  const out = openSync(`${dir}/lanehost.out`, "a");
  const child = spawn(process.execPath, [new URL("./lane-host.ts", import.meta.url).pathname], {
    detached: setsid, // detached => setsid(): new session + process group, outside launchd's job group
    stdio: ["ignore", out, out],
    env: { ...process.env },
  });
  child.unref();
  writeFileSync(pidFile, String(child.pid));
  log({ event: "lanehost.spawned", laneHostPid: child.pid });
}

const sockPath = `${dir}/core.sock`;
if (existsSync(sockPath)) unlinkSync(sockPath);
let lane: Socket | null = null;
Bun.listen({
  unix: sockPath,
  socket: {
    open(s) {
      lane = s;
      log({ event: "lanehost.connected" });
    },
    data(_s, d) {
      for (const line of d.toString().split("\n").filter(Boolean)) log({ event: "from.lanehost", msg: JSON.parse(line) });
    },
    close() {
      log({ event: "lanehost.disconnected" });
      lane = null;
    },
  },
});

setInterval(() => {
  const f = `${dir}/cmd`;
  if (!existsSync(f) || !lane) return;
  const cmd = readFileSync(f, "utf8").trim();
  renameSync(f, `${dir}/cmd.done`); // consumed once
  if (!cmd) return;
  lane.write(cmd + "\n");
  log({ event: "to.lanehost", cmd });
}, 300);
process.on("SIGTERM", () => {
  log({ event: "core.sigterm" });
  process.exit(0);
});
