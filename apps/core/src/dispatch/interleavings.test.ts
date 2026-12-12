import { test, expect } from "bun:test";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";

import { RecordingWritePort } from "../../../../packages/testkit/src/agents/ports.ts";
import { interleave } from "./send-campaign.ts";

const stores = () => readdirSync(tmpdir()).filter((name) => name.startsWith("store-")).length;
test("INV-DISPATCH-003 seeded interleavings fence every admitted send", async () => {
  const before = stores();
  const { runs, writes, retries, violations, superseded, blocked, fenced } = await interleave(
    () => new RecordingWritePort(),
  );
  console.info("interleavings", { runs, writes, retries, violations, superseded, blocked, fenced });
  expect(stores()).toBe(before);
  expect(violations).toBe(0);
  if (runs >= 5000) {
    expect(superseded).toBeGreaterThan(0);
    expect(blocked).toBeGreaterThan(0);
    expect(fenced).toBeGreaterThan(0);
    expect(writes).toBeGreaterThan(0);
    expect(retries).toBeGreaterThan(0);
  }
}, 1_800_000);
