// Statement-level fault injection for every kind of store transaction (INV-STORE-001): for each
// operation, count its statements on a fresh store, then for every statement n (and just before
// COMMIT) rebuild the same store, fail the operation after statement n, and compare the whole
// database with its content before the failing transaction. A difference is a partial commit.
import type { EffectId } from "@talktalk/protocol";

import { fakePorts } from "../../kernel/fakes.ts";
import { resultHandler, probeHandler } from "../outbox-rules.ts";
import { runRecovery } from "../recovery.ts";
import type { StoreHooks } from "../sql.ts";
import { Store } from "../store.ts";
import { timerCommandId, timerFiredHandler } from "../timers.ts";
import { InjectedCrash } from "./faults.ts";
import { commitWrites, createTask, effect, enqueue, fixtureRegistry, FX, tempDb, type Fixture } from "./fixture.ts";
import { dumpDatabase } from "./schema-fixtures.ts";

interface Controls {
  /** Count statements from now on (and fail at `failAt`). */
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
  readonly points: number;
  readonly partialCommits: number;
}

function fail(): never {
  throw new InjectedCrash("injected fault");
}

async function attempt(
  operation: Operation,
  failAt: number | "commit" | undefined,
): Promise<{ statements: number; partial: boolean }> {
  let armed = false;
  let statements = 0;
  let before = "";
  const path = tempDb();
  const hooks: StoreHooks = {
    // The content before each transaction: a failing one must leave exactly that.
    beforeBegin: () => {
      if (armed) before = dumpDatabase(path);
    },
    afterStatement: () => {
      if (!armed) return;
      statements += 1;
      if (statements === failAt) fail();
    },
    beforeCommit: () => {
      if (armed && failAt === "commit") {
        armed = false; // one transaction only
        fail();
      }
    },
  };
  const fixture = withHooks(fixtureRegistry());
  const store = Store.open({ path, registry: fixture.registry, ports: fakePorts(5), hooks });
  await commitWrites(store, createTask("task_a"));
  const id = await operation.setup(store, fixture);
  await operation
    .run(store, id, {
      arm: () => {
        before = dumpDatabase(path);
        armed = true;
      },
    })
    .catch(() => undefined);
  const partial = failAt !== undefined && store.health === "read_only" && dumpDatabase(path) !== before;
  store.close();
  return { statements, partial };
}

/**
 * For each operation: fault points 1..n and COMMIT, and partial commits found. A fault ends the
 * store's writes (read-only), so a multi-transaction operation stops at its first failing one and
 * the database must still equal its content when that transaction began.
 */
export async function faultMatrix(): Promise<OperationReport[]> {
  const reports: OperationReport[] = [];
  for (const operation of OPERATIONS) {
    const { statements } = await attempt(operation, undefined);
    let partialCommits = 0;
    for (const failAt of [...Array.from({ length: statements }, (_, i) => i + 1), "commit" as const]) {
      if ((await attempt(operation, failAt)).partial) partialCommits += 1;
    }
    reports.push({ name: operation.name, points: statements + 1, partialCommits });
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
    try {
      Store.open({ path, registry: second.registry, ports: fakePorts(), hooks: { volatileForTests: true } }).close();
    } catch {
      // migration_failed is the expected refusal; what matters is the content below.
    }
    if (dumpDatabase(path) !== before) partialCommits += 1;
  }
  return { name: "migration", points: MIGRATION_STATEMENTS.length, partialCommits };
}
