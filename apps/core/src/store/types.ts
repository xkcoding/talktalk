// Public types of the store contract (change core-store-outbox, design.md D1, D4–D9). Consuming
// modules (C5, C7, C9–C13) import these; the store never knows their domain tables.
import type { BootId, CommandId, EffectId, EntityId, Id, IdPrefix, Timestamp } from "@talktalk/protocol";

import type { Failure } from "./errors.ts";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };
/**
 * A state-row update's shallow merge patch: a key set to `undefined` is removed from the row's fields
 * (change store-observer-field-updates). Stored rows are always `JsonObject`.
 */
export type FieldPatch = { readonly [key: string]: JsonValue | undefined };

/** The owner's actor id; every other actor is a code path (`code:<path>`) or a module (`module:<id>`). */
export const OWNER = "owner";

export interface Command {
  readonly commandId: CommandId;
  readonly name: string;
  readonly args: JsonValue;
  readonly actor: string;
}

/** A row of a registered state-table entity (`{state, since, reason?, asOf, version}` + fields). */
export interface StateRow {
  readonly entity: EntityId;
  readonly id: string;
  readonly version: number;
  readonly state: string;
  readonly since: Timestamp;
  readonly reason?: string;
  readonly asOf: Timestamp;
  readonly fields: JsonObject;
}

/**
 * A row of a module-owned record kind (`<namespace>.<name>`, e.g. `attention.item`): versioned and
 * audited like a state row, but without a protocol state machine (the module keeps any status in
 * `fields`). Registered with `registry.registerRecordKind`.
 */
export interface RecordRow {
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly asOf: Timestamp;
  readonly fields: JsonObject;
}

/** A write to a record: `insert` (version 1), `update` (CAS, shallow merge of fields), `delete` (CAS). */
export type RecordOp =
  | {
      readonly op: "insert";
      readonly kind: string;
      readonly id: string;
      readonly fields?: JsonObject;
      readonly decider: string;
      readonly refs?: JsonObject;
    }
  | {
      readonly op: "update";
      readonly kind: string;
      readonly id: string;
      readonly expectedVersion: number;
      readonly fields: JsonObject;
      readonly decider: string;
      readonly refs?: JsonObject;
    }
  | {
      readonly op: "delete";
      readonly kind: string;
      readonly id: string;
      readonly expectedVersion: number;
      readonly decider: string;
      readonly refs?: JsonObject;
    };

export const EFFECT_CLASSES = ["idempotent", "probeable", "once"] as const;
export type EffectClass = (typeof EFFECT_CLASSES)[number];

export const OUTBOX_STATUSES = ["pending", "claimed", "in_flight", "done", "failed", "unknown", "superseded"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** A send-gate entry: `kind` is registered by its owning module (design.md D5). */
export interface Precondition {
  readonly kind: string;
  readonly ref: string;
  readonly expected: JsonValue;
}

export interface OutboxRow {
  readonly id: EffectId;
  readonly type: string;
  readonly class: EffectClass;
  readonly payload: JsonValue;
  readonly dedupeKey: string;
  readonly serialKey: string | null;
  readonly preconditions: readonly Precondition[];
  readonly subject: string | null;
  readonly status: OutboxStatus;
  /** `probe`: the effect may have happened; only its read-only probe runs (never the executor). */
  readonly phase: "run" | "probe";
  readonly claimEpoch: number;
  readonly leaseUntil: number | null;
  readonly attempts: number;
  readonly probeErrors: number;
  readonly nextAt: number;
  readonly createdSeq: number;
  readonly reason: string | null;
  readonly result: JsonValue;
  readonly evidence: readonly JsonValue[];
}

export interface TimerRow {
  readonly id: string;
  readonly kind: string;
  readonly subject: string;
  readonly dueAt: number;
  readonly armed: boolean;
  readonly fired: boolean;
  /** Incremented by every arm. */
  readonly generation: number;
}

export interface LeaseRow {
  readonly name: string;
  readonly holder: string | null;
  readonly epoch: number;
  readonly until: number;
}

/** Read access inside the current transaction. Handlers and hooks never write; they return writes. */
export interface ReadContext {
  /** Transaction time (fake or wall clock). */
  readonly nowMs: number;
  readonly at: Timestamp;
  get(entity: EntityId, id: string): StateRow | undefined;
  list(entity: EntityId): readonly StateRow[];
  /** A record of a registered record kind (`unknown_entity` for an unregistered kind). */
  record(kind: string, id: string): RecordRow | undefined;
  records(kind: string): readonly RecordRow[];
  outbox(id: string): OutboxRow | undefined;
  outboxFor(type: string, subject: string): readonly OutboxRow[];
  timer(id: string): TimerRow | undefined;
  lease(name: string): LeaseRow | undefined;
  /** The unacknowledged unattended-unknown marker of an outbox row, if any. */
  unattended(effectId: string): UnattendedUnknown | undefined;
  newId<P extends IdPrefix>(prefix: P): Id<P>;
}

/** A command handler's context: the reads plus the command being decided. */
export interface HandlerContext extends ReadContext {
  readonly command: Command;
}

/** `decider`: a rule id, `owner`, or a code path; mandatory on every transition (INV-STORE-008). */
export type Change =
  | {
      readonly op: "insert";
      readonly entity: EntityId;
      readonly id: string;
      readonly state: string;
      readonly reason?: string;
      readonly fields?: JsonObject;
      readonly decider: string;
      readonly refs?: JsonObject;
    }
  | {
      readonly op: "update";
      readonly entity: EntityId;
      readonly id: string;
      readonly expectedVersion: number;
      readonly state?: string;
      /** `null` clears the reason. */
      readonly reason?: string | null;
      /** Shallow merge into the row's fields; a key set to `undefined` is removed. */
      readonly fields?: FieldPatch;
      readonly decider: string;
      readonly refs?: JsonObject;
    }
  | {
      /** Removes the row (version CAS); the change stream carries a `deleted` tombstone. */
      readonly op: "delete";
      readonly entity: EntityId;
      readonly id: string;
      readonly expectedVersion: number;
      readonly decider: string;
      readonly refs?: JsonObject;
    };

export interface AuditEntry {
  readonly entity: string;
  readonly id: string;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly reason?: string | null;
  readonly decider: string;
  readonly refs?: JsonObject;
}

export interface EffectSpec {
  readonly id?: EffectId;
  readonly type: string;
  /** Refs only, never secrets (persist filters refuse them). */
  readonly payload: JsonValue;
  readonly dedupeKey: string;
  readonly serialKey?: string;
  readonly preconditions?: readonly Precondition[];
  readonly subject?: string;
}

export type TimerOp =
  | { readonly op: "arm"; readonly id: string; readonly kind: string; readonly subject: string; readonly dueAt: number }
  | { readonly op: "disarm"; readonly id: string };

export type LeaseOp =
  | {
      readonly op: "renew";
      readonly name: string;
      readonly holder: string;
      readonly epoch: number;
      readonly ttlMs: number;
    }
  | { readonly op: "acquire"; readonly name: string; readonly holder: string; readonly ttlMs: number }
  | { readonly op: "release"; readonly name: string; readonly epoch: number };

/** What a handler may write besides its result; also what module hooks return. */
export interface Writes {
  readonly changes?: readonly Change[];
  /** Writes to module record kinds; applied right after `changes`. */
  readonly records?: readonly RecordOp[];
  readonly audit?: readonly AuditEntry[];
  readonly effects?: readonly EffectSpec[];
  /** Applied before this decision's own effects are inserted (design.md D6). */
  readonly supersede?: readonly { readonly serialKey: string; readonly reason: string; readonly decider: string }[];
  readonly timers?: readonly TimerOp[];
  readonly leases?: readonly LeaseOp[];
}

export interface Accepted<R extends JsonValue> extends Writes {
  readonly result: R;
}

/** A rejection is receipted: resubmitting the command returns it again. */
export interface Rejected {
  readonly reject: Failure;
}

export type Decision<R extends JsonValue> = Accepted<R> | Rejected;
export type Handler<R extends JsonValue> = (ctx: HandlerContext) => Decision<R>;

/**
 * The receipt of a committed command: `seq` is the highest audit sequence at the end of its
 * transaction (every change it published has `seq <= receipt.seq`), `at` the commit time. A duplicate
 * returns the original values.
 */
export interface CommitReceipt {
  readonly seq: number;
  readonly at: Timestamp;
}

/** `receipt` is present on every receipted outcome; refusals that leave no receipt carry none. */
export type CommitOutcome<R extends JsonValue> =
  | { readonly ok: true; readonly value: R; readonly duplicate: boolean; readonly receipt: CommitReceipt }
  | { readonly ok: false; readonly error: Failure; readonly duplicate: boolean; readonly receipt?: CommitReceipt };

/** Topic of outbox status changes the store decided (each with an audit row): unknown, superseded, … */
export const OUTBOX_TOPIC = "outbox";

/**
 * A change on the change stream, tagged with the audit sequence of its own audit row: a state row of
 * a registered entity inserted or updated (`kind: "row"`), a removed row (`kind: "deleted"`, with the
 * removed row's last version), or an outbox row the store moved (`kind: "outbox"`). Row images are
 * read inside the transaction that made the change. Change identity: `(seq, entity, id, version, op)`.
 */
export type ChangeEvent =
  | {
      readonly kind: "row";
      readonly seq: number;
      readonly topic: string;
      readonly op: "insert" | "update";
      readonly row: StateRow;
    }
  | {
      readonly kind: "record";
      readonly seq: number;
      readonly topic: string;
      readonly op: "insert" | "update";
      readonly record: RecordRow;
    }
  | {
      readonly kind: "deleted";
      readonly seq: number;
      readonly topic: string;
      /** A protocol entity or a record kind. */
      readonly entity: string;
      readonly id: string;
      readonly version: number;
    }
  | { readonly kind: "outbox"; readonly seq: number; readonly topic: typeof OUTBOX_TOPIC; readonly outbox: OutboxRow };

/**
 * A row that became unknown without its onUnknown hook having run, persisted in the same transaction
 * until the owning module acknowledges it: refs only, never payload values.
 */
export interface UnattendedUnknown {
  readonly id: EffectId;
  readonly type: string;
  readonly subject: string | null;
  /** Why no hook ran: `no_hook`, `hook_threw`, a refusal code, or the worker's unrecordable cause. */
  readonly code: string;
}

export interface Snapshot {
  readonly asOf: Timestamp;
  /** Highest committed audit sequence the rows reflect. */
  readonly seq: number;
  readonly rows: readonly StateRow[];
  /** Records of record kinds registered on the requested topics, same read transaction. */
  readonly records: readonly RecordRow[];
  /** With topic `outbox`: the unacknowledged unattended unknowns (refs only), same read transaction. */
  readonly unattended: readonly UnattendedUnknown[];
}

export type StoreHealth = "ok" | "read_only";

/** One audit row (trace lines and receipts in the UI read these). */
export interface AuditRow {
  readonly seq: number;
  readonly at: Timestamp;
  readonly commandId: string | null;
  readonly actor: string;
  readonly entity: string;
  readonly id: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly reason: string | null;
  readonly decider: string;
  readonly refs: JsonObject;
}

/** What a module recovery hook gets: the boot id and the commit pipeline. */
export interface RecoveryContext {
  readonly bootId: BootId;
  commit<R extends JsonValue>(command: Command, handler: Handler<R>): Promise<CommitOutcome<R>>;
}
