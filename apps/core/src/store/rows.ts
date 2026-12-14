// Row codecs and the read side of a transaction: a `ReadContext` reads current rows (with their
// versions) through the writer connection inside the current transaction.
import { isIdOf, type EffectId, type EntityId, type Id, type IdPrefix, type Timestamp } from "@talktalk/protocol";

import { StoreError } from "./errors.ts";
import { isPrecondition, oneOf, parseJson, parseJsonObject, UNDECODABLE_PRECONDITION, type Rec } from "./record.ts";
import { listRecords, readRecord } from "./records.ts";
import type { Registry } from "./registry.ts";
import type { Sql } from "./sql.ts";
import {
  EFFECT_CLASSES,
  OUTBOX_STATUSES,
  type Command,
  type HandlerContext,
  type LeaseRow,
  type OutboxRow,
  type ReadContext,
  type StateRow,
  type TimerRow,
  type UnattendedUnknown,
} from "./types.ts";

export function decodeState(entity: EntityId, rec: Rec): StateRow {
  const base = {
    entity,
    id: rec.str("id"),
    version: rec.num("version"),
    state: rec.str("state"),
    since: rec.str("since"),
    asOf: rec.str("as_of"),
    fields: parseJsonObject(rec.str("fields")),
  };
  const reason = rec.strOrNull("reason");
  return reason === null ? base : { ...base, reason };
}

export function tableOf(registry: Registry, entity: string): string {
  const descriptor = registry.entity(entity);
  if (descriptor === undefined)
    throw new StoreError("unknown_entity", `entity "${entity}" is not registered`, { entity });
  return descriptor.table;
}

export function readState(
  sql: Pick<Sql, "get">,
  registry: Registry,
  entity: EntityId,
  id: string,
): StateRow | undefined {
  const rec = sql.get(`SELECT * FROM ${tableOf(registry, entity)} WHERE id = ?`, id);
  return rec === undefined ? undefined : decodeState(entity, rec);
}

function effectId(value: string): EffectId {
  if (!isIdOf("effect", value)) throw new TypeError(`outbox id ${value} is not an effect id`);
  return value;
}

function decodeOutbox(rec: Rec): OutboxRow {
  const preconditions = parseJson(rec.str("preconditions"));
  const evidence = parseJson(rec.str("evidence"));
  const result = rec.strOrNull("result");
  return {
    id: effectId(rec.str("id")),
    type: rec.str("effect_type"),
    class: oneOf(EFFECT_CLASSES, rec.str("class"), "outbox.class"),
    payload: parseJson(rec.str("payload")),
    dedupeKey: rec.str("dedupe_key"),
    serialKey: rec.strOrNull("serial_key"),
    preconditions:
      Array.isArray(preconditions) && preconditions.every(isPrecondition) ? preconditions : [UNDECODABLE_PRECONDITION],
    subject: rec.strOrNull("subject"),
    status: oneOf(OUTBOX_STATUSES, rec.str("status"), "outbox.status"),
    phase: oneOf(["run", "probe"], rec.str("phase"), "outbox.phase"),
    claimEpoch: rec.num("claim_epoch"),
    leaseUntil: rec.numOrNull("lease_until"),
    attempts: rec.num("attempts"),
    probeErrors: rec.num("probe_errors"),
    nextAt: rec.num("next_at"),
    createdSeq: rec.num("created_seq"),
    reason: rec.strOrNull("reason"),
    result: result === null ? null : parseJson(result),
    evidence: Array.isArray(evidence) ? evidence : [],
  };
}

export function readOutbox(sql: Pick<Sql, "get">, id: string): OutboxRow | undefined {
  const rec = sql.get("SELECT * FROM outbox WHERE id = ?", id);
  return rec === undefined ? undefined : decodeOutbox(rec);
}

export function listOutbox(sql: Pick<Sql, "all">, where: string, ...params: (string | number)[]): OutboxRow[] {
  return sql.all(`SELECT * FROM outbox WHERE ${where} ORDER BY created_seq`, ...params).map(decodeOutbox);
}

function decodeTimer(rec: Rec): TimerRow {
  return {
    id: rec.str("id"),
    kind: rec.str("kind"),
    subject: rec.str("subject"),
    dueAt: rec.num("due_at"),
    armed: rec.num("armed") === 1,
    fired: rec.num("fired") === 1,
    generation: rec.num("generation"),
  };
}

export function readTimer(sql: Pick<Sql, "get">, id: string): TimerRow | undefined {
  const rec = sql.get("SELECT * FROM timers WHERE id = ?", id);
  return rec === undefined ? undefined : decodeTimer(rec);
}

export function listArmedTimers(sql: Pick<Sql, "all">): TimerRow[] {
  return sql.all("SELECT * FROM timers WHERE armed = 1 ORDER BY due_at, id").map(decodeTimer);
}

function readLease(sql: Pick<Sql, "get">, name: string): LeaseRow | undefined {
  const rec = sql.get("SELECT * FROM leases WHERE name = ?", name);
  return rec === undefined
    ? undefined
    : { name: rec.str("name"), holder: rec.strOrNull("holder"), epoch: rec.num("epoch"), until: rec.num("until_ms") };
}

/** Unacknowledged unattended-unknown markers (all, or one row's), oldest first. */
export function listUnattended(sql: Pick<Sql, "all">, outboxId?: string): UnattendedUnknown[] {
  const where = outboxId === undefined ? "" : "WHERE effect_id = ?";
  const params = outboxId === undefined ? [] : [outboxId];
  return sql
    .all(`SELECT effect_id, type, subject, code FROM unattended ${where} ORDER BY created_at, effect_id`, ...params)
    .map((rec) => ({
      id: effectId(rec.str("effect_id")),
      type: rec.str("type"),
      subject: rec.strOrNull("subject"),
      code: rec.str("code"),
    }));
}

export interface ContextInput {
  readonly sql: Sql;
  readonly registry: Registry;
  readonly nowMs: number;
  readonly at: Timestamp;
  readonly newId: <P extends IdPrefix>(prefix: P) => Id<P>;
}

export function createReadContext(input: ContextInput): ReadContext {
  const { sql, registry } = input;
  return {
    nowMs: input.nowMs,
    at: input.at,
    get: (entity, id) => readState(sql, registry, entity, id),
    list: (entity) =>
      sql.all(`SELECT * FROM ${tableOf(registry, entity)} ORDER BY id`).map((rec) => decodeState(entity, rec)),
    record: (kind, id) => readRecord(sql, registry, kind, id),
    records: (kind) => listRecords(sql, registry, kind),
    outbox: (id) => readOutbox(sql, id),
    outboxFor: (type, subject) => listOutbox(sql, "effect_type = ? AND subject = ?", type, subject),
    timer: (id) => readTimer(sql, id),
    lease: (name) => readLease(sql, name),
    unattended: (outboxId) => listUnattended(sql, outboxId)[0],
    newId: input.newId,
  };
}

export function createContext(input: ContextInput, command: Command): HandlerContext {
  return { ...createReadContext(input), command };
}
