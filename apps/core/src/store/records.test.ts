import { expect, test } from "bun:test";

import { Registry } from "./registry.ts";
import { recordTableSql } from "./schema.ts";
import { commitWrites, count, fakeStore, fixtureRegistry, type Fixture } from "./testing/fixture.ts";
import type { ChangeEvent, RecordOp, Writes } from "./types.ts";

const SECRET = "canary-value-for-record-filter";
const ITEM = "attention.item";
const HELPER = "transport.helper";

function recordFixture(): Fixture {
  const fixture = fixtureRegistry();
  const { registry } = fixture;
  registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
  registry.registerMigrations("transport", [{ version: 1, sql: recordTableSql("transport_helpers") }]);
  registry.registerRecordKind({ kind: ITEM, table: "attention_items", topic: "attention" });
  registry.registerRecordKind({ kind: HELPER, table: "transport_helpers" });
  registry.registerPersistFilter((value) => value.includes(SECRET));
  return fixture;
}

const insert = (id: string, fields = {}, kind = ITEM): RecordOp => ({
  op: "insert",
  kind,
  id,
  fields,
  decider: "rule:test.record",
});
const records = (...ops: RecordOp[]): Writes => ({ records: ops });

test("a record and a state change commit together, are audited, and the record is published on its topic", async () => {
  let fail = false;
  const { store, path } = fakeStore(1, {
    fixture: recordFixture(),
    hooks: {
      beforeCommit: () => {
        if (!fail) return;
        fail = false;
        throw new Error("fault before COMMIT");
      },
    },
  });
  const events: ChangeEvent[] = [];
  store.subscribe(["attention"], (event) => events.push(event));
  const writes: Writes = {
    changes: [{ op: "insert", entity: "task", id: "task_a", state: "queued", decider: "rule:test.create" }],
    records: [insert("item_a", { kind: "blocked" })],
  };
  fail = true;
  expect((await commitWrites(store, writes)).ok).toBe(false);
  expect([count(path, "fixture_tasks"), count(path, "attention_items"), count(path, "audit")]).toEqual([0, 0, 0]);
  store.leaveReadOnly("owner");
  expect((await commitWrites(store, writes)).ok).toBe(true);
  expect(events).toEqual([
    {
      kind: "record",
      seq: 2,
      topic: "attention",
      op: "insert",
      record: { kind: ITEM, id: "item_a", version: 1, asOf: expect.any(String), fields: { kind: "blocked" } },
    },
  ]);
  expect(store.auditTrail(ITEM, "item_a")).toMatchObject([
    { seq: 2, decider: "rule:test.record", refs: { op: "insert", version: 1 } },
  ]);
  expect(store.snapshot(["attention"]).records.map((record) => record.id)).toEqual(["item_a"]);
});

test("record updates merge fields under version CAS; deletes leave a tombstone and the snapshot", async () => {
  const { store } = fakeStore(1, { fixture: recordFixture() });
  await commitWrites(store, records(insert("item_a", { a: 1 })));
  const update = (expectedVersion: number): RecordOp => ({
    op: "update",
    kind: ITEM,
    id: "item_a",
    expectedVersion,
    fields: { b: 2 },
    decider: "rule:test.record",
  });
  expect((await commitWrites(store, records(update(1)))).ok).toBe(true);
  const stale = await commitWrites(store, records(update(1)));
  expect(stale).toMatchObject({ ok: false, error: { code: "stale_version" }, receipt: { seq: 2 } });
  const events: ChangeEvent[] = [];
  store.subscribe(["attention"], (event) => events.push(event));
  const removed = await commitWrites(
    store,
    records({ op: "delete", kind: ITEM, id: "item_a", expectedVersion: 2, decider: "rule:t" }),
  );
  expect(removed.ok).toBe(true);
  expect(events).toEqual([{ kind: "deleted", seq: 3, topic: "attention", entity: ITEM, id: "item_a", version: 2 }]);
  expect(store.snapshot(["attention"]).records).toEqual([]);
});

test("ctx.record and ctx.records read records inside the transaction", async () => {
  const { store } = fakeStore(1, { fixture: recordFixture() });
  await commitWrites(store, records(insert("item_a", { n: 1 }), insert("item_b", { n: 2 })));
  const seen = await store.commit(
    { commandId: store.ports.ids.id("cmd"), name: "test.read", args: {}, actor: "owner" },
    (ctx) => ({ result: [ctx.record(ITEM, "item_a")?.fields["n"] ?? null, ctx.records(ITEM).length] }),
  );
  expect(seen).toMatchObject({ ok: true, value: [1, 2] });
});

test("INV-CRED-001: a secret in a record's fields refuses the whole commit and names the field path only", async () => {
  const { store, path } = fakeStore(1, { fixture: recordFixture() });
  const outcome = await commitWrites(store, records(insert("item_a", { note: `key ${SECRET}` })));
  expect(outcome).toMatchObject({
    ok: false,
    error: { code: "secret_in_payload", details: { field: "records[0].fields.note" } },
  });
  expect(JSON.stringify(outcome)).not.toContain(SECRET);
  expect(count(path, "attention_items")).toBe(0);
});

test("INV-CRED-001: store.transact() writes get the same record validation and persist filters as commit()", async () => {
  const { store, path } = fakeStore(1, { fixture: recordFixture() });
  const events: ChangeEvent[] = [];
  store.subscribe(["attention"], (event) => events.push(event));
  const secret = store.transact("test.internal", "code:test", () => ({
    value: null,
    writes: records(insert("item_a", { note: `key ${SECRET}` })),
  }));
  expect(secret).rejects.toMatchObject({ code: "secret_in_payload", details: { field: "records[0].fields.note" } });
  await secret.catch(() => undefined);
  const twice = store.transact("test.internal", "code:test", () => ({
    value: null,
    writes: records(insert("item_b"), insert("item_b")),
  }));
  expect(twice).rejects.toMatchObject({ code: "handler_failed" });
  await twice.catch(() => undefined);
  // Only validation refuses this one: SQL would store `asOf` inside the fields JSON without complaint.
  const reserved = store.transact("test.internal", "code:test", () => ({
    value: null,
    writes: records(insert("item_c", { asOf: "2026-01-01T00:00:00.000Z" })),
  }));
  expect(reserved).rejects.toMatchObject({ code: "handler_failed", message: expect.stringMatching(/reserved/) });
  await reserved.catch(() => undefined);
  expect([count(path, "attention_items"), events.length, store.health]).toEqual([0, 0, "ok"]);
});

test("a record kind without a topic never reaches a subscriber or a snapshot", async () => {
  const { store, path } = fakeStore(1, { fixture: recordFixture() });
  const events: ChangeEvent[] = [];
  for (const topic of ["attention", "tasks", "outbox", HELPER, "transport"])
    store.subscribe([topic], (e) => events.push(e));
  expect((await commitWrites(store, records(insert("helper_a", { verifier: "v" }, HELPER)))).ok).toBe(true);
  expect(count(path, "transport_helpers")).toBe(1);
  expect(events).toEqual([]);
  expect(store.snapshot(["attention", "transport", HELPER]).records).toEqual([]);
});

test("a (kind, id) changes at most once per decision; a protocol entity is not a record kind", async () => {
  const { store } = fakeStore(1, { fixture: recordFixture() });
  const twice = await commitWrites(store, records(insert("item_a"), insert("item_a")));
  expect(twice.ok ? undefined : twice.error.code).toBe("handler_failed");
  const asKind = await commitWrites(store, records(insert("x", {}, "task")));
  expect(asKind.ok ? undefined : asKind.error.code).toBe("unknown_entity");
});

test.each([
  ["a protocol entity name", "task", /namespace/],
  ["a name without a namespace", "attention_item", /namespace/],
  ["an unregistered namespace", "other.item", /migration namespace "other"/],
  ["the store namespace", "store.item", /migration namespace "store"/],
])("registering %s as a record kind throws", (_name, kind, message) => {
  const registry = new Registry();
  registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
  expect(() => registry.registerRecordKind({ kind, table: "attention_items" })).toThrow(message);
});
