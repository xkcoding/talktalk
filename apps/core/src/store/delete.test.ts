import { expect, test } from "bun:test";

import { recordTableSql } from "./schema.ts";
import { commitWrites, createTask, fakeStore, fixtureRegistry } from "./testing/fixture.ts";
import type { ChangeEvent, Writes } from "./types.ts";

const remove = (id: string, expectedVersion: number): Writes => ({
  changes: [{ op: "delete", entity: "task", id, expectedVersion, decider: "rule:test.remove" }],
});

const SHAPES = {
  row: {
    insert: createTask("task_a"),
    del: (expectedVersion: number) => remove("task_a", expectedVersion),
  },
  record: {
    insert: { records: [{ op: "insert", kind: "attention.item", id: "task_a", decider: "rule:t" }] } satisfies Writes,
    del: (expectedVersion: number): Writes => ({
      records: [{ op: "delete", kind: "attention.item", id: "task_a", expectedVersion, decider: "rule:t" }],
    }),
  },
} as const;

test.each(["row", "record"] as const)(
  "a re-inserted %s continues the version of its deleted incarnation; a stale delete from before fails",
  async (shape) => {
    const fixture = fixtureRegistry();
    fixture.registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
    fixture.registry.registerRecordKind({ kind: "attention.item", table: "attention_items", topic: "attention" });
    const { store } = fakeStore(1, { fixture });
    const { insert, del } = SHAPES[shape];
    const version = () => {
      const snapshot = store.snapshot(["tasks", "attention"]);
      return (shape === "row" ? snapshot.rows : snapshot.records)[0]?.version;
    };
    await commitWrites(store, insert);
    await commitWrites(store, del(1));
    await commitWrites(store, insert);
    expect(version()).toBe(2);
    const stale = await commitWrites(store, del(1));
    expect(stale.ok ? undefined : stale.error.code).toBe("stale_version");
    expect(version()).toBe(2);
  },
);
const start = (id: string, expectedVersion: number): Writes => ({
  changes: [{ op: "update", entity: "task", id, expectedVersion, state: "running", decider: "rule:test.start" }],
});

test("a deleted row leaves the snapshot and the stream carries a tombstone with its last version", async () => {
  const { store } = fakeStore();
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, start("task_a", 1));
  const events: ChangeEvent[] = [];
  store.subscribe(["tasks"], (event) => events.push(event));
  const before = store.snapshot(["tasks"]).seq;
  expect((await commitWrites(store, remove("task_a", 2))).ok).toBe(true);
  expect(events).toEqual([
    { kind: "deleted", seq: before + 1, topic: "tasks", entity: "task", id: "task_a", version: 2 },
  ]);
  expect(store.snapshot(["tasks"]).rows).toEqual([]);
});

test("row events carry their op", async () => {
  const { store } = fakeStore();
  const ops: string[] = [];
  store.subscribe(["tasks"], (event) => event.kind === "row" && ops.push(`${event.op}@${event.row.version}`));
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, start("task_a", 1));
  expect(ops).toEqual(["insert@1", "update@2"]);
});

test.each([
  ["a stale version", 1, "stale_version"],
  ["a missing row", 1, "not_found"],
] as const)("a delete with %s is refused, receipted, and changes nothing", async (name, version, code) => {
  const { store } = fakeStore();
  if (name === "a stale version") {
    await commitWrites(store, createTask("task_a"));
    await commitWrites(store, start("task_a", 1));
  }
  const outcome = await commitWrites(store, remove("task_a", version));
  expect(outcome.ok ? undefined : outcome.error.code).toBe(code);
  expect(store.snapshot(["tasks"]).rows.map((row) => row.version)).toEqual(name === "a stale version" ? [2] : []);
});

test("a delete is audited from the last state to null with its version", async () => {
  const { store } = fakeStore();
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, start("task_a", 1));
  await commitWrites(store, remove("task_a", 2));
  expect(store.auditTrail("task", "task_a").at(-1)).toMatchObject({
    from: "running",
    to: null,
    decider: "rule:test.remove",
    refs: { op: "delete", version: 2 },
  });
});
