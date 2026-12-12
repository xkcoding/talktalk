import { expect, test } from "bun:test";

import { verifyFirstGreen } from "./testing/ci-first-green.ts";
import { enter, move, observedFixture, originFields } from "./testing/observed.ts";

test("INV-NOTIFY-001: CI first green while awaiting_merge notifies once through the real store", verifyFirstGreen);

test("INV-NOTIFY-003: CI first green waits through unrelated fields and FieldPatch removal", async () => {
  const store = observedFixture().open();
  try {
    await enter(store, "task", "task_fields", "awaiting_merge", {
      ...originFields(store),
      pr: { number: 1, ci: "pending" },
    });
    for (const fields of [{ title: "Updated title" }, { pr: undefined }]) {
      expect((await move(store, "task", "task_fields", "awaiting_merge", undefined, fields)).ok).toBe(true);
      expect(store.snapshot(["notification_candidates"]).records).toHaveLength(0);
    }
    expect(Object.hasOwn(store.snapshot(["tasks"]).rows[0]?.fields ?? {}, "pr")).toBe(false);
    expect(
      (await move(store, "task", "task_fields", "awaiting_merge", undefined, { pr: { number: 1, ci: "green" } })).ok,
    ).toBe(true);
    expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
    // No old value is needed: remove and re-add green while preserving (entity,id,state,since).
    await move(store, "task", "task_fields", "awaiting_merge", undefined, { pr: undefined });
    await move(store, "task", "task_fields", "awaiting_merge", undefined, { pr: { number: 1, ci: "green" } });
    expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
    expect(store.snapshot(["attention"]).records).toHaveLength(1);
  } finally {
    store.close();
  }
});
