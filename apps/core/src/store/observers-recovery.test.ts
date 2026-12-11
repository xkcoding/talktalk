// A transition observer that fails on a recovery hook's writes cannot stop start-up: like any refused
// module hook, the row takes its class rule without the hook, audited, with an unattended marker.
import { expect, test } from "bun:test";

import { runRecovery } from "./recovery.ts";
import type { TransitionObserver } from "./registry.ts";
import { recordTableSql } from "./schema.ts";
import { Store } from "./store.ts";
import { commitWrites, createTask, effect, enqueue, fakeStore, fixtureRegistry } from "./testing/fixture.ts";
import type { Writes } from "./types.ts";

test("INV-STORE-012: an observer failing on a recovery hook's transition leaves the row unknown and recovery completes", async () => {
  const fixture = fixtureRegistry();
  fixture.registry.registerEffect({
    type: "fx.hooked",
    class: "once",
    deadlineMs: 1_000,
    onUnknown: (ctx) => ({
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: ctx.get("task", "task_a")?.version ?? 0,
          state: "running",
          decider: "rule:test.unknown",
        },
      ],
    }),
  });
  fixture.registry.registerTransitionObserver("strict", (_ctx, t) => {
    if (t.to === "running") throw new Error("observer bug");
    return undefined;
  });
  const { store, path, ports } = fakeStore(1, { fixture });
  await commitWrites(store, createTask("task_a"));
  const id = await enqueue(store, effect("fx.hooked", "turn-1"));
  await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 60_000)) ?? 0, "dead");
  store.close();

  const restarted = Store.open({ path, registry: fixture.registry, ports });
  await runRecovery(restarted);
  expect(restarted.outbox.row(id)?.status).toBe("unknown");
  expect(restarted.unattended()).toEqual([{ id, type: "fx.hooked", subject: null, code: "observer_failed" }]);
  const trail = restarted.auditTrail("outbox", id).map((row) => [row.decider, row.to, row.refs["refused"] ?? null]);
  expect(trail.slice(-2)).toEqual([
    ["code:store.recovery.hook_refused", null, "observer_failed"],
    ["code:store.outbox.once_unknown", "unknown", null],
  ]);
  expect(restarted.snapshot(["tasks"]).rows[0]).toMatchObject({ state: "queued", version: 1 });
});

/** Inserts a record with its own dedupe key: valid alone and next to any other observer's writes. */
const benign: TransitionObserver = (_ctx, t) =>
  t.to === "running"
    ? {
        records: [
          { op: "insert", kind: "attention.item", id: `note:${t.id}`, fields: { key: "n" }, decider: "rule:o" },
        ],
      }
    : undefined;

/**
 * An observer whose record insert passes validation but violates the module's unique dedupe index;
 * `benign` registered before or after it when asked.
 */
function dedupeFixture(benignAt?: "before" | "after") {
  const fixture = fixtureRegistry();
  fixture.registry.registerMigrations("attention", [
    { version: 1, sql: recordTableSql("attention_items") },
    { version: 2, sql: "CREATE UNIQUE INDEX attention_items_key ON attention_items (json_extract(fields, '$.key'));" },
  ]);
  fixture.registry.registerRecordKind({ kind: "attention.item", table: "attention_items" });
  if (benignAt === "before") fixture.registry.registerTransitionObserver("benign", benign);
  fixture.registry.registerTransitionObserver("dedupe", (_ctx, t) =>
    t.to === "running"
      ? {
          records: [
            { op: "insert", kind: "attention.item", id: `item:${t.id}`, fields: { key: "k" }, decider: "rule:o" },
          ],
        }
      : undefined,
  );
  if (benignAt === "after") fixture.registry.registerTransitionObserver("benign", benign);
  return fixture;
}

test.each([undefined, "before", "after"] as const)(
  "INV-STORE-012: a SQL failure applying observer writes is observer_failed naming that observer (benign: %p)",
  async (benignAt) => {
    const { store } = fakeStore(1, { fixture: dedupeFixture(benignAt) });
    await commitWrites(store, {
      ...createTask("task_a"),
      records: [{ op: "insert", kind: "attention.item", id: "item:first", fields: { key: "k" }, decider: "rule:t" }],
    });
    const outcome = await commitWrites(store, {
      changes: [
        { op: "update", entity: "task", id: "task_a", expectedVersion: 1, state: "running", decider: "rule:t" },
      ],
    });
    expect(outcome).toMatchObject({ ok: false, error: { code: "observer_failed", details: { observer: "dedupe" } } });
    expect(store.health).toBe("ok");
    expect(store.snapshot(["tasks"]).rows[0]).toMatchObject({ state: "queued" });
  },
);

test("INV-STORE-012: a SQL failure applying observer writes during recovery takes the refused-hook fallback", async () => {
  const fixture = dedupeFixture();
  fixture.registry.registerEffect({
    type: "fx.hooked",
    class: "once",
    deadlineMs: 1_000,
    onUnknown: (ctx) => ({
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: ctx.get("task", "task_a")?.version ?? 0,
          state: "running",
          decider: "rule:test.unknown",
        },
      ],
    }),
  });
  const { store, path, ports } = fakeStore(1, { fixture });
  await commitWrites(store, {
    ...createTask("task_a"),
    records: [{ op: "insert", kind: "attention.item", id: "item:first", fields: { key: "k" }, decider: "rule:t" }],
  });
  const id = await enqueue(store, effect("fx.hooked", "turn-1"));
  await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 60_000)) ?? 0, "dead");
  store.close();

  const restarted = Store.open({ path, registry: fixture.registry, ports });
  await runRecovery(restarted);
  expect(restarted.outbox.row(id)?.status).toBe("unknown");
  expect(restarted.unattended()).toEqual([{ id, type: "fx.hooked", subject: null, code: "observer_failed" }]);
});

// Round-3 review: any deterministic refusal while applying a recovery hook's writes (here the
// final-state deletion check's `conflict`) takes the refused-hook fallback; only environment
// failures may stop recovery.
test("a deletion-safety refusal of a recovery hook's writes takes the refused-hook fallback", async () => {
  const fixture = fixtureRegistry();
  fixture.registry.registerEffect({
    type: "fx.hooked",
    class: "once",
    deadlineMs: 1_000,
    onUnknown: (ctx) => ({
      changes: [
        {
          op: "delete",
          entity: "task",
          id: "task_a",
          expectedVersion: ctx.get("task", "task_a")?.version ?? 0,
          decider: "rule:test.unknown",
        },
      ],
      timers: [{ op: "arm", id: "timer_a", kind: "fixture", subject: "task_a", dueAt: 9_999_999_999_999 }],
    }),
  });
  const { store, path, ports } = fakeStore(1, { fixture });
  await commitWrites(store, createTask("task_a"));
  const id = await enqueue(store, effect("fx.hooked", "turn-1"));
  await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 60_000)) ?? 0, "dead");
  store.close();

  const restarted = Store.open({ path, registry: fixture.registry, ports });
  await runRecovery(restarted);
  expect(restarted.outbox.row(id)?.status).toBe("unknown");
  expect(restarted.unattended()).toEqual([{ id, type: "fx.hooked", subject: null, code: "conflict" }]);
  const trail = restarted.auditTrail("outbox", id).map((row) => [row.decider, row.refs["refused"] ?? null]);
  expect(trail.at(-2)).toEqual(["code:store.recovery.hook_refused", "conflict"]);
  expect(restarted.snapshot(["tasks"]).rows.map((row) => row.id)).toEqual(["task_a"]);
});

// Round-3 review: attribution must keep merged semantics. `parent` inserts task_b, which the
// module's trigger requires before `child`'s record; merged, changes apply before records, so only
// `duplicate` (a unique-index violation) fails. Replaying one observer at a time would blame `child`.
const onRunning =
  (writes: Writes): TransitionObserver =>
  (_ctx, t) =>
    t.id === "task_a" && t.to === "running" ? writes : undefined;
const item = (id: string, fields: Record<string, string>): Writes => ({
  records: [{ op: "insert", kind: "attention.item", id, fields, decider: "rule:o" }],
});

test("a merged-round SQL failure is attributed with merged semantics, not by replaying observers one at a time", async () => {
  const fixture = fixtureRegistry();
  fixture.registry.registerMigrations("attention", [
    { version: 1, sql: recordTableSql("attention_items") },
    { version: 2, sql: "CREATE UNIQUE INDEX attention_items_key ON attention_items (json_extract(fields, '$.key'));" },
    {
      version: 3,
      sql: `CREATE TRIGGER attention_items_parent BEFORE INSERT ON attention_items
WHEN json_extract(NEW.fields, '$.parent') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM fixture_tasks WHERE id = json_extract(NEW.fields, '$.parent'))
BEGIN SELECT RAISE(ABORT, 'parent task missing'); END;`,
    },
  ]);
  fixture.registry.registerRecordKind({ kind: "attention.item", table: "attention_items" });
  fixture.registry.registerTransitionObserver("child", onRunning(item("child", { parent: "task_b", key: "c" })));
  fixture.registry.registerTransitionObserver(
    "parent",
    onRunning({ changes: [{ op: "insert", entity: "task", id: "task_b", state: "queued", decider: "rule:o" }] }),
  );
  fixture.registry.registerTransitionObserver("duplicate", onRunning(item("dup", { key: "k" })));
  const { store } = fakeStore(1, { fixture });
  await commitWrites(store, { ...createTask("task_a"), ...item("item:first", { key: "k" }) });
  const outcome = await commitWrites(store, {
    changes: [{ op: "update", entity: "task", id: "task_a", expectedVersion: 1, state: "running", decider: "rule:t" }],
  });
  expect(outcome).toMatchObject({ ok: false, error: { code: "observer_failed", details: { observer: "duplicate" } } });
});
