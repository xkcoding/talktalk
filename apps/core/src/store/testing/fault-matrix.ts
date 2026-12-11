// Statement-level fault injection for every kind of store transaction (INV-STORE-001): for each
// operation, count its statements on a fresh store, then for every statement n (and just before
// COMMIT) rebuild the same store, fail the operation after statement n, and compare the whole
// database with its content before the failing transaction. A difference is a partial commit.
import type { EffectId } from "@talktalk/protocol";

import { fakePorts } from "../../kernel/fakes.ts";
import { isStoreError } from "../errors.ts";
import { probeHandler, resultHandler } from "../outbox-rules.ts";
import { runRecovery } from "../recovery.ts";
import { recordTableSql } from "../schema.ts";
import type { StoreHooks } from "../sql.ts";
import { Store } from "../store.ts";
import { timerCommandId, timerFiredHandler } from "../timers.ts";
import { InjectedCrash } from "./faults.ts";
import { commitWrites, createTask, effect, enqueue, fixtureRegistry, FX, tempDb, type Fixture } from "./fixture.ts";
import { dumpDatabase } from "./schema-fixtures.ts";

interface Controls {
  /** Count transactions and statements from now on (and fail at the fault point). */
  arm(): void;
}

interface Operation {
  readonly name: string;
  /** Build the state the operation starts from; returns what the operation needs. */
  readonly setup: (store: Store, fixture: Fixture) => Promise<EffectId | undefined>;
  readonly run: (store: Store, id: EffectId | undefined, controls: Controls) => Promise<unknown>;
}

function withHooks(fixture: Fixture): Fixture {
  // Module hooks run inside the result and unknown transactions, so their writes are fault points too.
  fixture.registry.registerEffect({
    type: "fx.hooked",
    class: "probeable",
    deadlineMs: 1_000,
    probe: { run: async () => ({ kind: "not_confirmed" }), maxErrors: 3 },
    onResult: (ctx) => ({
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: ctx.get("task", "task_a")?.version ?? 0,
          fields: { result: true },
          decider: "rule:test.result",
        },
      ],
    }),
    onUnknown: (ctx, row) => ({
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: ctx.get("task", "task_a")?.version ?? 0,
          fields: { unknown: row.id },
          decider: "rule:test.unknown",
        },
      ],
      audit: [{ entity: "attention", id: `unknown:${row.id}`, to: "open", decider: "rule:test.unknown" }],
    }),
  });
  // Record writes and a transition observer's writes are fault points of the transaction too.
  fixture.registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
  fixture.registry.registerRecordKind({ kind: "attention.item", table: "attention_items", topic: "attention" });
  fixture.registry.registerTransitionObserver("attention", (_ctx, t) =>
    t.to === "running"
      ? { records: [{ op: "insert", kind: "attention.item", id: `seen:${t.id}`, decider: "rule:test.observer" }] }
      : undefined,
  );
  return fixture;
}

async function inFlight(store: Store, type: string): Promise<EffectId> {
  const id = await enqueue(store, effect(type, `x-${type}`));
  await store.outbox.markInFlight(id, (await store.outbox.claim(id, "w", 60_000)) ?? 0, "w");
  return id;
}

const command = (store: Store, name: string) => ({
  commandId: store.ports.ids.id("cmd"),
  name,
  args: { n: 1 },
  actor: "code:test",
});

export const OPERATIONS: readonly Operation[] = [
  {
    name: "claim",
    setup: async (store) => enqueue(store, effect(FX.once, "x")),
    run: async (store, id, c) => (c.arm(), store.outbox.claim(id ?? "effect_x", "w", 1_000)),
  },
  {
    name: "in_flight (send gate passes)",
    setup: async (store) => {
      const id = await enqueue(
        store,
        effect(FX.once, "x", { preconditions: [{ kind: "fixture.generation", ref: "task_a", expected: 1 }] }),
      );
      await store.outbox.claim(id, "w", 60_000);
      return id;
    },
    run: async (store, id, c) => (c.arm(), store.outbox.markInFlight(id ?? "effect_x", 1, "w")),
  },
  {
    name: "in_flight (send gate supersedes)",
    setup: async (store) => {
      const id = await enqueue(
        store,
        effect(FX.once, "x", { preconditions: [{ kind: "fixture.generation", ref: "task_a", expected: 9 }] }),
      );
      await store.outbox.claim(id, "w", 60_000);
      return id;
    },
    run: async (store, id, c) => (c.arm(), store.outbox.markInFlight(id ?? "effect_x", 1, "w")),
  },
  {
    name: "effect.completed with onResult",
    setup: async (store) => inFlight(store, "fx.hooked"),
    run: async (store, id, c) => {
      const args = { outboxId: id ?? "effect_x", claimEpoch: 1, result: { kind: "completed" as const } };
      c.arm();
      return store.commitInternal(command(store, "effect.completed"), resultHandler(store.registry, args));
    },
  },
  {
    name: "effect.ambiguous into probe",
    setup: async (store) => inFlight(store, "fx.hooked"),
    run: async (store, id, c) => {
      const args = { outboxId: id ?? "effect_x", claimEpoch: 1, result: { kind: "ambiguous" as const } };
      c.arm();
      return store.commitInternal(command(store, "effect.ambiguous"), resultHandler(store.registry, args));
    },
  },
  {
    name: "effect.probed not confirmed with onUnknown",
    setup: async (store) => {
      const id = await inFlight(store, "fx.hooked");
      const args = { outboxId: id, claimEpoch: 1, result: { kind: "ambiguous" as const } };
      await store.commitInternal(command(store, "effect.ambiguous"), resultHandler(store.registry, args));
      return id;
    },
    run: async (store, id, c) => {
      c.arm();
      return store.commitInternal(
        command(store, "effect.probed"),
        probeHandler(store.registry, id ?? "effect_x", 2, { kind: "not_confirmed" }),
      );
    },
  },
  {
    name: "supersede and enqueue on one key",
    setup: async (store) => {
      await enqueue(store, effect(FX.once, "a", { serialKey: "attempt:A" }));
      return enqueue(store, effect(FX.once, "b", { serialKey: "attempt:A" }));
    },
    run: async (store, _id, c) => (
      c.arm(),
      commitWrites(store, {
        supersede: [{ serialKey: "attempt:A", reason: "cancelled", decider: "rule:test.cancel" }],
        effects: [effect(FX.idempotent, "interrupt", { serialKey: "attempt:A" })],
      })
    ),
  },
  {
    name: "timers arm, disarm and fire",
    setup: async (store) => (
      await commitWrites(store, {
        timers: [
          { op: "arm", id: "timer_due", kind: "fixture", subject: "s", dueAt: 0 },
          { op: "arm", id: "timer_b", kind: "fixture", subject: "s", dueAt: 0 },
        ],
      }),
      undefined
    ),
    run: async (store, _id, c) => {
      c.arm();
      await commitWrites(store, {
        timers: [
          { op: "arm", id: "timer_c", kind: "fixture", subject: "s", dueAt: 10 },
          { op: "disarm", id: "timer_b" },
        ],
      });
      return store.commitInternal(
        {
          commandId: timerCommandId("timer_due", 1),
          name: "timer.fired",
          args: { timerId: "timer_due", generation: 1 },
          actor: "code:store.timers",
        },
        timerFiredHandler(store.registry, "timer_due", 1),
      );
    },
  },
  {
    name: "leases acquire and release",
    setup: async (store) => (
      await commitWrites(store, { leases: [{ op: "acquire", name: "held", holder: "w", ttlMs: 60_000 }] }),
      undefined
    ),
    run: async (store, _id, c) => (
      c.arm(),
      commitWrites(store, {
        leases: [
          { op: "release", name: "held", epoch: 1 },
          { op: "acquire", name: "other", holder: "w", ttlMs: 60_000 },
        ],
      })
    ),
  },
  {
    name: "records, a delete and transition observer writes",
    setup: async (store) => (
      await commitWrites(store, {
        changes: [{ op: "insert", entity: "task", id: "task_b", state: "queued", decider: "rule:test.create" }],
        records: [{ op: "insert", kind: "attention.item", id: "item_a", decider: "rule:test.record" }],
      }),
      undefined
    ),
    run: async (store, _id, c) => (
      c.arm(),
      commitWrites(store, {
        changes: [
          { op: "update", entity: "task", id: "task_a", expectedVersion: 1, state: "running", decider: "rule:t" },
          { op: "delete", entity: "task", id: "task_b", expectedVersion: 1, decider: "rule:test.delete" },
        ],
        records: [
          {
            op: "update",
            kind: "attention.item",
            id: "item_a",
            expectedVersion: 1,
            fields: { n: 1 },
            decider: "rule:t",
          },
        ],
      })
    ),
  },
  {
    name: "recovery.in_flight with onUnknown",
    setup: async (store) => {
      await inFlight(store, FX.once);
      return inFlight(store, "fx.hooked");
    },
    run: async (store, _id, c) =>
      runRecovery(store, { afterStep: (step) => (step === "expire_leases" ? c.arm() : undefined) }),
  },
];

export interface OperationReport {
  readonly name: string;
  /** Statements of every transaction plus each transaction's COMMIT. */
  readonly points: number;
  readonly partialCommits: number;
  /** Fault points whose fault never fired (the harness would prove nothing there). */
  readonly unfired: number;
}

/** Fail transaction `tx` (1-based, counted from `arm()`) after statement `at`, or just before its COMMIT. */
interface FaultPoint {
  readonly tx: number;
  readonly at: number | "commit";
}

function fail(): never {
  throw new InjectedCrash("injected fault");
}

interface Attempt {
  /** Statements per transaction (the counting run). */
  readonly statements: readonly number[];
  readonly fired: boolean;
  readonly partial: boolean;
}

async function attempt(operation: Operation, point: FaultPoint | undefined): Promise<Attempt> {
  let armed = false;
  let fired = false;
  let before = "";
  const statements: number[] = [];
  const path = tempDb();
  const inTarget = () => armed && point !== undefined && statements.length === point.tx;
  const hooks: StoreHooks = {
    // The content before each transaction: a failing one must leave exactly that.
    beforeBegin: () => {
      if (!armed) return;
      statements.push(0);
      if (inTarget()) before = dumpDatabase(path);
    },
    afterStatement: () => {
      if (!armed || statements.length === 0) return;
      statements[statements.length - 1] = (statements.at(-1) ?? 0) + 1;
      if (inTarget() && statements.at(-1) === point?.at) {
        fired = true;
        fail();
      }
    },
    beforeCommit: () => {
      if (inTarget() && point?.at === "commit") {
        fired = true;
        fail();
      }
    },
  };
  const fixture = withHooks(fixtureRegistry());
  const store = Store.open({ path, registry: fixture.registry, ports: fakePorts(5), hooks });
  await commitWrites(store, createTask("task_a"));
  const id = await operation.setup(store, fixture);
  await operation.run(store, id, { arm: () => void (armed = true) }).catch(() => undefined);
  // Compared whatever the store's health: a fault that did not stop the transaction is a partial commit too.
  const partial = point !== undefined && dumpDatabase(path) !== before;
  store.close();
  return { statements, fired, partial };
}

/**
 * For each operation: every statement and the COMMIT of every one of its transactions is a fault
 * point. The fault must fire there, and the database must then equal its content when that
 * transaction began (later transactions cannot run: the store is read-only after the fault).
 */
export async function faultMatrix(): Promise<OperationReport[]> {
  const reports: OperationReport[] = [];
  for (const operation of OPERATIONS) {
    const { statements } = await attempt(operation, undefined);
    const points: FaultPoint[] = [];
    for (const [i, count] of statements.entries()) {
      for (let at = 1; at <= count; at += 1) points.push({ tx: i + 1, at });
      points.push({ tx: i + 1, at: "commit" });
    }
    let partialCommits = 0;
    let unfired = 0;
    for (const point of points) {
      const result = await attempt(operation, point);
      if (result.partial) partialCommits += 1;
      if (!result.fired) unfired += 1;
    }
    reports.push({ name: operation.name, points: points.length, partialCommits, unfired });
  }
  return reports;
}

const MIGRATION_STATEMENTS = [
  "CREATE TABLE dispatch_b (id TEXT PRIMARY KEY);",
  "INSERT INTO dispatch_a (id) VALUES ('moved');",
  "UPDATE dispatch_a SET id = 'renamed' WHERE id = 'kept';",
];

/** A migration failing at each of its statements in turn: the schema and rows stay as they were. */
export function migrationFaults(): OperationReport {
  let partialCommits = 0;
  let unfired = 0;
  for (let failing = 0; failing < MIGRATION_STATEMENTS.length; failing += 1) {
    const path = tempDb();
    const v1 = {
      version: 1,
      sql: "CREATE TABLE dispatch_a (id TEXT PRIMARY KEY); INSERT INTO dispatch_a VALUES ('kept');",
    };
    const first = fixtureRegistry();
    first.registry.registerMigrations("dispatch", [v1]);
    Store.open({ path, registry: first.registry, ports: fakePorts(), hooks: { volatileForTests: true } }).close();
    const before = dumpDatabase(path);
    const sql = MIGRATION_STATEMENTS.map((statement, i) =>
      i === failing ? "INSERT INTO missing_table VALUES (1);" : statement,
    ).join("\n");
    const second = fixtureRegistry();
    second.registry.registerMigrations("dispatch", [v1, { version: 2, sql }]);
    let refused: unknown;
    try {
      Store.open({ path, registry: second.registry, ports: fakePorts(), hooks: { volatileForTests: true } }).close();
    } catch (error) {
      refused = error;
    }
    if (!isStoreError(refused, "migration_failed")) unfired += 1;
    if (dumpDatabase(path) !== before) partialCommits += 1;
  }
  return { name: "migration", points: MIGRATION_STATEMENTS.length, partialCommits, unfired };
}
