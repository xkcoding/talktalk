// Explicit dependency acceptance command; not a passing substitute or a quarantined unit test.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";

import { installIsolation } from "../../../../../packages/testkit/src/isolation/install.ts";
import { enter, move, observedFixture, originFields } from "./observed.ts";
export async function verifyFirstGreen(update: typeof move = move): Promise<void> {
  const store = observedFixture().open();
  try {
    assert.equal(
      (
        await enter(store, "task", "task_merge", "awaiting_merge", {
          ...originFields(store),
          pr: { number: 1, ci: "pending" },
        })
      ).ok,
      true,
    );
    assert.equal(store.snapshot(["notification_candidates"]).records.length, 0);
    assert.equal(
      (await update(store, "task", "task_merge", "awaiting_merge", undefined, { pr: { number: 1, ci: "green" } })).ok,
      true,
    );
    assert.equal(
      store.snapshot(["notification_candidates"]).records.length,
      1,
      "CI first green must create one candidate in its commit",
    );
    await update(store, "task", "task_merge", "awaiting_merge", undefined, { pr: { number: 1, ci: "green" } });
    assert.equal(store.snapshot(["notification_candidates"]).records.length, 1);
  } finally {
    store.close();
  }
}
if (import.meta.main) {
  const isolation = installIsolation();
  try {
    await verifyFirstGreen();
  } finally {
    assert.equal(isolation.log.read().length, 0);
    rmSync(isolation.root, { recursive: true, force: true });
  }
}
