import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";

import { createServer, type ServerOptions } from "../internal-server.ts";

export async function startupRace(base: Omit<ServerOptions, "endpoint">): Promise<void> {
  let failures = 0;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    let foreign: net.Socket | undefined;
    let foreignClosed = Promise.resolve();
    let calls = 0;
    const serve = createServer(() => {
      calls += 1;
      if (calls === 1) {
        // Connect while the real self-probe is being inspected. This peer fails inspection.
        foreign = net.connect(path.join(base.root, "run", "core.sock"));
        foreign.on("error", () => {});
        foreignClosed = new Promise<void>((resolve) => foreign?.once("close", resolve));
        foreign.on("connect", () => foreign?.write("foreign\n"));
        return { uid: base.uid, pid: process.pid, sandbox: "clear" };
      }
      return undefined;
    });
    let endpoint: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      endpoint = await serve({ ...base, endpoint: "owner" });
    } catch {
      failures += 1;
    } finally {
      foreign?.destroy();
      await foreignClosed;
      endpoint?.close();
    }
  }
  assert.equal(failures, 0, "foreign connections must not overwrite the startup probe result");
}
