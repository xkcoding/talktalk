import { expect, test } from "bun:test";

import { systemPorts } from "../kernel/ports.ts";
import { Authenticator } from "./auth.ts";
import { harness } from "./testing/harness.ts";

test.each(["owner", "helper"] as const)(
  "real scheduler preserves %s expiry beyond the native timer range",
  async (endpoint) => {
    const h = harness("helper");
    const ports = systemPorts();
    const expiresAt = ports.clock.wallMs() + 2 ** 31 + 60_000;
    const row = { ...h.registration, expiresAt };
    const auth = new Authenticator(
      501,
      String(h.ownerHello.token),
      {
        read: () => Promise.resolve(row),
        watch: () => () => {},
      },
      ports,
      expiresAt,
    );
    let disconnected = false;
    const session = await auth.authenticate({
      endpoint,
      peer: { uid: 501, pid: 80, sandbox: "clear" },
      token: endpoint === "owner" ? h.ownerHello.token : h.laneHello.laneToken,
      laneId: row.laneId,
      hostPid: 80,
      disconnect: () => {
        disconnected = true;
      },
    });
    try {
      expect(session).toBeDefined();
      // Competing real deadlines: the short callback must precede a >24.8 day expiry.
      await new Promise<void>((resolve) => ports.scheduler.after(20, resolve));
      expect(disconnected).toBe(false);
      expect(await session?.valid()).toBe(true);
    } finally {
      session?.close();
      h.connection.close();
    }
  },
);
