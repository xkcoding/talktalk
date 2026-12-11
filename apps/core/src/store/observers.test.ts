import { expect, test } from "bun:test";

import { toWireError } from "./errors.ts";
import type { Transition, TransitionObserver } from "./registry.ts";
import { recordTableSql } from "./schema.ts";
import type { StoreHooks } from "./sql.ts";
import { commitWrites, count, createTask, effect, fakeStore, fixtureRegistry, FX, query } from "./testing/fixture.ts";
import type { ChangeEvent, Writes } from "./types.ts";

const SECRET = "canary-value-for-observer-filter";
const ITEM = "attention.item";

function observed(observers: [string, TransitionObserver][], hooks: StoreHooks = {}) {
  const fixture = fixtureRegistry();
  fixture.registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
  fixture.registry.registerRecordKind({ kind: ITEM, table: "attention_items", topic: "attention" });
  fixture.registry.registerPersistFilter((value) => value.includes(SECRET));
  for (const [name, observer] of observers) fixture.registry.registerTransitionObserver(name, observer);
  return fakeStore(1, { fixture, hooks });
}

const move = (id: string, expectedVersion: number, state: string, reason?: string): Writes => ({
  changes: [
    {
      op: "update",
      entity: "task",
      id,
      expectedVersion,
      state,
      ...(reason === undefined ? {} : { reason }),
      decider: "rule:test.move",
    },
  ],
});

/** Opens an attention item when a task enters `blocked` (the C10 D1 shape). */
const openItem: TransitionObserver = (_ctx, t) =>
  t.to === "blocked" && t.from !== "blocked"
    ? {
        records: [{ op: "insert", kind: ITEM, id: t.id, fields: { reason: t.reason }, decider: "rule:attention.open" }],
      }
    : undefined;

test("INV-STORE-012: observer writes commit in the transition's transaction, or nothing commits", async () => {
  let fail = false;
  const beforeCommit = () => {
    if (fail) throw new Error("fault before COMMIT");
  };
  const { store, path } = observed([["attention", openItem]], { beforeCommit });
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, move("task_a", 1, "running"));
  const events: ChangeEvent[] = [];
  store.subscribe(["tasks", "attention"], (event) => events.push(event));
  const blocked = move("task_a", 2, "blocked", "owner_input");
  fail = true;
  expect((await commitWrites(store, blocked)).ok).toBe(false);
  expect([count(path, "attention_items"), query(path, "SELECT state FROM fixture_tasks")]).toEqual([
    0,
    [{ state: "running" }],
  ]);
  store.leaveReadOnly("owner");
  fail = false;
  const outcome = await commitWrites(store, blocked);
  expect(outcome).toMatchObject({ ok: true, receipt: { seq: 4 } });
  expect(events.map((event) => `${event.kind}@${event.seq}`)).toEqual(["row@3", "record@4"]);
  expect(store.auditTrail(ITEM, "task_a")).toMatchObject([{ seq: 4, decider: "rule:attention.open" }]);
});

test("observers see inserts, state, reason and field changes and deletes", async () => {
  const seen: Transition[] = [];
  const { store } = observed([["log", (_ctx, t) => void seen.push(t)]]);
  await commitWrites(store, createTask("task_a"));
  await commitWrites(store, move("task_a", 1, "running"));
  await commitWrites(store, move("task_a", 2, "blocked", "dependency"));
  await commitWrites(store, move("task_a", 3, "blocked", "owner_input"));
  await commitWrites(store, {
    changes: [{ op: "update", entity: "task", id: "task_a", expectedVersion: 4, fields: { n: 1 }, decider: "rule:t" }],
  });
  await commitWrites(store, {
    changes: [{ op: "delete", entity: "task", id: "task_a", expectedVersion: 5, decider: "rule:t" }],
  });
  expect(seen.map((t) => [t.from, t.fromReason, t.to, t.reason, t.version, t.fieldsChanged])).toEqual([
    [null, null, "queued", null, 1, ["generation"]],
    ["queued", null, "running", null, 2, []],
    ["running", null, "blocked", "dependency", 3, []],
    ["blocked", "dependency", "blocked", "owner_input", 4, []],
    ["blocked", "owner_input", "blocked", "owner_input", 5, ["n"]],
    ["blocked", "owner_input", null, null, 5, []],
  ]);
  expect(seen.every((t) => t.entity === "task" && t.id === "task_a")).toBe(true);
});

test.each<[string, TransitionObserver, string]>([
  [
    "throws",
    () => {
      throw new Error("observer bug");
    },
    "observer_threw",
  ],
  [
    "writes a secret",
    (_ctx, t) => ({ records: [{ op: "insert", kind: ITEM, id: t.id, fields: { note: SECRET }, decider: "rule:o" }] }),
    "secret_in_payload",
  ],
  [
    "writes a refused change",
    () => ({ changes: [{ op: "update", entity: "task", id: "task_z", expectedVersion: 9, decider: "rule:o" }] }),
    "not_found",
  ],
  [
    "changes the row again",
    (_ctx, t) => ({
      changes: [{ op: "update", entity: "task", id: t.id, expectedVersion: 1, fields: {}, decider: "rule:o" }],
    }),
    "handler_failed",
  ],
])("an observer that %s aborts the whole commit with observer_failed", async (_name, observer, cause) => {
  const { store, path } = observed([["faulty", observer]]);
  const events: ChangeEvent[] = [];
  store.subscribe(["tasks", "attention"], (event) => events.push(event));
  const outcome = await commitWrites(store, createTask("task_a"));
  expect(outcome).toMatchObject({
    ok: false,
    error: { code: "observer_failed", details: { observer: "faulty", cause } },
  });
  expect(outcome.receipt).toBeUndefined();
  expect(JSON.stringify(outcome)).not.toContain(SECRET);
  expect([
    count(path, "fixture_tasks"),
    count(path, "attention_items"),
    count(path, "receipts"),
    count(path, "audit"),
  ]).toEqual([0, 0, 0, 0]);
  expect(events).toEqual([]);
  expect(store.health).toBe("ok");
});

// Round 1: task_a queued → a dependent task_b is inserted; round 2: task_b's insert opens an item.
const spawn: TransitionObserver = (_ctx, t) =>
  t.id === "task_a" && t.from === null
    ? { changes: [{ op: "insert", entity: "task", id: "task_b", state: "queued", decider: "rule:o.spawn" }] }
    : undefined;
const item: TransitionObserver = (_ctx, t) =>
  t.id === "task_b" ? { records: [{ op: "insert", kind: ITEM, id: t.id, decider: "rule:o.item" }] } : undefined;

test("transitions made by observers reach observers in the next round", async () => {
  const { store, path } = observed([
    ["spawn", spawn],
    ["item", item],
  ]);
  expect((await commitWrites(store, createTask("task_a"))).ok).toBe(true);
  expect(query(path, "SELECT id FROM fixture_tasks ORDER BY id")).toEqual([{ id: "task_a" }, { id: "task_b" }]);
  expect(query(path, "SELECT id FROM attention_items")).toEqual([{ id: "task_b" }]);
});

test("an observer loop aborts after three observer rounds", async () => {
  let rounds = 0;
  const chain: TransitionObserver = (_ctx, t) => {
    rounds += 1;
    return { changes: [{ op: "insert", entity: "task", id: `${t.id}x`, state: "queued", decider: "rule:o.chain" }] };
  };
  const { store, path } = observed([["chain", chain]]);
  const outcome = await commitWrites(store, createTask("task_a"));
  expect(outcome).toMatchObject({
    ok: false,
    error: { code: "observer_failed", details: { cause: "observer_depth" } },
  });
  expect(rounds).toBe(3);
  expect(count(path, "fixture_tasks")).toBe(0);
});

test("observer names are unique", () => {
  const registry = fixtureRegistry().registry;
  registry.registerTransitionObserver("a", () => undefined);
  expect(() => registry.registerTransitionObserver("a", () => undefined)).toThrow(/already registered/);
});

const acquire =
  (holder: string): TransitionObserver =>
  (_ctx, t) =>
    t.from === null ? { leases: [{ op: "acquire", name: "lane:1", holder, ttlMs: 60_000 }] } : undefined;

// Each case passes ordinary lease validation (every op is checked against the lease as committed
// before its round), so only the one-op-per-lease-per-transaction rule refuses it.
const holdLane: Writes = { leases: [{ op: "acquire", name: "lane:1", holder: "w", ttlMs: 60_000 }] };
test.each<[string, [string, TransitionObserver][], Writes | undefined, Writes, Readonly<Record<string, unknown>>[]]>([
  [
    "two observers acquiring in one round",
    [
      ["first", acquire("first")],
      ["second", acquire("second")],
    ],
    undefined,
    createTask("task_a"),
    [],
  ],
  [
    "the decision releasing and an observer acquiring",
    [["second", acquire("second")]],
    holdLane,
    { ...createTask("task_a"), leases: [{ op: "release", name: "lane:1", epoch: 1 }] },
    [{ holder: "w", epoch: 1 }],
  ],
])("two ops on one lease by %s abort the commit", async (_name, observers, setup, writes, leases) => {
  const { store, path } = observed(observers);
  if (setup !== undefined) expect((await commitWrites(store, setup)).ok).toBe(true);
  const outcome = await commitWrites(store, writes);
  expect(outcome).toMatchObject({ ok: false, error: { code: "observer_failed", details: { observer: "second" } } });
  expect(query(path, "SELECT holder, epoch FROM leases")).toEqual(leases);
});

test("INV-CRED-001: an observer's exception text never reaches the outcome or the wire error", async () => {
  const { store } = observed([
    [
      "leaky",
      () => {
        throw new Error(`failed with token ${SECRET}`);
      },
    ],
  ]);
  const outcome = await commitWrites(store, createTask("task_a"));
  if (outcome.ok) throw new Error("expected a refusal");
  expect(outcome.error).toMatchObject({
    code: "observer_failed",
    details: { observer: "leaky", cause: "observer_threw" },
  });
  expect(JSON.stringify(outcome)).not.toContain(SECRET);
  expect(JSON.stringify(toWireError(outcome.error))).not.toContain(SECRET);
});

// Round-2 review: one round's observer writes are merged and applied like one decision (supersede
// before enqueue; cleanup visible to deletes), so the outcome never depends on registration order.
const replace: TransitionObserver = (_ctx, t) =>
  t.id === "task_a" && t.to === "running"
    ? { effects: [{ ...effect(FX.once, "send-new", { serialKey: "attempt:a" }), subject: "task_a" }] }
    : undefined;
const withdraw: TransitionObserver = (_ctx, t) =>
  t.id === "task_a" && t.to === "running"
    ? { supersede: [{ serialKey: "attempt:a", reason: "replaced", decider: "rule:o.withdraw" }] }
    : undefined;
const reap: TransitionObserver = (ctx, t) =>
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
    : undefined;
const disarm: TransitionObserver = (_ctx, t) =>
  t.id === "task_a" && t.to === "running" ? { timers: [{ op: "disarm", id: "timer_b" }] } : undefined;

test.each(["registration order", "reversed registration order"])(
  "one round's observer writes compose like one decision in %s",
  async (order) => {
    const named: [string, TransitionObserver][] = [
      ["replace", replace],
      ["withdraw", withdraw],
      ["reap", reap],
      ["disarm", disarm],
    ];
    const { store, path } = observed(order === "registration order" ? named : named.toReversed());
    await commitWrites(store, {
      ...createTask("task_a"),
      effects: [{ ...effect(FX.once, "send-old", { serialKey: "attempt:a" }), subject: "task_a" }],
    });
    await commitWrites(store, {
      ...createTask("task_b"),
      timers: [{ op: "arm", id: "timer_b", kind: "fixture", subject: "task_b", dueAt: 9_999_999_999_999 }],
    });
    const outcome = await commitWrites(store, move("task_a", 1, "running"));
    expect(outcome.ok).toBe(true);
    expect(query(path, "SELECT dedupe_key, status FROM outbox ORDER BY created_seq")).toEqual([
      { dedupe_key: "send-old", status: "superseded" },
      { dedupe_key: "send-new", status: "pending" },
    ]);
    expect(query(path, "SELECT id FROM fixture_tasks ORDER BY id")).toEqual([{ id: "task_a" }]);
    expect(query(path, "SELECT armed FROM timers")).toEqual([{ armed: 0 }]);
  },
);
