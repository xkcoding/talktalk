import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { CORE_VERSION } from "../main.ts";
import { macPeerAPI } from "../transport/peer-native.ts";
import { compileCore, connect, Service } from "./service-fixture.ts";
import { writeSettings } from "./settings.ts";

test("compiled install, disconnect, fresh snapshot and atomic update", async () => {
  if (process.platform !== "darwin") {
    expect(() => macPeerAPI()).toThrow("unsupported_peer_check");
    return;
  }
  compileCore();
  const service = new Service();
  try {
    const gone = path.join(service.root, "removed-tools");
    fs.mkdirSync(gone);
    writeSettings(service.root, { path: [gone, "/usr/bin"], proxy: {} });
    fs.rmdirSync(gone);
    await service.install();
    const logs = fs.readFileSync(path.join(service.root, "Library/Logs/talktalk/core.log"), "utf8");
    expect(logs).toContain("skipped_path");
    expect(logs).toContain(gone);
    const first = await connect(service.root);
    expect(first.welcome.coreVersion).toBe(CORE_VERSION);
    const repaired = service.crash();
    await first.client.closed;
    await repaired;
    const second = await connect(service.root);
    expect(second.welcome.bootId).not.toBe(first.welcome.bootId);
    expect(second.snapshot.seq).toBeGreaterThan(first.snapshot.seq);
    await service.update();
    await second.client.closed;
    const third = await connect(service.root);
    expect(third.welcome.coreVersion).toBe("0.3.0");
    expect(third.snapshot.seq).toBeGreaterThan(second.snapshot.seq);
    await service.stop();
    await third.client.closed;
  } finally {
    await service.close();
  }
}, 30000);
