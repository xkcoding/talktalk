// Compiled solely by the owner contract. Only this executable's own
// temporary app directory is used, even under launchd's real HOME.
import { dlopen } from "bun:ffi";
import fs from "node:fs";
import path from "node:path";

import { systemPorts } from "../kernel/ports.ts";
import { hashToken, processStart, writeLaneRecord } from "../lanes/records.ts";
import type { CoreModule } from "./module.ts";
import { serve } from "./serve.ts";

export const probeEntry = import.meta.path;

async function main() {
  const root = path.resolve(path.dirname(process.execPath), "../..");
  if (!fs.existsSync(path.join(root, "contract.marker"))) throw new Error("missing_fixture");
  const ports = systemPorts();
  if (process.argv[2] === "--version") {
    console.log(JSON.stringify({ coreVersion: "0.1.0", protocolMajor: 1 }));
    return;
  }
  if (process.argv[2] === "stand-in") {
    const ffi = dlopen("/usr/lib/libSystem.B.dylib", { getsid: { args: ["i32"], returns: "i32" } });
    const detached = ffi.symbols.getsid(0) === process.pid;
    ffi.close();
    const valid = process.env["PATH"] === root + ":/usr/bin" && process.env["HTTP_PROXY"] === "http://localhost:9876";
    fs.writeFileSync(path.join(root, "child.tmp"), JSON.stringify({ detached, valid, pid: process.pid }));
    fs.renameSync(path.join(root, "child.tmp"), path.join(root, "child.json"));
    ports.scheduler.after(900_000, () => process.exit(1));
    return;
  }
  if (process.argv[2] !== "serve") throw new Error("usage");
  const marker = path.join(root, "child.json");
  const module: CoreModule = {
    name: "launchd-probe",
    register(context) {
      if (fs.existsSync(marker)) return;
      const child = Bun.spawn([process.execPath, "stand-in"], {
        env: context.childEnv(),
        detached: true,
        stdio: ["ignore", "ignore", "ignore"],
      });
      try {
        const laneId = ports.ids.id("lane");
        const start = processStart(child.pid);
        if (!start) throw new Error("missing_standin");
        writeLaneRecord(root, {
          laneId,
          hostPid: child.pid,
          hostStart: start,
          agentRealPath: null,
          tokenHash: hashToken(laneId),
        });
        child.unref();
      } catch (error) {
        child.kill();
        throw error;
      }
    },
  };
  const status = await serve(root, () => ({ modules: [module] }), "0.1.0", root);
  if (status !== 0) process.exit(status);
  const minimal =
    (process.env["PATH"]?.split(":") ?? []).every((dir) => ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].includes(dir)) &&
    ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].every((key) => !process.env[key]);
  fs.writeFileSync(path.join(root, "boot.tmp"), JSON.stringify({ pid: process.pid, minimal }));
  fs.renameSync(path.join(root, "boot.tmp"), path.join(root, "boot.json"));
}
if (import.meta.main) await main();
