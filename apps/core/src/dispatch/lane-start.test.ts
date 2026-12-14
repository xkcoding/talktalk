import { test, expect } from "bun:test";

import { safeEnvName } from "../secrets/entitlement.ts";
import { injectionScan } from "./injection-scan.ts";
test("INV-DISPATCH-011 npm configuration variables remain forbidden", () => {
  for (const name of ["NPM_CONFIG_USERCONFIG", "NPM_TOKEN_EXTRA", "npm_config_proxy"])
    expect(safeEnvName(name)).toBe(false);
  expect(safeEnvName("NPM_TOKEN")).toBe(true);
});
test.each([true, false])(
  "INV-DISPATCH-011 in-memory handoff and persistence scan, readable=%j",
  async (readable) => {
    const observed = new Set<string>();
    expect(await injectionScan(readable, observed)).toBe(0);
    if (readable) expect([...observed].toSorted()).toEqual(["core log", "evidence", "gh absent", "verification env"]);
  },
  30000,
);
