// Deleting a row or record that an armed timer, a held lease or a pending/claimed effect still refers
// to (by `<id>` or `<entity>:<id>`) is refused unless the same write set disarms, releases or
// supersedes them: a subject reference is not a fence, so the dependency would otherwise run on.
import { expect, test } from "bun:test";

import { recordTableSql } from "./schema.ts";
import { commitWrites, count, createTask, effect, fakeStore, fixtureRegistry, FX, query } from "./testing/fixture.ts";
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

// Round-2 review: the check runs on the transaction's final state, after the whole write set and
// every observer round, so dependents created or re-armed in the same transaction count too.
test.each<[string, Writes]>([
  ["arms a new timer on it", { timers: dependents("task_a").timers ?? [] }],
  ["acquires a lease on it", { leases: dependents("task_a").leases ?? [] }],
  ["enqueues an effect for it", { effects: dependents("task_a").effects ?? [] }],
])("a write set that deletes the task and %s is refused", async (_name, extra) => {
  const { store, path } = fakeStore();
  await commitWrites(store, createTask("task_a"));
  const outcome = await commitWrites(store, { ...removeTask, ...extra });
  expect(outcome).toMatchObject({ ok: false, error: { code: "conflict", details: { entity: "task", id: "task_a" } } });
  expect(query(path, "SELECT id FROM fixture_tasks")).toEqual([{ id: "task_a" }]);
  expect([count(path, "timers"), count(path, "leases"), count(path, "outbox")]).toEqual([0, 0, 0]);
});

test("disarming and then re-arming the task's timer in the deleting write set is refused", async () => {
  const { store, path } = fakeStore();
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, { timers: dependents("task_a").timers ?? [] });
  const outcome = await commitWrites(store, {
    ...removeTask,
    timers: [{ op: "disarm", id: "timer_x" }, ...(dependents("task_a").timers ?? [])],
  });
  expect(outcome).toMatchObject({ ok: false, error: { code: "conflict", details: { timers: ["timer_x"] } } });
  expect(query(path, "SELECT id FROM fixture_tasks")).toEqual([{ id: "task_a" }]);
});

test("an observer that arms a timer on a row the decision deletes aborts the commit, naming the observer", async () => {
  const fixture = fixtureRegistry();
  fixture.registry.registerTransitionObserver("reminder", (_ctx, t) =>
    t.to === null
      ? { timers: [{ op: "arm", id: "timer_r", kind: "fixture", subject: t.id, dueAt: 9_999_999_999_999 }] }
      : undefined,
  );
  const { store, path } = fakeStore(1, { fixture });
  await commitWrites(store, createTask("task_a"));
  const outcome = await commitWrites(store, removeTask);
  expect(outcome).toMatchObject({
    ok: false,
    error: { code: "observer_failed", details: { observer: "reminder", cause: "conflict" } },
  });
  expect([query(path, "SELECT id FROM fixture_tasks"), count(path, "timers")]).toEqual([[{ id: "task_a" }], 0]);
});

test("an observer that deletes a row while the decision arms a timer on it aborts the commit, naming the observer", async () => {
  const fixture = fixtureRegistry();
  fixture.registry.registerTransitionObserver("reaper", (ctx, t) =>
    t.id === "task_a" && t.to === "running"
      ? {
          changes: [
            {
              op: "delete",
              entity: "task",
              id: "task_b",
              expectedVersion: ctx.get("task", "task_b")?.version ?? 0,
              decider: "rule:o.reap",
            },
          ],
        }
      : undefined,
  );
  const { store, path } = fakeStore(1, { fixture });
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, createTask("task_b"));
  const outcome = await commitWrites(store, {
    changes: [{ op: "update", entity: "task", id: "task_a", expectedVersion: 1, state: "running", decider: "rule:t" }],
    timers: [{ op: "arm", id: "timer_b", kind: "fixture", subject: "task_b", dueAt: 9_999_999_999_999 }],
  });
  expect(outcome).toMatchObject({
    ok: false,
    error: { code: "observer_failed", details: { observer: "reaper", cause: "conflict" } },
  });
  expect(query(path, "SELECT id FROM fixture_tasks ORDER BY id")).toEqual([{ id: "task_a" }, { id: "task_b" }]);
});

test("a timer whose handler deletes its own subject fires: the firing clears the dependency", async () => {
  const fixture = fixtureRegistry();
  fixture.registry.registerTimerHandler("expiry", (ctx, timer) => ({
    changes: [
      {
        op: "delete",
        entity: "task",
        id: timer.subject,
        expectedVersion: ctx.get("task", timer.subject)?.version ?? 0,
        decider: "rule:test.expiry",
      },
    ],
  }));
  const { store, ports, path } = fakeStore(1, { fixture });
  await commitWrites(store, {
    ...createTask("task_a"),
    timers: [{ op: "arm", id: "timer_e", kind: "expiry", subject: "task_a", dueAt: ports.clock.wallMs() + 1_000 }],
  });
  ports.time.advance(1_000);
  await store.settled();
  expect(query(path, "SELECT id FROM fixture_tasks")).toEqual([]);
  expect(query(path, "SELECT armed, fired FROM timers WHERE id = 'timer_e'")).toEqual([{ armed: 0, fired: 1 }]);
});
