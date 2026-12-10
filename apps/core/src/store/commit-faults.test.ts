import { expect, test } from "bun:test";

import { fakePorts } from "../kernel/fakes.ts";
import { runCrashPlan } from "./testing/crash-child.ts";
import { crashPoints, planFor, targetRows } from "./testing/faults.ts";
import { metrics } from "./testing/metrics.ts";

test("the target command has a fault point after every statement and before COMMIT", async () => {
  // receipt, update a, audit a, update b, audit b, outbox 1, outbox 2, then COMMIT
  expect(await crashPoints()).toEqual([1, 2, 3, 4, 5, 6, 7, "commit"]);
});

test("without a fault the target command's rows are all found (the detector sees a commit)", async () => {
  const plan = planFor("commit");
  await runCrashPlan(plan, () => undefined, fakePorts());
  // receipt + 2 audit rows + 2 outbox rows + 2 changed tasks
  expect(targetRows(plan)).toBe(7);
});

test("INV-STORE-001: a fault injected after each statement leaves no partial commit", async () => {
  expect(await metrics.faultsInProcess()).toEqual({ points: 8, partialCommits: 0, notKilled: 0 });
}, 60_000);

test("INV-STORE-001: a real SIGKILL after each statement leaves no partial commit on reopen", async () => {
  expect(await metrics.faultsSigkill()).toEqual({ points: 8, partialCommits: 0, notKilled: 0 });
}, 60_000);
