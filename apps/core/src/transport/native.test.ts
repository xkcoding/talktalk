import { expect, test } from "bun:test";

import { nativeListener } from "./listener-native.ts";
import { macPeerAPI } from "./peer-native.ts";
import { nativeProbe } from "./testing/probe.ts";
import { withSocketRoot } from "./testing/socket-root.ts";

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
    await withSocketRoot(async (root) => {
      const { exit, stdout, stderr } = await nativeProbe(root, scenario);
      expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
      expect(stdout).toBe("native-check: PASS");
    });
  },
  30_000,
);
