import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { endpointPath } from "./bind.ts";
import { nativeListener } from "./listener-native.ts";
import { macPeerAPI } from "./peer-native.ts";

// A separate native process exercises the actual Bun runtime. The parent retains all
// isolation guards and supplies the scrubbed environment and a short socket root.
const probe = new URL("./testing/native.ts", import.meta.url).pathname;

const fits = (root: string): boolean => {
  try {
    return endpointPath(root, "helper").length > 0; // the longer of the two socket names
  } catch {
    return false;
  }
};

// Socket paths must stay under macOS's 104-byte sun_path whatever the checkout depth (lane
// worktrees are deep). Use the requested base exclusively when provided, otherwise
// prefer the isolated temp directory. Binding rejects symlinked ancestors.
function socketRoot(): string {
  const override = process.env["TT_TEST_SOCKET_ROOT"];
  const prefix = ".transport-";
  const bases = override ? [realpathSync(override)] : [realpathSync(tmpdir()), realpathSync("/private/tmp")];
  const base = bases.find((dir) => fits(path.join(dir, prefix + "XXXXXX")));
  if (base === undefined) {
    throw new Error(`no socket root keeps <root>/run/lanes.sock under 104 bytes; tried ${bases.join(", ")}`);
  }
  return mkdtempSync(path.join(base, prefix));
}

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
    const root = socketRoot();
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
