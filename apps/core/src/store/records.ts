// Module record kinds (change core-store-extensions, design.md D3): rows a module owns that are not
// protocol entities (attention items, notification candidates, helper verifiers). Same transaction,
// version compare-and-set, one audit row per op, persist filters (they are part of `Writes`), and a
// change event on the kind's topic when it has one.
import { insertAudit, json, type WriteScope } from "./audit.ts";
import { failure, StoreError, type Failure } from "./errors.ts";
import { parseJsonObject, type Rec } from "./record.ts";
import type { Registry } from "./registry.ts";
import { FENCE_DELETED_SQL, NEXT_VERSION_SQL } from "./schema.ts";
import type { Sql } from "./sql.ts";
import type { ChangeEvent, JsonObject, ReadContext, RecordOp, RecordRow } from "./types.ts";

// Record columns; a record's fields may hold anything else (e.g. an attention item's `kind`).
const RESERVED_FIELDS = new Set(["id", "version", "asOf"]);

function recordTableOf(registry: Registry, kind: string): string {
  const descriptor = registry.recordKind(kind);
  if (descriptor === undefined) {
    throw new StoreError("unknown_entity", `record kind "${kind}" is not registered`, { kind });
  }
  return descriptor.table;
}

function decodeRecord(kind: string, rec: Rec): RecordRow {
  return {
    kind,
    id: rec.str("id"),
    version: rec.num("version"),
    asOf: rec.str("as_of"),
    fields: parseJsonObject(rec.str("fields")),
  };
}

export function readRecord(sql: Pick<Sql, "get">, registry: Registry, kind: string, id: string): RecordRow | undefined {
  const rec = sql.get(`SELECT * FROM ${recordTableOf(registry, kind)} WHERE id = ?`, id);
  return rec === undefined ? undefined : decodeRecord(kind, rec);
}

export function listRecords(sql: Pick<Sql, "all">, registry: Registry, kind: string): RecordRow[] {
  return sql.all(`SELECT * FROM ${recordTableOf(registry, kind)} ORDER BY id`).map((rec) => decodeRecord(kind, rec));
}

/** `not_found` / `stale_version` for an update or delete of a row or record read as `current`. */
export function versionProblem(
  key: string,
  where: Readonly<Record<string, string>>,
  expectedVersion: number,
  current: { readonly version: number } | undefined,
): Failure | undefined {
  if (current === undefined) return failure("not_found", `${key} does not exist`, where);
  if (current.version === expectedVersion) return undefined;
  return failure("stale_version", `${key} is at version ${current.version}, expected ${expectedVersion}`, {
    ...where,
    expected: expectedVersion,
    actual: current.version,
  });
}

function checkFields(fields: JsonObject | undefined, where: string): void {
  for (const key of Object.keys(fields ?? {})) {
    if (RESERVED_FIELDS.has(key)) throw new StoreError("handler_failed", `${where}: field "${key}" is reserved`);
  }
}

/**
 * Throws for programming errors (unregistered kind, reserved field, a record written twice in one
 * transaction); returns a receiptable failure for `stale_version` / `not_found`. `seen` holds the
 * `kind:id` keys already written in this transaction (observer rounds share it). Deciders are
 * checked by `validateWrites`.
 */
export function validateRecords(ctx: ReadContext, ops: readonly RecordOp[], seen: Set<string>): Failure | undefined {
  for (const [i, op] of ops.entries()) {
    const key = `${op.kind}:${op.id}`;
    if (seen.has(key)) throw new StoreError("handler_failed", `records[${i}]: ${key} changed twice in one transaction`);
    seen.add(key);
    if (op.op !== "delete") checkFields(op.fields, `records[${i}]`);
    const current = ctx.record(op.kind, op.id);
    if (op.op === "insert") {
      if (current !== undefined) {
        return failure("stale_version", `${key} already exists`, {
          kind: op.kind,
          id: op.id,
          expected: 0,
          actual: current.version,
        });
      }
      continue;
    }
    const refused = versionProblem(key, { kind: op.kind, id: op.id }, op.expectedVersion, current);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

function writeRecord(scope: WriteScope, table: string, op: RecordOp): number {
  if (op.op === "insert") {
    const row = scope.sql.writeReturning(
      "record.insert",
      `INSERT INTO ${table} (id, version, as_of, fields) VALUES (?, ${NEXT_VERSION_SQL}, ?, ?) RETURNING version`,
      op.id,
      op.kind,
      op.id,
      scope.at,
      json(op.fields ?? {}),
    );
    if (row === undefined) throw new StoreError("handler_failed", `${op.kind}:${op.id} insert returned no version`);
    return row.num("version");
  }
  const current = readRecord(scope.sql, scope.registry, op.kind, op.id);
  if (current === undefined) throw new StoreError("handler_failed", `${op.kind}:${op.id} vanished`);
  const changed =
    op.op === "update"
      ? scope.sql.write(
          "record.update",
          `UPDATE ${table} SET version = version + 1, as_of = ?, fields = ? WHERE id = ? AND version = ?`,
          scope.at,
          json({ ...current.fields, ...op.fields }),
          op.id,
          op.expectedVersion,
        )
      : scope.sql.write(
          "record.delete",
          `DELETE FROM ${table} WHERE id = ? AND version = ?`,
          op.id,
          op.expectedVersion,
        );
  if (changed !== 1) throw new StoreError("stale_version", `${op.kind}:${op.id} compare-and-set failed`);
  if (op.op === "delete") scope.sql.write("record.fence", FENCE_DELETED_SQL, op.kind, op.id, current.version);
  return op.op === "update" ? current.version + 1 : current.version;
}

/** Apply validated record ops: write, audit (`refs: {op, version}`), and emit events for topic kinds. */
export function applyRecords(scope: WriteScope, ops: readonly RecordOp[]): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  for (const op of ops) {
    const table = recordTableOf(scope.registry, op.kind);
    const version = writeRecord(scope, table, op);
    const seq = insertAudit(scope, {
      entity: op.kind,
      id: op.id,
      decider: op.decider,
      refs: { op: op.op, version, ...(op.refs === undefined ? {} : { refs: op.refs }) },
    });
    const topic = scope.registry.recordKind(op.kind)?.topic;
    if (topic === undefined) continue;
    if (op.op === "delete") {
      events.push({ kind: "deleted", seq, topic, entity: op.kind, id: op.id, version });
      continue;
    }
    const record = readRecord(scope.sql, scope.registry, op.kind, op.id);
    if (record !== undefined) events.push({ kind: "record", seq, topic, op: op.op, record });
  }
  return events;
}
