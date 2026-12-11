// The store (change core-store-outbox): one writer connection, `commit()` with receipts, the change
// stream published only after commit (INV-STORE-005, INV-OUTBOX-001), snapshots from a separate
// read connection, durable timers, outbox access and store health.
import type { Database } from "bun:sqlite";

import { isIdOf, type Cancel, type CommandId, type EffectId } from "@talktalk/protocol";

import type { Ports } from "../kernel/ports.ts";
import { applyWrites } from "./apply.ts";
import type { WriteScope } from "./audit.ts";
import { runCommand, type InternalHandler } from "./commit.ts";
import { failure, StoreError, toWireError } from "./errors.ts";
import { migrate, verifyMigrations, type MigrationReport } from "./migrate.ts";
import { openDatabase, openReader, type OpenedDatabase } from "./open.ts";
import { acknowledgeHandler, factHandler, resolveHandler } from "./outbox-rules.ts";
import { Outbox } from "./outbox.ts";
import { parseJsonObject, Rec } from "./record.ts";
import { listRecords } from "./records.ts";
import type { Registry } from "./registry.ts";
import { createReadContext, decodeState, listArmedTimers, listUnattended, readTimer } from "./rows.ts";
import { STORE_MIGRATIONS, STORE_NAMESPACE } from "./schema.ts";
import { Sql, type StoreHooks } from "./sql.ts";
import { timerCommandId, timerFiredHandler } from "./timers.ts";
import { OUTBOX_TOPIC, OWNER, type UnattendedUnknown } from "./types.ts";
import type {
  AuditRow,
  ChangeEvent,
  Command,
  CommitOutcome,
  Handler,
  JsonValue,
  ReadContext,
  Snapshot,
  StoreHealth,
  TimerOp,
} from "./types.ts";
import { Writer } from "./writer.ts";
import type { Applied, InternalWrites } from "./writes.ts";

export interface StoreOptions {
  /** Database file inside the control directory. */
  readonly path: string;
  readonly registry: Registry;
  readonly ports: Ports;
  /** Test-only (design.md D12). */
  readonly hooks?: StoreHooks;
}

type Listener = (event: ChangeEvent) => void;

/** Delay before a timer firing refused by a busy writer is tried again. */
const TIMER_RETRY_MS = 1_000;

export class Store {
  readonly path: string;
  readonly registry: Registry;
  readonly ports: Ports;
  readonly outbox: Outbox;
  readonly migrations: MigrationReport;
  readonly #hooks: StoreHooks;
  readonly #opened: OpenedDatabase;
  readonly #writer: Writer;
  readonly #reader: Database;
  readonly #subscribers = new Map<Listener, ReadonlySet<string>>();
  readonly #committed = new Set<() => void>();
  readonly #timers = new Map<string, Cancel>();
  readonly #background = new Set<Promise<unknown>>();
  readonly #backgroundErrors: unknown[] = [];
  #bootId: string | null = null;
  #closed = false;

  private constructor(options: StoreOptions, opened: OpenedDatabase, writer: Writer, report: MigrationReport) {
    this.path = options.path;
    this.registry = options.registry;
    this.ports = options.ports;
    this.migrations = report;
    this.#hooks = options.hooks ?? {};
    this.#opened = opened;
    this.#writer = writer;
    this.#reader = openReader(options.path);
    this.outbox = new Outbox({
      writer,
      registry: options.registry,
      clock: options.ports.clock,
      newId: (prefix) => options.ports.ids.id(prefix),
      bootId: () => this.#bootId,
    });
    // Unacknowledged hookless unknowns are delivered to fallback observers now and on registration.
    options.registry.attachUnattended(() => (this.#closed ? [] : this.unattended()));
  }

  /** Open, check integrity, migrate (spec "Restart recovery" steps 1–2). Recovery runs separately. */
  static open(options: StoreOptions): Store {
    const hooks = options.hooks ?? {};
    const sets = [{ namespace: STORE_NAMESPACE, migrations: STORE_MIGRATIONS }, ...options.registry.migrationSets()];
    const opened = openDatabase(options.path, hooks, (db) => verifyMigrations(db, sets));
    try {
      const { clock } = options.ports;
      const report = migrate(opened.db, sets, { path: options.path, nowMs: clock.wallMs(), at: clock.now() });
      const writer = new Writer(new Sql(opened.db, hooks), hooks, options.ports.scheduler);
      return new Store(options, opened, writer, report);
    } catch (error) {
      opened.close();
      throw error;
    }
  }

  get bootId(): string | null {
    return this.#bootId;
  }

  get health(): StoreHealth {
    return this.#writer.health;
  }

  onHealth(listener: (health: StoreHealth) => void): () => void {
    return this.#writer.onHealth(listener);
  }

  /** Called after every commit that enqueued or changed outbox rows (workers wake on it). */
  onCommitted(listener: () => void): () => void {
    this.#committed.add(listener);
    return () => this.#committed.delete(listener);
  }

  subscribe(topics: readonly string[], listener: Listener): () => void {
    this.#subscribers.set(listener, new Set(topics));
    return () => this.#subscribers.delete(listener);
  }

  /** Run one command in one transaction; publish and wake only after it committed. */
  async commit<R extends JsonValue>(command: Command, handler: Handler<R>): Promise<CommitOutcome<R>> {
    return this.commitInternal(command, handler);
  }

  async commitInternal<R extends JsonValue>(command: Command, handler: InternalHandler<R>): Promise<CommitOutcome<R>> {
    if (!isIdOf("cmd", command.commandId)) {
      return {
        ok: false,
        error: failure("invalid_args", `"${String(command.commandId)}" is not a command id`),
        duplicate: false,
      };
    }
    try {
      const run = await this.#writer.run(command.name, () => runCommand(this.#env(), command, handler));
      this.#hooks.afterCommit?.();
      if (run.applied !== undefined) this.#afterCommit(run.applied);
      return run.outcome;
    } catch (error) {
      if (error instanceof StoreError) return { ok: false, error: error.toFailure(), duplicate: false };
      throw error;
    }
  }

  /** A store-internal transaction without a receipt (recovery steps, maintenance). */
  async transact<T>(
    label: string,
    actor: string,
    body: (scope: WriteScope, ctx: ReadContext) => { value: T; writes?: InternalWrites },
  ): Promise<T> {
    const result = await this.#writer.run(label, () => {
      const scope = this.#scope(actor);
      const { value, writes } = body(scope, createReadContext(scope));
      return { value, applied: writes === undefined ? undefined : applyWrites(scope, writes) };
    });
    if (result.applied !== undefined) this.#afterCommit(result.applied);
    return result.value;
  }

  /** `effect.resolve` (owner only) for an `unknown` row. */
  async resolveEffect(commandId: CommandId, actor: string, outboxId: EffectId, outcome: "done" | "failed") {
    return this.commitInternal(
      { commandId, name: "effect.resolve", args: { outboxId, outcome }, actor },
      resolveHandler(outboxId, outcome),
    );
  }

  /** `effect.fact`: a registered resolver's confirmed fact for an `unknown` row. */
  async presentFact(commandId: CommandId, actor: string, outboxId: EffectId, fact: JsonValue) {
    return this.commitInternal(
      { commandId, name: "effect.fact", args: { outboxId, fact }, actor },
      factHandler(this.registry, outboxId, fact),
    );
  }

  /** Unacknowledged unattended unknowns (refs only), oldest first. */
  unattended(): UnattendedUnknown[] {
    return listUnattended(this.#writer.sql);
  }

  /** The owning module raised its item for a hookless unknown: clear the durable marker. */
  async acknowledgeUnattended(commandId: CommandId, actor: string, outboxId: EffectId) {
    return this.commitInternal(
      { commandId, name: "outbox.acknowledge_unattended", args: { outboxId }, actor },
      acknowledgeHandler(outboxId),
    );
  }

  /** Rows of `topics` and the highest audit sequence they reflect, from one read transaction. */
  snapshot(topics: readonly string[]): Snapshot {
    const reader = this.#reader;
    const read = {
      all: (sql: string, ...params: (string | number)[]) =>
        reader
          .query(sql)
          .all(...params)
          .map((row) => new Rec(row)),
    };
    reader.run("BEGIN");
    try {
      const seq = new Rec(reader.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM audit").get()).num("seq");
      const rows = topics.flatMap((topic) =>
        this.registry
          .entitiesForTopic(topic)
          .flatMap((descriptor) =>
            read.all(`SELECT * FROM ${descriptor.table} ORDER BY id`).map((row) => decodeState(descriptor.entity, row)),
          ),
      );
      const records = topics.flatMap((topic) =>
        this.registry.recordKindsForTopic(topic).flatMap(({ kind }) => listRecords(read, this.registry, kind)),
      );
      const unattended = topics.includes(OUTBOX_TOPIC) ? listUnattended(read) : [];
      return { asOf: this.ports.clock.now(), seq, rows, records, unattended };
    } finally {
      reader.run("COMMIT");
    }
  }

  /** The audit trail of one entity row, oldest first (read connection). */
  auditTrail(entity: string, id: string): AuditRow[] {
    return this.#reader
      .query("SELECT * FROM audit WHERE entity = ? AND entity_id = ? ORDER BY seq")
      .all(entity, id)
      .map((row) => {
        const rec = new Rec(row);
        return {
          seq: rec.num("seq"),
          at: rec.str("at"),
          commandId: rec.strOrNull("command_id"),
          actor: rec.str("actor"),
          entity: rec.str("entity"),
          id: rec.str("entity_id"),
          from: rec.strOrNull("from_state"),
          to: rec.strOrNull("to_state"),
          reason: rec.strOrNull("reason"),
          decider: rec.str("decider"),
          refs: parseJsonObject(rec.str("refs")),
        };
      });
  }

  /** The owner's way out of read-only mode: a probe write that must commit (design.md D13). */
  leaveReadOnly(actor: string): StoreHealth {
    if (actor !== OWNER) throw new StoreError("not_permitted", "only the owner may leave read-only mode");
    try {
      this.#writer.probe(this.ports.clock.now());
    } catch (error) {
      throw new StoreError("store_unavailable", "probe write failed; still read-only", {}, { cause: error });
    }
    // Writes work again: timers that came due meanwhile fire, workers resume claiming.
    this.rearmTimers();
    for (const listener of this.#committed) listener();
    return this.#writer.health;
  }

  setBoot(bootId: string): void {
    this.#bootId = bootId;
  }

  /** Schedule every armed timer from its persisted due time (fires at once if overdue). */
  rearmTimers(): number {
    const armed = listArmedTimers(this.#writer.sql);
    for (const timer of armed) this.#schedule(timer.id, timer.dueAt);
    return armed.length;
  }

  /** Resolves when background work started by the store (timer firings) has settled; rethrows its first error. */
  async settled(): Promise<void> {
    while (this.#background.size > 0) await Promise.allSettled(this.#background);
    const [first] = this.#backgroundErrors.splice(0);
    if (first !== undefined) throw first;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.registry.attachUnattended(undefined);
    for (const cancel of this.#timers.values()) cancel();
    this.#timers.clear();
    this.#reader.close();
    this.#opened.close();
  }

  #env() {
    const { clock, ids } = this.ports;
    return {
      sql: this.#writer.sql,
      registry: this.registry,
      nowMs: clock.wallMs(),
      at: clock.now(),
      newId: ids.id.bind(ids),
      bootId: this.#bootId,
    } as const;
  }

  #scope(actor: string): WriteScope {
    return { ...this.#env(), commandId: null, actor };
  }

  #afterCommit(applied: Applied): void {
    this.#publish(applied.events);
    this.#applyTimerOps(applied.timers);
    for (const unknown of applied.unattended) {
      for (const observer of this.registry.unknownFallbacks()) {
        try {
          observer(unknown);
        } catch (error) {
          this.#backgroundErrors.push(error);
        }
      }
    }
    if (applied.effects > 0) for (const listener of this.#committed) listener();
  }

  #publish(events: readonly ChangeEvent[]): void {
    for (const event of events.toSorted((a, b) => a.seq - b.seq)) {
      for (const [listener, topics] of this.#subscribers) {
        if (!topics.has(event.topic)) continue;
        try {
          listener(event);
        } catch (error) {
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    }
  }

  #applyTimerOps(ops: readonly TimerOp[]): void {
    for (const op of ops) {
      this.#timers.get(op.id)?.();
      this.#timers.delete(op.id);
      if (op.op === "arm") this.#schedule(op.id, op.dueAt);
    }
  }

  #schedule(timerId: string, dueAt: number): void {
    this.#timers.get(timerId)?.();
    const delay = Math.max(0, dueAt - this.ports.clock.wallMs());
    this.#timers.set(
      timerId,
      this.ports.scheduler.after(delay, () => {
        this.#timers.delete(timerId);
        const firing = this.#fire(timerId).catch((error: unknown) => {
          this.#backgroundErrors.push(error);
        });
        this.#background.add(firing);
        void firing.then(() => this.#background.delete(firing));
      }),
    );
  }

  async #fire(timerId: string): Promise<void> {
    if (this.#closed) return;
    const timer = readTimer(this.#writer.sql, timerId);
    if (timer === undefined || !timer.armed || timer.fired) return;
    if (timer.dueAt > this.ports.clock.wallMs()) {
      this.#schedule(timerId, timer.dueAt);
      return;
    }
    const { generation } = timer;
    const command = {
      commandId: timerCommandId(timerId, generation),
      name: "timer.fired",
      args: { timerId, generation },
      actor: "code:store.timers",
    };
    const outcome = await this.commitInternal(command, timerFiredHandler(this.registry, timerId, generation));
    if (outcome.ok) return;
    // Read-only: leaveReadOnly() re-arms. Busy, or re-armed later while this firing waited: try again.
    if (outcome.error.code === "store_unavailable") return;
    if (outcome.error.code === "store_busy" || outcome.error.code === "conflict") {
      const current = readTimer(this.#writer.sql, timerId);
      if (current?.armed === true && !current.fired)
        this.#schedule(timerId, Math.max(current.dueAt, this.ports.clock.wallMs() + TIMER_RETRY_MS));
      return;
    }
    throw new Error(`timer ${timerId}: ${toWireError(outcome.error).message}`);
  }
}
