import { test, expect } from "bun:test";

import { realLaunchd } from "./launchd-contract.ts";

if (process.env["TT_REAL_LAUNCHD"] === "1") {
  test("INV-DAEMON-004 real launchd crash, stop, update and uninstall", realLaunchd, 900000);
} else {
  test("real launchd refuses to run without explicit owner opt-in", async () => {
    const refusal = await realLaunchd().catch((error: unknown) => error);
    expect(refusal).toMatchObject({ message: "owner_opt_in_required" });
  });
}
