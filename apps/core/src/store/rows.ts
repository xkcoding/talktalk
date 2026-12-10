// Row codecs and the read side of a transaction: a `ReadContext` reads current rows (with their
// versions) through the writer connection inside the current transaction.
import { isIdOf, type EffectId, type EntityId, type Id, type IdPrefix, type Timestamp } from "@talktalk/protocol";

import { StoreError } from "./errors.ts";
import { isJsonValue, isRecord, oneOf, parseJson, parseJsonObject, type Rec } from "./record.ts";
import type { Registry } from "./registry.ts";
import type { Sql } from "./sql.ts";
import {
  EFFECT_CLASSES,
  OUTBOX_STATUSES,
  type Command,
  type HandlerContext,
  type LeaseRow,
  type OutboxRow,
  type Precondition,
  type ReadContext,
  type StateRow,
  type TimerRow,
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

function isPrecondition(value: unknown): value is Precondition {
  return (
    isRecord(value) &&
    typeof value["kind"] === "string" &&
    typeof value["ref"] === "string" &&
    isJsonValue(value["expected"])
  );
}

function effectId(value: string): EffectId {
  if (!isIdOf("effect", value)) throw new TypeError(`outbox id ${value} is not an effect id`);
  return value;
}

export function decodeOutbox(rec: Rec): OutboxRow {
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
    preconditions: Array.isArray(preconditions) ? preconditions.filter(isPrecondition) : [],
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
  };
}

export function readTimer(sql: Pick<Sql, "get">, id: string): TimerRow | undefined {
  const rec = sql.get("SELECT * FROM timers WHERE id = ?", id);
  return rec === undefined ? undefined : decodeTimer(rec);
}

export function listArmedTimers(sql: Pick<Sql, "all">): TimerRow[] {
  return sql.all("SELECT * FROM timers WHERE armed = 1 ORDER BY due_at, id").map(decodeTimer);
}

export function readLease(sql: Pick<Sql, "get">, name: string): LeaseRow | undefined {
  const rec = sql.get("SELECT * FROM leases WHERE name = ?", name);
  return rec === undefined
    ? undefined
    : { name: rec.str("name"), holder: rec.strOrNull("holder"), epoch: rec.num("epoch"), until: rec.num("until_ms") };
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
    outbox: (id) => readOutbox(sql, id),
    timer: (id) => readTimer(sql, id),
    lease: (name) => readLease(sql, name),
    newId: input.newId,
  };
}

export function createContext(input: ContextInput, command: Command): HandlerContext {
  return { ...createReadContext(input), command };
}
