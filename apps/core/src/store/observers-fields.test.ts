// Change store-observer-field-updates: observers also see state-row updates that change only fields,
// with the changed top-level keys in `fieldsChanged`; updates that change nothing call no observer.
import { expect, test } from "bun:test";

import { parseJsonObject } from "./record.ts";
import type { Transition, TransitionObserver } from "./registry.ts";
import { recordTableSql } from "./schema.ts";
import { commitWrites, count, fakeStore, fixtureRegistry, query } from "./testing/fixture.ts";
import { changedFields } from "./transitions.ts";
import type { ChangeEvent, JsonObject, JsonValue, Writes } from "./types.ts";

const ITEM = "attention.item";

function observed(observers: [string, TransitionObserver][]) {
  const fixture = fixtureRegistry();
  fixture.registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
  fixture.registry.registerRecordKind({ kind: ITEM, table: "attention_items", topic: "attention" });
  for (const [name, observer] of observers) fixture.registry.registerTransitionObserver(name, observer);
  return fakeStore(1, { fixture });
}

function logged(): { seen: Transition[]; log: TransitionObserver } {
  const seen: Transition[] = [];
  return { seen, log: (_ctx, t) => void seen.push(t) };
}

const insert = (id: string, state: string, fields: JsonObject): Writes => ({
  changes: [{ op: "insert", entity: "task", id, state, fields, decider: "rule:test.create" }],
});

const update = (
  id: string,
  expectedVersion: number,
  patch: { state?: string; reason?: string | null; fields?: { readonly [key: string]: JsonValue | undefined } },
): Writes => ({
  changes: [
    { op: "update" as const, entity: "task" as const, id, expectedVersion, ...patch, decider: "rule:test.update" },
  ],
});

const summary = (t: Transition) => [t.id, t.from, t.fromReason, t.to, t.reason, t.version, t.fieldsChanged];

/** C10's shape: a candidate when the PR observation changes while the task stays in awaiting_merge. */
const ciGreen: TransitionObserver = (ctx, t) => {
  if (t.from !== "awaiting_merge" || t.to !== "awaiting_merge" || !t.fieldsChanged.includes("pr")) return undefined;
  const pr = ctx.get("task", t.id)?.fields["pr"];
  return JSON.stringify(pr) === JSON.stringify({ ci: "green" })
    ? { records: [{ op: "insert", kind: ITEM, id: `ci:${t.id}`, fields: { v: t.version }, decider: "rule:o.ci" }] }
    : undefined;
};

test("a field-only update fires once with the changed keys, and its observer writes commit with it", async () => {
  const { seen, log } = logged();
  const { store, path } = observed([
    ["log", log],
    ["ci", ciGreen],
  ]);
  await commitWrites(store, insert("task_a", "awaiting_merge", { generation: 1, pr: { ci: "pending" } }));
  const outcome = await commitWrites(store, update("task_a", 1, { fields: { pr: { ci: "green" } } }));
  expect(outcome).toMatchObject({ ok: true, receipt: { seq: 3 } });
  expect(seen.map(summary)).toEqual([
    ["task_a", null, null, "awaiting_merge", null, 1, ["generation", "pr"]],
    ["task_a", "awaiting_merge", null, "awaiting_merge", null, 2, ["pr"]],
  ]);
  expect(query(path, "SELECT id FROM attention_items")).toEqual([{ id: "ci:task_a" }]);
  const [task] = store.auditTrail("task", "task_a").slice(-1);
  const [item] = store.auditTrail(ITEM, "ci:task_a");
  expect([task?.seq, item?.seq]).toEqual([2, 3]);
});

test("an update that changes nothing commits but calls no observer", async () => {
  const { seen, log } = logged();
  const { store, path } = observed([["log", log]]);
  const events: ChangeEvent[] = [];
  store.subscribe(["tasks"], (event) => events.push(event));
  await commitWrites(store, insert("task_a", "awaiting_merge", { generation: 1, pr: { ci: "green", url: "u" } }));
  // Same nested value in another key order, the same state given explicitly, and an empty patch.
  const noops = [
    await commitWrites(store, update("task_a", 1, { fields: { pr: { url: "u", ci: "green" } } })),
    await commitWrites(store, update("task_a", 2, { state: "awaiting_merge" })),
    await commitWrites(store, update("task_a", 3, { fields: { generation: 1 } })),
  ];
  // Then a real field change: the only update after the insert that reaches an observer.
  const real = await commitWrites(store, update("task_a", 4, { fields: { pr: { ci: "failed", url: "u" } } }));
  // No-ops still commit as before: version + 1, one audit row, a receipt and a published row each.
  expect([...noops, real].map((outcome) => outcome.ok && outcome.receipt.seq)).toEqual([2, 3, 4, 5]);
  expect(store.auditTrail("task", "task_a").map((entry) => [entry.seq, entry.from, entry.to])).toEqual([
    [1, null, "awaiting_merge"],
    [2, "awaiting_merge", "awaiting_merge"],
    [3, "awaiting_merge", "awaiting_merge"],
    [4, "awaiting_merge", "awaiting_merge"],
    [5, "awaiting_merge", "awaiting_merge"],
  ]);
  expect(events.map((event) => event.kind === "row" && [event.seq, event.op, event.row.version])).toEqual([
    [1, "insert", 1],
    [2, "update", 2],
    [3, "update", 3],
    [4, "update", 4],
    [5, "update", 5],
  ]);
  expect(seen.map((t) => [t.version, t.fieldsChanged])).toEqual([
    [1, ["generation", "pr"]],
    [5, ["pr"]],
  ]);
  expect(query(path, "SELECT version FROM fixture_tasks")).toEqual([{ version: 5 }]);
});

test("a state change lists its changed fields, and a pure state change lists none", async () => {
  const { seen, log } = logged();
  const { store } = observed([["log", log]]);
  await commitWrites(store, insert("task_a", "running", { generation: 1 }));
  await commitWrites(
    store,
    update("task_a", 1, { state: "blocked", reason: "owner_input", fields: { generation: 2, note: "n" } }),
  );
  await commitWrites(store, update("task_a", 2, { state: "running", reason: null }));
  expect(seen.slice(1).map(summary)).toEqual([
    ["task_a", "running", null, "blocked", "owner_input", 2, ["generation", "note"]],
    ["task_a", "blocked", "owner_input", "running", null, 3, []],
  ]);
});

test("inserts list their fields sorted and deletes list none", async () => {
  const { seen, log } = logged();
  const { store } = observed([["log", log]]);
  await commitWrites(store, insert("task_a", "queued", { zeta: 1, alpha: { b: 2 }, generation: 1 }));
  await commitWrites(store, {
    changes: [{ op: "delete", entity: "task", id: "task_a", expectedVersion: 1, decider: "rule:test.delete" }],
  });
  expect(seen.map((t) => [t.from, t.to, t.fieldsChanged])).toEqual([
    [null, "queued", ["alpha", "generation", "zeta"]],
    ["queued", null, []],
  ]);
});

test("transitions and their key lists are frozen, so no observer can change what the next one sees", async () => {
  const frozen: boolean[] = [];
  const { store } = observed([
    ["check", (_ctx, t) => void frozen.push(Object.isFrozen(t), Object.isFrozen(t.fieldsChanged))],
  ]);
  await commitWrites(store, insert("task_a", "queued", { generation: 1 }));
  await commitWrites(store, update("task_a", 1, { fields: { generation: 2 } }));
  expect(frozen).toEqual([true, true, true, true]);
});

// Round 1: task_a enters running, touch updates only task_b's fields; round 2: note sees that update.
const touch: TransitionObserver = (ctx, t) =>
  t.id === "task_a" && t.to === "running" && t.from !== "running"
    ? update("task_b", ctx.get("task", "task_b")?.version ?? 0, { fields: { seen: t.version } })
    : undefined;
const note: TransitionObserver = (_ctx, t) =>
  t.id === "task_b" && t.fieldsChanged.length > 0 && t.from !== null
    ? { records: [{ op: "insert", kind: ITEM, id: "b", fields: { keys: t.fieldsChanged }, decider: "rule:o.note" }] }
    : undefined;

test("field updates made by observers reach observers in the next round", async () => {
  const { store, path } = observed([
    ["touch", touch],
    ["note", note],
  ]);
  await commitWrites(store, insert("task_a", "queued", { generation: 1 }));
  await commitWrites(store, insert("task_b", "queued", { generation: 1 }));
  expect((await commitWrites(store, update("task_a", 1, { state: "running" }))).ok).toBe(true);
  expect(query(path, "SELECT id, fields FROM attention_items")).toEqual([{ id: "b", fields: '{"keys":["seen"]}' }]);
  expect(query(path, "SELECT id, json_extract(fields, '$.seen') AS seen FROM fixture_tasks ORDER BY id")).toEqual([
    { id: "task_a", seen: null },
    { id: "task_b", seen: 2 },
  ]);
});

test("an observer that updates the next row's fields on every transition stops at the round cap", async () => {
  let rounds = 0;
  const chain: TransitionObserver = (ctx, t) => {
    rounds += 1;
    const next = `task_${Number(t.id.slice("task_".length)) + 1}`;
    return update(next, ctx.get("task", next)?.version ?? 0, { fields: { from: t.id } });
  };
  const { store, path } = observed([]);
  for (const n of [0, 1, 2, 3, 4]) await commitWrites(store, insert(`task_${n}`, "queued", { generation: 1 }));
  store.registry.registerTransitionObserver("chain", chain);
  const outcome = await commitWrites(store, update("task_0", 1, { fields: { generation: 2 } }));
  expect(outcome).toMatchObject({
    ok: false,
    error: { code: "observer_failed", details: { observer: "chain", cause: "observer_depth" } },
  });
  expect(rounds).toBe(3);
  expect(count(path, "fixture_tasks", "json_extract(fields, '$.from') IS NOT NULL")).toBe(0);
  expect(query(path, "SELECT version FROM fixture_tasks WHERE id = 'task_0'")).toEqual([{ version: 1 }]);
});

test("a typed patch removes keys with undefined, and the removed keys are in fieldsChanged", async () => {
  const { seen, log } = logged();
  const { store, path } = observed([["log", log]]);
  const fields = own('{"generation":1,"pr":{"ci":"green"},"__proto__":{},"toString":null,"constructor":null}');
  await commitWrites(store, insert("task_a", "awaiting_merge", fields));
  await commitWrites(store, update("task_a", 1, { fields: { pr: undefined, ["__proto__"]: undefined } }));
  await commitWrites(store, update("task_a", 2, { fields: { toString: undefined, constructor: undefined } }));
  expect(seen.slice(1).map((t) => [t.from, t.to, t.fieldsChanged])).toEqual([
    ["awaiting_merge", "awaiting_merge", ["__proto__", "pr"]],
    ["awaiting_merge", "awaiting_merge", ["constructor", "toString"]],
  ]);
  expect(query(path, "SELECT fields FROM fixture_tasks")).toEqual([{ fields: '{"generation":1}' }]);
});

test("the round cap blames the observer whose writes made the last transitions, not a read-only one", async () => {
  const chain: TransitionObserver = (ctx, t) => {
    const next = `task_${Number(t.id.slice("task_".length)) + 1}`;
    return update(next, ctx.get("task", next)?.version ?? 0, { fields: { from: t.id } });
  };
  const { log } = logged();
  let armed = false;
  const { store } = observed([
    ["log", log],
    ["chain", (ctx, t) => (armed ? chain(ctx, t) : undefined)],
  ]);
  for (const n of [0, 1, 2, 3, 4]) await commitWrites(store, insert(`task_${n}`, "queued", { generation: 1 }));
  armed = true;
  const outcome = await commitWrites(store, update("task_0", 1, { fields: { generation: 2 } }));
  expect(outcome).toMatchObject({
    ok: false,
    error: { code: "observer_failed", details: { observer: "chain", cause: "observer_depth" } },
  });
});

test("changed fields compare JSON values per top-level key: added, removed or different", () => {
  const before = { same: { a: 1, b: [1, { c: 2 }] }, gone: 0, moved: "x", nil: null };
  const after = { same: { b: [1, { c: 2 }], a: 1 }, moved: "y", nil: null, added: false };
  expect(changedFields(before, after)).toEqual(["added", "gone", "moved"]);
  expect(changedFields({ list: [1, 2] }, { list: [2, 1] })).toEqual(["list"]);
  expect(changedFields({}, {})).toEqual([]);
});

// Review finding 1: own keys named like Object.prototype members (JSON.parse makes them own keys).
const own = parseJsonObject;

test("own fields named __proto__, toString or constructor count as added, changed or removed", async () => {
  const { seen, log } = logged();
  const { store } = observed([["log", log]]);
  await commitWrites(store, insert("task_a", "queued", own('{"generation":1,"__proto__":{},"toString":null}')));
  await commitWrites(store, update("task_a", 1, { fields: own('{"constructor":null}') }));
  await commitWrites(store, update("task_a", 2, { fields: own('{"__proto__":{"a":1}}') }));
  expect(seen.map((t) => t.fieldsChanged)).toEqual([
    ["__proto__", "generation", "toString"],
    ["constructor"],
    ["__proto__"],
  ]);
  expect(changedFields(own('{"__proto__":{},"toString":null,"constructor":null}'), {})).toEqual([
    "__proto__",
    "constructor",
    "toString",
  ]);
});

// Review round 2: a touched value compares as it will be stored (JSON.stringify writes a hole as null).
test("touched values compare as stored: a sparse array is [null] on both sides of the comparison", async () => {
  const { seen, log } = logged();
  const { store, path } = observed([["log", log]]);
  await commitWrites(store, insert("task_a", "queued", { pr: [] }));
  await commitWrites(store, insert("task_b", "queued", { pr: [null] }));
  const hole: JsonValue[] = [];
  hole.length = 1;
  await commitWrites(store, update("task_a", 1, { fields: { pr: hole } }));
  await commitWrites(store, update("task_b", 1, { fields: { pr: hole } }));
  expect(query(path, "SELECT id, version, fields FROM fixture_tasks ORDER BY id")).toEqual([
    { id: "task_a", version: 2, fields: '{"pr":[null]}' },
    { id: "task_b", version: 2, fields: '{"pr":[null]}' },
  ]);
  expect(seen.filter((t) => t.from !== null).map((t) => [t.id, t.fieldsChanged])).toEqual([["task_a", ["pr"]]]);
});
