import { test, expect } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { compileCore, shortRoot, launch } from "./service-fixture.ts";

if (process.platform === "darwin")
  test("identical unsafe startup failures stop after three and recovery clears the banner", async () => {
    const program = compileCore();
    const root = shortRoot();
    const file = path.join(root, "Library/Logs/talktalk/last-failure.json");
    const run = () =>
      Bun.spawnSync([program, "serve"], { env: { HOME: root, TALKTALK_CONTROL_DIR: root }, stderr: "ignore" }).exitCode;
    try {
      fs.chmodSync(root, 0o755);
      expect([run(), run(), run()]).toEqual([1, 1, 0]);
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ code: "unsafe_directory", count: 3 });
      fs.chmodSync(root, 0o700);
      fs.mkdirSync(path.join(root, "run"), { mode: 0o700 });
      const lock = path.join(root, "run/core.lock");
      fs.writeFileSync(lock, "", { mode: 0o644 });
      fs.chmodSync(lock, 0o644);
      expect(run()).toBe(1);
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ code: "unsafe_lock", count: 1 });
      fs.chmodSync(lock, 0o600);
      const core = launch(root, program);
      try {
        await core.ready;
        expect(fs.existsSync(file)).toBe(false);
      } finally {
        core.child.kill("SIGTERM");
        await core.child.exited;
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
