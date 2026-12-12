import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

import { nativeListener } from "./listener-native.ts";
import { macPeerAPI } from "./peer-native.ts";

// A separate native process exercises the actual Bun runtime. The parent retains all
// isolation guards and supplies the scrubbed environment and a checkout-local root.
const probe = new URL("./testing/native.ts", import.meta.url).pathname;

test.each([
  "tt-progress",
  "oversized",
  "startup-race",
  "public-options",
  "server",
  "cleanup",
  "unsupported",
  "admission",
  "rejected-peer",
  "inet",
  "stale",
  "revocation",
  "pressure",
])(
  "INV-TRANSPORT-001 native Unix %s platform contract",
  async (scenario) => {
    // Ubuntu CI checks refusal, not macOS acceptance; no UID-only or TCP fallback.
    if (process.platform !== "darwin") {
      if (scenario === "server") expect(() => macPeerAPI()).toThrow("unsupported_peer_check");
      else
        expect(() =>
          nativeListener(
            "unused",
            () => {},
            () => {},
          ),
        ).toThrow("unsupported_listener");
      return;
    }
    const root = mkdtempSync(path.join(process.cwd(), ".transport-"));
    chmodSync(root, 0o700);
    const child = Bun.spawn({
      cmd: [process.execPath, probe, root, scenario],
      env: { ...process.env },
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
      expect(stdout.trim()).toBe("native-check: PASS");
    } finally {
      child.kill();
      await child.exited;
      rmSync(root, { recursive: true, force: true });
    }
  },
  30_000,
);
