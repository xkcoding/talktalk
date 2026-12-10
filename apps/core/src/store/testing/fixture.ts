// Test fixture module for the store's own tests: one `task` entity table, one effect type per
// class, a precondition kind, a fact resolver and a timer kind — registered exactly the way a
// consuming change (C9–C13) would register its own. Executors record every call in `log`.
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { EffectId } from "@talktalk/protocol";

import { fakePorts, type FakePorts } from "../../kernel/fakes.ts";
import type { Ports } from "../../kernel/ports.ts";
import { isRecord } from "../record.ts";
import { Registry, type EffectView, type ExecutorResult, type ProbeOutcome } from "../registry.ts";
import { entityTableSql } from "../schema.ts";
import type { StoreHooks } from "../sql.ts";
import { Store } from "../store.ts";
import type { CommitOutcome, EffectSpec, JsonValue, Precondition, Writes } from "../types.ts";

export const FX = {
  idempotent: "fx.idempotent",
  probeable: "fx.probeable",
  once: "fx.once",
  unregistered: "x.unregistered",
} as const;
export const DEADLINE_MS = 1_000;

export interface Execution {
  readonly id: EffectId;
  readonly type: string;
  readonly dedupeKey: string;
  readonly epoch: number;
}

export interface FixtureControls {
  /** What executors return (default `completed`). */
  outcome: (effect: EffectView) => ExecutorResult | Promise<ExecutorResult>;
  /** What the probe returns (default `confirmed`). */
  probe: (effect: EffectView) => ProbeOutcome | Promise<ProbeOutcome>;
  /** Called on every executor run (the child process appends to a file here). */
  onExecute?: (execution: Execution) => void;
}

export interface Fixture {
  readonly registry: Registry;
  readonly log: Execution[];
  readonly controls: FixtureControls;
}

export function fixtureRegistry(): Fixture {
  const registry = new Registry();
  const log: Execution[] = [];
  const controls: FixtureControls = {
    outcome: () => ({ kind: "completed" }),
    probe: () => ({ kind: "confirmed", ref: "probe:ok" }),
  };
  registry.registerMigrations("fixture", [{ version: 1, sql: entityTableSql("fixture_tasks") }]);
  registry.registerEntity({ entity: "task", table: "fixture_tasks", topic: "tasks" });
  registry.registerEffect({
    type: FX.idempotent,
    class: "idempotent",
    deadlineMs: DEADLINE_MS,
    retry: { maxAttempts: 3, backoffMs: 100 },
  });
  registry.registerEffect({
    type: FX.probeable,
    class: "probeable",
    deadlineMs: DEADLINE_MS,
    probe: { run: async (view) => controls.probe(view), maxErrors: 3, backoffMs: 50 },
  });
  registry.registerEffect({
    type: FX.once,
    class: "once",
    deadlineMs: DEADLINE_MS,
    onUnknown: (_ctx, row) => ({
      audit: [
        {
          entity: "attention",
          id: `unknown:${row.id}`,
          to: "open",
          decider: "rule:fixture.unknown",
          refs: { outboxId: row.id },
        },
      ],
    }),
  });
  for (const type of Object.values(FX)) {
    registry.registerExecutor(type, async (view) => {
      const execution = { id: view.id, type: view.type, dedupeKey: view.dedupeKey, epoch: view.claimEpoch };
      log.push(execution);
      controls.onExecute?.(execution);
      return controls.outcome(view);
    });
  }
  registry.registerPrecondition("fixture.generation", (ctx, ref, expected) => {
    const generation = ctx.get("task", ref)?.fields["generation"];
    return generation === expected
      ? { ok: true }
      : { ok: false, detail: `generation is ${JSON.stringify(generation)}` };
  });
  registry.registerResolver(FX.once, (_ctx, row, fact) =>
    typeof fact === "object" && fact !== null && Reflect.get(fact, "ackFor") === row.id
      ? { confirmed: true, outcome: "done", ref: `ack:${row.id}` }
      : { confirmed: false },
  );
  registry.registerTimerHandler("fixture", (_ctx, timer) => ({
    audit: [{ entity: "fixture", id: timer.subject, to: "expired", decider: "rule:fixture.timer" }],
  }));
  return { registry, log, controls };
}

export const tempDb = (name = "core.db"): string => path.join(mkdtempSync(path.join(tmpdir(), "store-")), name);

export interface TestStore extends Fixture {
  readonly store: Store;
  readonly ports: Ports;
  readonly path: string;
}

export function openFixtureStore(
  options: {
    readonly path?: string;
    readonly ports?: Ports;
    readonly hooks?: StoreHooks;
    readonly fixture?: Fixture;
    readonly volatile?: boolean;
  } = {},
): TestStore & { readonly ports: Ports } {
  const fixture = options.fixture ?? fixtureRegistry();
  const ports = options.ports ?? fakePorts();
  const file = options.path ?? tempDb();
  const hooks = { ...options.hooks, volatileForTests: options.volatile ?? false };
  return { ...fixture, ports, path: file, store: Store.open({ path: file, registry: fixture.registry, ports, hooks }) };
}

export function fakeStore(
  seed = 1,
  options: {
    readonly volatile?: boolean;
    readonly hooks?: StoreHooks;
    readonly path?: string;
    readonly fixture?: Fixture;
  } = {},
) {
  const ports: FakePorts = fakePorts(seed);
  return { ...openFixtureStore({ ...options, ports }), ports };
}

/** Commit a handler that always returns `writes` (and `result`). */
export async function commitWrites(
  store: Store,
  writes: Writes,
  name = "test.command",
  result: JsonValue = null,
): Promise<CommitOutcome<JsonValue>> {
  return store.commit(
    { commandId: store.ports.ids.id("cmd"), name, args: { n: store.ports.ids.next() }, actor: "code:test" },
    () => ({ result, ...writes }),
  );
}

export const createTask = (id: string, generation = 1): Writes => ({
  changes: [{ op: "insert", entity: "task", id, state: "queued", fields: { generation }, decider: "rule:test.create" }],
});

export function effect(
  type: string,
  dedupeKey: string,
  extra: { serialKey?: string; preconditions?: Precondition[] } = {},
): EffectSpec {
  return { type, payload: { ref: dedupeKey }, dedupeKey, ...extra };
}

/** Enqueue one effect; returns its id. */
export async function enqueue(store: Store, spec: EffectSpec): Promise<EffectId> {
  const id = spec.id ?? store.ports.ids.id("effect");
  const outcome = await commitWrites(store, { effects: [{ ...spec, id }] }, "test.enqueue");
  if (!outcome.ok) throw new Error(`enqueue failed: ${outcome.error.message}`);
  return id;
}

/** A side connection for inspecting the file; no fsync, so closing it (a WAL checkpoint) stays cheap. */
function inspector(file: string): Database {
  const db = new Database(file, { create: false, strict: true });
  db.run("PRAGMA synchronous = OFF");
  return db;
}

/** Run a read query on the database file through a separate connection (tests inspect it directly). */
export function query(file: string, sql: string, ...params: (string | number)[]): Readonly<Record<string, unknown>>[] {
  const db = inspector(file);
  try {
    return db
      .query(sql)
      .all(...params)
      .filter(isRecord);
  } finally {
    db.close();
  }
}

/** Write directly to the file through a separate connection (to set up states the API cannot reach). */
export function exec(file: string, sql: string, ...params: (string | number)[]): void {
  const db = inspector(file);
  try {
    db.query(sql).run(...params);
  } finally {
    db.close();
  }
}

export function count(file: string, table: string, where = "1 = 1", ...params: (string | number)[]): number {
  return Number(query(file, `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params)[0]?.["n"] ?? 0);
}
