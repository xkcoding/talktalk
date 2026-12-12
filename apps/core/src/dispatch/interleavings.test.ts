import { test, expect } from "bun:test";

import { RecordingWritePort } from "../../../../packages/testkit/src/agents/ports.ts";
import { interleave } from "./send-campaign.ts";

test("INV-DISPATCH-003 seeded interleavings fence every admitted send", async () => {
  const { runs, writes, retries, violations, superseded, blocked, fenced } = await interleave(
    () => new RecordingWritePort(),
  );
  console.info("interleavings", { runs, writes, retries, violations, superseded, blocked, fenced });
  expect(violations).toBe(0);
  if (runs >= 5000) {
    expect(superseded).toBeGreaterThan(0);
    expect(blocked).toBeGreaterThan(0);
    expect(fenced).toBeGreaterThan(0);
    expect(writes).toBeGreaterThan(0);
    expect(retries).toBeGreaterThan(0);
  }
}, 1_800_000);
