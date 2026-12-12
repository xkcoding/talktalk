import { expect, test } from "bun:test";

import { automaticUpdates, plistWrites } from "./rust-fixture.ts";

// The protocol registry indexes Bun titles. Run the corresponding native
// assertions on the supported platform, including their fake launchctl.
if (process.platform === "darwin") {
  test("INV-DAEMON-001 update and start never rewrite an unchanged plist", () => expect(plistWrites()).toBe(0));
  test("INV-DAEMON-005 an automatic restart cannot repeat after a failed attempt", () =>
    expect(automaticUpdates()).toBe(1));
}
