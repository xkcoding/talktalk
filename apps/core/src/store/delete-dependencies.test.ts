// Deleting a row or record that an armed timer, a held lease or a pending/claimed effect still refers
// to (by `<id>` or `<entity>:<id>`) is refused unless the same write set disarms, releases or
// supersedes them: a subject reference is not a fence, so the dependency would otherwise run on.
import { expect, test } from "bun:test";

import { recordTableSql } from "./schema.ts";
import { commitWrites, createTask, effect, fakeStore, fixtureRegistry, FX, query } from "./testing/fixture.ts";
import type { Writes } from "./types.ts";

const dependents = (id: string): Writes => ({
  timers: [{ op: "arm", id: "timer_x", kind: "fixture", subject: id, dueAt: 9_999_999_999_999 }],
  leases: [{ op: "acquire", name: `task:${id}`, holder: "worker", ttlMs: 60_000 }],
  effects: [{ ...effect(FX.once, "send-x", { serialKey: `attempt:${id}` }), subject: id }],
});
const removeTask: Writes = {
  changes: [{ op: "delete", entity: "task", id: "task_a", expectedVersion: 1, decider: "rule:test.delete" }],
};

test("deleting a task with an armed timer, a held lease and a pending effect is refused", async () => {
  const { store, path } = fakeStore();
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, dependents("task_a"));
  const outcome = await commitWrites(store, removeTask);
  expect(outcome).toMatchObject({
    ok: false,
    error: {
      code: "conflict",
      details: {
        entity: "task",
        id: "task_a",
        timers: ["timer_x"],
        leases: ["task:task_a"],
        effects: [expect.any(String)],
      },
    },
  });
  expect(query(path, "SELECT id FROM fixture_tasks")).toEqual([{ id: "task_a" }]);
});

test("the same write set may delete the task after disarming, releasing and superseding its dependents", async () => {
  const { store, path } = fakeStore();
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, dependents("task_a"));
  const outcome = await commitWrites(store, {
    ...removeTask,
    timers: [{ op: "disarm", id: "timer_x" }],
    leases: [{ op: "release", name: "task:task_a", epoch: 1 }],
    supersede: [{ serialKey: "attempt:task_a", reason: "cancelled", decider: "rule:test.delete" }],
  });
  expect(outcome.ok).toBe(true);
  expect(query(path, "SELECT id FROM fixture_tasks")).toEqual([]);
  expect(query(path, "SELECT status FROM outbox")).toEqual([{ status: "superseded" }]);
});

test("a record with an armed timer on `<kind>:<id>` cannot be deleted either", async () => {
  const fixture = fixtureRegistry();
  fixture.registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
  fixture.registry.registerRecordKind({ kind: "attention.item", table: "attention_items" });
  const { store } = fakeStore(1, { fixture });
  await commitWrites(store, {
    records: [{ op: "insert", kind: "attention.item", id: "item_a", decider: "rule:t" }],
    timers: [{ op: "arm", id: "expiry", kind: "fixture", subject: "attention.item:item_a", dueAt: 9_999_999_999_999 }],
  });
  const outcome = await commitWrites(store, {
    records: [{ op: "delete", kind: "attention.item", id: "item_a", expectedVersion: 1, decider: "rule:t" }],
  });
  expect(outcome).toMatchObject({ ok: false, error: { code: "conflict", details: { timers: ["expiry"] } } });
});
