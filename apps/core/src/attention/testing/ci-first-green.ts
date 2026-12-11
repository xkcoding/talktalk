// Explicit dependency acceptance command; not a passing substitute or a quarantined unit test.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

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
  // Use the repository's test preload rather than importing testkit into a non-test module.
  const result = Bun.spawnSync(
    [
      "bun",
      "test",
      fileURLToPath(new URL("../field-observer.test.ts", import.meta.url)),
      "--test-name-pattern=store-field-update-acceptance",
    ],
    {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: { ...process.env, TT_ATTENTION_FIELD_ACCEPTANCE: "1" },
    },
  );
  process.exit(result.exitCode);
}
