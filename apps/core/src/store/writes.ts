// The write side of one transaction (design.md D1, D6): state rows with version CAS, one audit row
// per transition (gapless `seq`), supersede-by-serial-key before new effects, outbox inserts,
// timers, leases, and the store's own outbox status changes. Every statement goes through
// `Sql.write*` so the fault hook can stop the transaction after any of them.
import type { EffectId, Id, IdPrefix, Timestamp } from "@talktalk/protocol";

import { StoreError } from "./errors.ts";
import { assertOutboxTransition } from "./outbox-states.ts";
import { WITHHELD, withhold } from "./persist-filter.ts";
import type { Registry } from "./registry.ts";
import { readOutbox, readState, tableOf } from "./rows.ts";
import type { Sql } from "./sql.ts";
import {
  OUTBOX_TOPIC,
  type AuditEntry,
  type Change,
  type ChangeEvent,
  type JsonValue,
  type OutboxStatus,
  type TimerOp,
  type UnattendedUnknown,
  type Writes,
} from "./types.ts";

/** A store-internal outbox status change, conditional on the status and epoch it was decided on. */
export interface OutboxSet {
  readonly id: EffectId;
  readonly expect: { readonly status: OutboxStatus; readonly epoch: number };
  readonly status: OutboxStatus;
  readonly phase?: "run" | "probe";
  /** Raise the claim epoch so results of the current claim become stale. */
  readonly raiseEpoch?: boolean;
  readonly reason?: string | null;
  readonly result?: JsonValue;
  readonly nextAt?: number;
  readonly probeErrors?: number;
  readonly audit?: AuditEntry;
}

export interface InternalWrites extends Writes {
  readonly outbox?: readonly OutboxSet[];
  /** Late or stale results attached to a row for the owner; never change its state. */
  readonly evidence?: readonly { readonly id: EffectId; readonly entry: JsonValue }[];
  /** Timers that fire in this transaction (`timer.fired`). */
  readonly firedTimers?: readonly string[];
  /** Rows made unknown here without their onUnknown hook: persisted markers, then fallback observers. */
  readonly unattended?: readonly UnattendedUnknown[];
  /** Unattended markers the owning module acknowledged (it raised its owner-facing item). */
  readonly acknowledged?: readonly EffectId[];
}

export interface WriteScope {
  readonly sql: Sql;
  readonly registry: Registry;
  readonly commandId: string | null;
  readonly actor: string;
  readonly at: Timestamp;
  readonly nowMs: number;
  readonly newId: <P extends IdPrefix>(prefix: P) => Id<P>;
  readonly bootId: string | null;
}

export interface Applied {
  readonly events: readonly ChangeEvent[];
  readonly timers: readonly TimerOp[];
  readonly effects: number;
  readonly unattended: readonly UnattendedUnknown[];
}

const json = (value: unknown): string => JSON.stringify(value ?? null);

/** Insert one audit row. Any string a persist filter flags is stored as `[withheld]`, its path in refs. */
export function insertAudit(scope: WriteScope, entry: AuditEntry): number {
  const filters = scope.registry.persistFilters();
  const withheld: string[] = [];
  const text = (value: string | null | undefined, path: string): string | null => {
    const safe = withhold(filters, value ?? null, path, withheld);
    return typeof safe === "string" ? safe : null;
  };
  const actor = text(scope.actor, "actor") ?? WITHHELD;
  const fields = [
    text(entry.entity, "entity"),
    text(entry.id, "id"),
    text(entry.from, "from"),
    text(entry.to, "to"),
    text(entry.reason, "reason"),
  ];
  const decider = text(entry.decider, "decider") ?? WITHHELD;
  const refs = withhold(filters, entry.refs ?? {}, "refs", withheld);
  const row = scope.sql.writeReturning(
    "audit.insert",
    `INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs)
     VALUES ((SELECT COALESCE(MAX(seq), 0) + 1 FROM audit), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
    scope.at,
    scope.commandId,
    actor,
    fields[0] ?? WITHHELD,
    fields[1] ?? WITHHELD,
    fields[2] ?? null,
    fields[3] ?? null,
    fields[4] ?? null,
    decider,
    json(withheld.length === 0 ? refs : { refs, withheld }),
  );
  if (row === undefined) throw new StoreError("handler_failed", "audit insert returned no sequence");
  return row.num("seq");
}

/** Remove a state row (version CAS), audit it from its last state to null, and emit its tombstone. */
function applyDelete(scope: WriteScope, change: Extract<Change, { op: "delete" }>, topic: string): ChangeEvent {
  const current = readState(scope.sql, scope.registry, change.entity, change.id);
  if (current === undefined) throw new StoreError("handler_failed", `${change.entity}:${change.id} vanished`);
  const table = tableOf(scope.registry, change.entity);
  const removed = scope.sql.write(
    "state.delete",
    `DELETE FROM ${table} WHERE id = ? AND version = ?`,
    change.id,
    change.expectedVersion,
  );
  if (removed !== 1) throw new StoreError("stale_version", `${change.entity}:${change.id} compare-and-set failed`);
  const seq = insertAudit(scope, {
    entity: change.entity,
    id: change.id,
    from: current.state,
    to: null,
    reason: null,
    decider: change.decider,
    refs: { op: "delete", version: current.version, ...(change.refs === undefined ? {} : { refs: change.refs }) },
  });
  return { kind: "deleted", seq, topic, entity: change.entity, id: change.id, version: current.version };
}

function applyChanges(scope: WriteScope, writes: InternalWrites): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  for (const change of writes.changes ?? []) {
    const topic = scope.registry.entity(change.entity)?.topic ?? change.entity;
    if (change.op === "delete") {
      events.push(applyDelete(scope, change, topic));
      continue;
    }
    const table = tableOf(scope.registry, change.entity);
    let from: string | null = null;
    let to: string;
    let reason: string | null;
    if (change.op === "insert") {
      to = change.state;
      reason = change.reason ?? null;
      scope.sql.write(
        "state.insert",
        `INSERT INTO ${table} (id, version, state, since, reason, as_of, fields) VALUES (?, 1, ?, ?, ?, ?, ?)`,
        change.id,
        to,
        scope.at,
        reason,
        scope.at,
        json(change.fields ?? {}),
      );
    } else {
      const current = readState(scope.sql, scope.registry, change.entity, change.id);
      if (current === undefined) throw new StoreError("handler_failed", `${change.entity}:${change.id} vanished`);
      from = current.state;
      to = change.state ?? current.state;
      reason = change.reason === undefined ? (current.reason ?? null) : change.reason;
      const changed = scope.sql.write(
        "state.update",
        `UPDATE ${table} SET version = version + 1, state = ?, since = ?, reason = ?, as_of = ?, fields = ?
         WHERE id = ? AND version = ?`,
        to,
        to === current.state ? current.since : scope.at,
        reason,
        scope.at,
        json({ ...current.fields, ...change.fields }),
        change.id,
        change.expectedVersion,
      );
      if (changed !== 1) throw new StoreError("stale_version", `${change.entity}:${change.id} compare-and-set failed`);
    }
    const seq = insertAudit(scope, {
      entity: change.entity,
      id: change.id,
      from,
      to,
      reason,
      decider: change.decider,
      ...(change.refs === undefined ? {} : { refs: change.refs }),
    });
    const row = readState(scope.sql, scope.registry, change.entity, change.id);
    if (row !== undefined) events.push({ kind: "row", seq, topic, op: change.op, row });
  }
  return events;
}

function applySupersede(scope: WriteScope, writes: InternalWrites): void {
  for (const op of writes.supersede ?? []) {
    const rows = scope.sql
      .all(
        "SELECT id, status FROM outbox WHERE serial_key = ? AND status IN ('pending', 'claimed') ORDER BY created_seq",
        op.serialKey,
      )
      .map((rec) => ({ id: rec.str("id"), status: rec.str("status") }));
    for (const row of rows) {
      scope.sql.write(
        "outbox.supersede",
        "UPDATE outbox SET status = 'superseded', reason = ?, updated_at = ? WHERE id = ? AND status = ?",
        op.reason,
        scope.at,
        row.id,
        row.status,
      );
      insertAudit(scope, {
        entity: "outbox",
        id: row.id,
        from: row.status,
        to: "superseded",
        reason: op.reason,
        decider: op.decider,
        refs: { serialKey: op.serialKey },
      });
    }
  }
}

function applyEffects(scope: WriteScope, writes: InternalWrites): number {
  for (const effect of writes.effects ?? []) {
    scope.sql.write(
      "outbox.insert",
      `INSERT INTO outbox (id, effect_type, class, payload, dedupe_key, serial_key, preconditions, subject, status,
         created_seq, command_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', (SELECT COALESCE(MAX(created_seq), 0) + 1 FROM outbox), ?, ?, ?)`,
      effect.id ?? scope.newId("effect"),
      effect.type,
      scope.registry.effectClass(effect.type),
      json(effect.payload),
      effect.dedupeKey,
      effect.serialKey ?? null,
      json(effect.preconditions ?? []),
      effect.subject ?? null,
      scope.commandId,
      scope.at,
      scope.at,
    );
  }
  return writes.effects?.length ?? 0;
}

function applyTimersAndLeases(scope: WriteScope, writes: InternalWrites): void {
  for (const op of writes.timers ?? []) {
    if (op.op === "arm") {
      scope.sql.write(
        "timer.arm",
        `INSERT INTO timers (id, kind, subject, due_at, armed, fired, generation, updated_at) VALUES (?, ?, ?, ?, 1, 0, 1, ?)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, subject = excluded.subject, due_at = excluded.due_at,
           armed = 1, generation = generation + 1, updated_at = excluded.updated_at`,
        op.id,
        op.kind,
        op.subject,
        op.dueAt,
        scope.at,
      );
    } else {
      scope.sql.write("timer.disarm", "UPDATE timers SET armed = 0, updated_at = ? WHERE id = ?", scope.at, op.id);
    }
  }
  for (const id of writes.firedTimers ?? []) {
    scope.sql.write(
      "timer.fire",
      "UPDATE timers SET armed = 0, fired = 1, updated_at = ? WHERE id = ? AND armed = 1",
      scope.at,
      id,
    );
  }
  for (const op of writes.leases ?? []) {
    if (op.op === "acquire") {
      scope.sql.write(
        "lease.acquire",
        `INSERT INTO leases (name, holder, epoch, until_ms, boot_id) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, epoch = epoch + 1, until_ms = excluded.until_ms,
           boot_id = excluded.boot_id`,
        op.name,
        op.holder,
        scope.nowMs + op.ttlMs,
        scope.bootId,
      );
    } else {
      scope.sql.write(
        "lease.release",
        "UPDATE leases SET holder = NULL, until_ms = 0 WHERE name = ? AND epoch = ?",
        op.name,
        op.epoch,
      );
    }
  }
}

function applyOutboxSets(scope: WriteScope, writes: InternalWrites): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  for (const op of writes.outbox ?? []) {
    assertOutboxTransition(op.id, op.expect.status, op.status);
    const changed = scope.sql.write(
      "outbox.update",
      `UPDATE outbox SET status = ?, phase = COALESCE(?, phase), claim_epoch = claim_epoch + ?,
         reason = CASE WHEN ? THEN ? ELSE reason END, result = COALESCE(?, result), next_at = COALESCE(?, next_at),
         probe_errors = COALESCE(?, probe_errors), lease_until = NULL, claimed_by = NULL, updated_at = ?
       WHERE id = ? AND status = ? AND claim_epoch = ?`,
      op.status,
      op.phase ?? null,
      op.raiseEpoch === true ? 1 : 0,
      op.reason === undefined ? 0 : 1,
      op.reason ?? null,
      op.result === undefined ? null : json(op.result),
      op.nextAt ?? null,
      op.probeErrors ?? null,
      scope.at,
      op.id,
      op.expect.status,
      op.expect.epoch,
    );
    if (changed !== 1) throw new StoreError("handler_failed", `outbox ${op.id} changed under its decision`);
    if (op.audit !== undefined) {
      const seq = insertAudit(scope, op.audit);
      const row = readOutbox(scope.sql, op.id);
      if (row !== undefined) events.push({ kind: "outbox", seq, topic: OUTBOX_TOPIC, outbox: row });
    }
  }
  for (const { id, entry } of writes.evidence ?? []) {
    scope.sql.write(
      "outbox.evidence",
      "UPDATE outbox SET evidence = json_insert(evidence, '$[#]', json(?)), updated_at = ? WHERE id = ?",
      json(entry),
      scope.at,
      id,
    );
  }
  return events;
}

/** Persist unattended-unknown markers (same transaction as the unknown), and clear acknowledged ones. */
function applyUnattended(scope: WriteScope, writes: InternalWrites): void {
  for (const unknown of writes.unattended ?? []) {
    scope.sql.write(
      "unattended.insert",
      `INSERT INTO unattended (effect_id, type, subject, code, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (effect_id) DO UPDATE SET code = excluded.code`,
      unknown.id,
      unknown.type,
      unknown.subject,
      unknown.code,
      scope.at,
    );
  }
  for (const id of writes.acknowledged ?? []) {
    scope.sql.write("unattended.acknowledge", "DELETE FROM unattended WHERE effect_id = ?", id);
  }
}

/** Apply validated writes in the order of design.md D1 / D6. */
export function applyWrites(scope: WriteScope, writes: InternalWrites): Applied {
  const events = applyChanges(scope, writes);
  for (const entry of writes.audit ?? []) insertAudit(scope, entry);
  applySupersede(scope, writes);
  const effects = applyEffects(scope, writes);
  applyTimersAndLeases(scope, writes);
  const outboxEvents = applyOutboxSets(scope, writes);
  applyUnattended(scope, writes);
  return {
    events: [...events, ...outboxEvents],
    timers: writes.timers ?? [],
    effects: effects + (writes.outbox?.length ?? 0),
    unattended: writes.unattended ?? [],
  };
}

/** Concatenate write sets (a handler's own writes plus module hooks run in the same transaction). */
export function mergeWrites(...parts: readonly InternalWrites[]): InternalWrites {
  return {
    changes: parts.flatMap((part) => part.changes ?? []),
    audit: parts.flatMap((part) => part.audit ?? []),
    effects: parts.flatMap((part) => part.effects ?? []),
    supersede: parts.flatMap((part) => part.supersede ?? []),
    timers: parts.flatMap((part) => part.timers ?? []),
    leases: parts.flatMap((part) => part.leases ?? []),
    outbox: parts.flatMap((part) => part.outbox ?? []),
    evidence: parts.flatMap((part) => part.evidence ?? []),
    firedTimers: parts.flatMap((part) => part.firedTimers ?? []),
    unattended: parts.flatMap((part) => part.unattended ?? []),
    acknowledged: parts.flatMap((part) => part.acknowledged ?? []),
  };
}
