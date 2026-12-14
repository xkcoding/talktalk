// Registration interfaces (design.md "Interfaces provided"): modules register migrations,
// entities, effect types, executors, precondition kinds, fact resolvers, timer handlers, recovery
// hooks and persist filters here, from their own directories, without editing `store/`.
import { isEntityId, type EntityId } from "@talktalk/protocol";

import { validateMigrationSet, type Migration, type MigrationSet } from "./migrate.ts";
import { assertTableName, STORE_NAMESPACE } from "./schema.ts";
import type {
  EffectClass,
  UnattendedUnknown,
  ReadContext,
  JsonValue,
  OutboxRow,
  RecoveryContext,
  TimerRow,
  Writes,
} from "./types.ts";

export interface EntityDescriptor {
  readonly entity: EntityId;
  /** A table created by the module's migration with `entityTableSql(table)`. */
  readonly table: string;
  /** Snapshot / change-stream topic the rows belong to. */
  readonly topic: string;
}

export interface RecordKindDescriptor {
  /** `<namespace>.<name>`; `namespace` is a migration namespace the module registered. */
  readonly kind: string;
  /** A table created by the module's migration with `recordTableSql(table)`. */
  readonly table: string;
  /** Snapshot / change-stream topic; without one the records never leave the core. */
  readonly topic?: string;
}

const RECORD_KIND = /^([a-z][a-z0-9_]*)\.[a-z][a-z0-9_]*$/;

export interface EffectView {
  readonly id: OutboxRow["id"];
  readonly type: string;
  readonly payload: JsonValue;
  readonly dedupeKey: string;
  readonly claimEpoch: number;
  readonly attempt: number;
}

export type ExecutorResult =
  | { readonly kind: "completed"; readonly value?: JsonValue }
  | { readonly kind: "failed"; readonly error?: JsonValue }
  | { readonly kind: "ambiguous"; readonly detail?: JsonValue };

export type Executor = (effect: EffectView) => Promise<ExecutorResult>;

export type ProbeOutcome =
  | { readonly kind: "confirmed"; readonly ref?: string }
  | { readonly kind: "not_confirmed" }
  | { readonly kind: "probe_error"; readonly detail?: string };

interface ProbeRegistration {
  /** Read-only check whether the effect happened. */
  readonly run: (effect: EffectView) => Promise<ProbeOutcome>;
  /** Probe errors tolerated before the row becomes `unknown`. */
  readonly maxErrors: number;
  readonly backoffMs?: number;
}

interface RetryPolicy {
  /** Total executor runs, including the first. */
  readonly maxAttempts: number;
  /** Delay before run n+1 is `backoffMs * 2^(n-1)`. */
  readonly backoffMs: number;
}

/** Module hooks run in the same transaction as the outbox change they react to. */
export type OutboxHook = (ctx: ReadContext, row: OutboxRow) => Writes;
export type ResultHook = (ctx: ReadContext, row: OutboxRow, result: ExecutorResult) => Writes;

export interface EffectRegistration {
  readonly type: string;
  readonly class: EffectClass;
  readonly deadlineMs: number;
  /** Only `idempotent` types may retry after `failed`. */
  readonly retry?: RetryPolicy;
  /** Required for `probeable`. */
  readonly probe?: ProbeRegistration;
  /** Validated after the send gate succeeds, committed atomically with in_flight. */
  readonly onInFlight?: OutboxHook;
  /** Raise the owner-facing item for an `unknown` row (C10). */
  readonly onUnknown?: OutboxHook;
  /** Interpret an accepted result (`completed` / `failed`). */
  readonly onResult?: ResultHook;
}

export type PreconditionCheck = (
  ctx: ReadContext,
  ref: string,
  expected: JsonValue,
) => { readonly ok: true } | { readonly ok: false; readonly detail: string };

type FactResolution =
  | { readonly confirmed: true; readonly outcome: "done" | "failed"; readonly ref: string }
  | { readonly confirmed: false };

export type FactResolver = (ctx: ReadContext, row: OutboxRow, fact: JsonValue) => FactResolution;
export type TimerHandler = (ctx: ReadContext, timer: TimerRow) => Writes;
export type RecoveryHook = (ctx: RecoveryContext) => void | Promise<void>;

/**
 * One state-row transition inside a transaction: an insert (`from: null`), a delete (`to: null`), or
 * an update that changed `state`, `reason` or a top-level field. `version` is the row's version after the change (the
 * removed row's last version for a delete).
 */
export interface Transition {
  readonly entity: EntityId;
  readonly id: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly fromReason: string | null;
  readonly reason: string | null;
  readonly version: number;
  readonly decider: string;
  /**
   * Sorted top-level field keys whose JSON value changed: every key of the inserted fields for an
   * insert, `[]` for a delete or an update with identical fields. An update with the same state and
   * reason is a transition only when this is non-empty (change store-observer-field-updates).
   */
  readonly fieldsChanged: readonly string[];
}

/**
 * Called inside the transaction for every transition; returns writes applied in the same transaction
 * (checked like a command's). Deterministic, no I/O; throwing aborts the commit (`observer_failed`).
 */
export type TransitionObserver = (ctx: ReadContext, transition: Transition) => Writes | undefined;
export type UnknownFallback = (unknown: UnattendedUnknown) => void;

/** True when `value` contains a secret. Called on every string the store writes. */
export type PersistFilter = (value: string) => boolean;

/** Re-runs of an `idempotent` row after an ambiguous outcome when it declares no retry policy. */
export const DEFAULT_IDEMPOTENT_ATTEMPTS = 3;

function setOnce<V>(map: Map<string, V>, key: string, value: V, what: string): void {
  if (map.has(key)) throw new TypeError(`${what} "${key}" is already registered`);
  map.set(key, value);
}

export class Registry {
  readonly #migrations: MigrationSet[] = [];
  readonly #entities = new Map<string, EntityDescriptor>();
  readonly #records = new Map<string, RecordKindDescriptor>();
  readonly #effects = new Map<string, EffectRegistration>();
  readonly #executors = new Map<string, Executor>();
  readonly #preconditions = new Map<string, PreconditionCheck>();
  readonly #resolvers = new Map<string, FactResolver>();
  readonly #timers = new Map<string, TimerHandler>();
  readonly #recovery: { name: string; order: number; fn: RecoveryHook }[] = [];
  readonly #filters: PersistFilter[] = [];
  readonly #observers: { readonly name: string; readonly fn: TransitionObserver }[] = [];
  readonly #fallbacks: UnknownFallback[] = [];
  #unattended: (() => readonly UnattendedUnknown[]) | undefined;

  registerMigrations(namespace: string, migrations: readonly Migration[]): void {
    if (namespace === STORE_NAMESPACE || this.#migrations.some((set) => set.namespace === namespace)) {
      throw new TypeError(`migration namespace "${namespace}" is already registered`);
    }
    const set = { namespace, migrations };
    validateMigrationSet(set);
    this.#migrations.push(set);
  }

  registerEntity(descriptor: EntityDescriptor): void {
    if (!isEntityId(descriptor.entity)) throw new TypeError(`"${String(descriptor.entity)}" is not a protocol entity`);
    assertTableName(descriptor.table);
    setOnce(this.#entities, descriptor.entity, descriptor, "entity");
  }

  /** A module-owned row kind written through `Writes.records` (design.md D3 of core-store-extensions). */
  registerRecordKind(descriptor: RecordKindDescriptor): void {
    const namespace = RECORD_KIND.exec(descriptor.kind)?.[1];
    if (namespace === undefined) {
      throw new TypeError(
        `record kind "${descriptor.kind}" must be "<namespace>.<name>" (lowercase, digits, underscore)`,
      );
    }
    if (!this.#migrations.some((set) => set.namespace === namespace)) {
      throw new TypeError(`record kind "${descriptor.kind}": migration namespace "${namespace}" is not registered`);
    }
    assertTableName(descriptor.table);
    setOnce(this.#records, descriptor.kind, descriptor, "record kind");
  }

  registerEffect(registration: EffectRegistration): void {
    if (registration.class === "probeable" && registration.probe === undefined) {
      throw new TypeError(`probeable effect "${registration.type}" needs a probe`);
    }
    if (registration.retry !== undefined && registration.class !== "idempotent") {
      throw new TypeError(`only idempotent effects may retry ("${registration.type}" is ${registration.class})`);
    }
    if (!(registration.deadlineMs > 0)) throw new TypeError(`effect "${registration.type}" needs a deadline`);
    setOnce(this.#effects, registration.type, registration, "effect type");
  }

  registerExecutor(type: string, executor: Executor): void {
    setOnce(this.#executors, type, executor, "executor");
  }

  registerPrecondition(kind: string, check: PreconditionCheck): void {
    if (kind.startsWith("store."))
      throw new TypeError(`precondition kind "${kind}": the store.* namespace is reserved`);
    setOnce(this.#preconditions, kind, check, "precondition kind");
  }

  registerResolver(type: string, resolver: FactResolver): void {
    setOnce(this.#resolvers, type, resolver, "resolver");
  }

  registerTimerHandler(kind: string, handler: TimerHandler): void {
    setOnce(this.#timers, kind, handler, "timer kind");
  }

  registerRecoveryHook(name: string, order: number, fn: RecoveryHook): void {
    if (this.#recovery.some((hook) => hook.name === name))
      throw new TypeError(`recovery hook "${name}" is already registered`);
    this.#recovery.push({ name, order, fn });
  }

  registerPersistFilter(filter: PersistFilter): void {
    this.#filters.push(filter);
  }

  /** Observers run in registration order (design.md D4 of core-store-extensions). */
  registerTransitionObserver(name: string, observer: TransitionObserver): void {
    if (this.#observers.some((entry) => entry.name === name))
      throw new TypeError(`transition observer "${name}" is already registered`);
    this.#observers.push({ name, fn: observer });
  }

  transitionObservers(): readonly { readonly name: string; readonly fn: TransitionObserver }[] {
    return this.#observers;
  }

  /**
   * Observe every row that became `unknown` without its module's onUnknown hook having run (no hook,
   * a hook that threw or whose writes were refused, the worker's effect.unrecordable, recovery's
   * fallback), after that transaction committed, so the owner still gets an item (C10).
   */
  registerUnknownFallback(observer: UnknownFallback): void {
    this.#fallbacks.push(observer);
    // Every row still unattended in an open store is delivered now (e.g. ones recovery produced).
    for (const unknown of this.#unattended?.() ?? []) observer(unknown);
  }

  /**
   * The open store's durable list of unattended unknowns. Attaching delivers it to every observer
   * already registered (at-least-once: an unacknowledged row is delivered again on every start).
   */
  attachUnattended(source: (() => readonly UnattendedUnknown[]) | undefined): void {
    this.#unattended = source;
    for (const unknown of source?.() ?? []) for (const observer of this.#fallbacks) observer(unknown);
  }

  unknownFallbacks(): readonly UnknownFallback[] {
    return this.#fallbacks;
  }

  // ─── Lookups used by the store ───

  migrationSets(): readonly MigrationSet[] {
    return this.#migrations;
  }

  entity(entity: string): EntityDescriptor | undefined {
    return this.#entities.get(entity);
  }

  entitiesForTopic(topic: string): readonly EntityDescriptor[] {
    return [...this.#entities.values()].filter((descriptor) => descriptor.topic === topic);
  }

  recordKind(kind: string): RecordKindDescriptor | undefined {
    return this.#records.get(kind);
  }

  recordKindsForTopic(topic: string): readonly RecordKindDescriptor[] {
    return [...this.#records.values()].filter((descriptor) => descriptor.topic === topic);
  }

  effect(type: string): EffectRegistration | undefined {
    return this.#effects.get(type);
  }

  /** An effect type without a registration is executed and recovered as `once` (INV-OUTBOX-007). */
  effectClass(type: string): EffectClass {
    return this.#effects.get(type)?.class ?? "once";
  }

  executor(type: string): Executor | undefined {
    return this.#executors.get(type);
  }

  precondition(kind: string): PreconditionCheck | undefined {
    return this.#preconditions.get(kind);
  }

  resolver(type: string): FactResolver | undefined {
    return this.#resolvers.get(type);
  }

  timerHandler(kind: string): TimerHandler | undefined {
    return this.#timers.get(kind);
  }

  recoveryHooks(): readonly { readonly name: string; readonly fn: RecoveryHook }[] {
    return this.#recovery.toSorted((a, b) => a.order - b.order || (a.name < b.name ? -1 : 1));
  }

  persistFilters(): readonly PersistFilter[] {
    return this.#filters;
  }
}
