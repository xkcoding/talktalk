import { expect, test } from "bun:test";

import { forEachSeed } from "../kernel/interleave.ts";
import { runCrashSeed } from "./testing/crash-model.ts";
import { metrics } from "./testing/metrics.ts";

test("INV-OUTBOX-002: 1,000 seeded crash-and-restart runs: no once re-execution, no lost pending, crashed once rows end unknown or resolved", async () => {
  const report = await metrics.crashModel();
  console.log(`crash model: ${JSON.stringify(report)}`);
  expect(report).toMatchObject({
    runs: 1_000,
    onceReexecutions: 0,
    lostPending: 0,
    unresolvedCrashedOnce: 0,
    serialOverlaps: 0,
    staleInFlight: 0,
  });
  // The model must actually reach the interesting states, or the zeros above prove nothing.
  expect(report.crashedInFlightOnce).toBeGreaterThan(20);
  expect(report.executions).toBeGreaterThan(report.runs);
  expect(report.deadlines).toBeGreaterThan(20);
  expect(report.fencedStaleClaims).toBeGreaterThan(20);
}, 120_000);

test("a failing seed is reported with its replay seed", async () => {
  let failure: unknown;
  try {
    await forEachSeed([3], async (seed) => {
      const run = await runCrashSeed(seed);
      if (run.effects >= 0) throw new Error("planted failure");
    });
  } catch (error) {
    failure = error;
  }
  expect(String(failure)).toContain("TT_SEED=3");
});
