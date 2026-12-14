// Typed store errors (design.md "Interfaces consumed"). Store-internal codes refine the protocol's
// wire codes; each maps to exactly one `ErrorCode` from @talktalk/protocol for the wire. Handlers
// may also reject with any protocol code directly (e.g. `gate_refused`). `details` never carries a
// secret value and never uses the protocol's `details.reason` key (registered slugs only).
import { isErrorCode, isRetryable, type ErrorCode, type Json, type ProtocolError } from "@talktalk/protocol";

const STORE_ERROR_WIRE = {
  finalize_preflight_failed: "precondition_failed",
  command_id_conflict: "conflict",
  stale_version: "conflict",
  stale_claim_epoch: "stale_epoch",
  stale_lease_epoch: "stale_epoch",
  lease_held: "conflict",
  store_locked: "unavailable",
  store_corrupt: "unavailable",
  store_misconfigured: "unavailable",
  migration_checksum_mismatch: "unavailable",
  schema_too_new: "unavailable",
  migration_failed: "unavailable",
  missing_decider: "internal",
  secret_in_payload: "internal",
  unknown_entity: "internal",
  handler_failed: "internal",
  observer_failed: "internal",
  store_unavailable: "read_only",
  store_busy: "unavailable",
} as const satisfies Readonly<Record<string, ErrorCode>>;

type StoreErrorCode = keyof typeof STORE_ERROR_WIRE;
export type FailureCode = StoreErrorCode | ErrorCode;

export interface Failure {
  readonly code: FailureCode;
  readonly message: string;
  readonly details?: Json;
}

export function failure(code: FailureCode, message: string, details?: Json): Failure {
  return details === undefined ? { code, message } : { code, message, details };
}

/** Thrown for refusals that are not receipted (open/migration failures, read-only, programming errors). */
export class StoreError extends Error {
  readonly code: FailureCode;
  readonly details: Json | undefined;

  constructor(code: FailureCode, message: string, details?: Json, options?: ErrorOptions) {
    super(message, options);
    this.name = "StoreError";
    this.code = code;
    this.details = details;
  }

  toFailure(): Failure {
    return failure(this.code, this.message, this.details);
  }
}

export function isStoreError(value: unknown, code?: FailureCode): value is StoreError {
  return value instanceof StoreError && (code === undefined || value.code === code);
}

/** The wire form: protocol code, registry retryability, store code kept in `details.storeCode`. */
export function toWireError(f: Failure): ProtocolError {
  if (isErrorCode(f.code)) {
    const base = { code: f.code, message: f.message, retryable: isRetryable(f.code) };
    return f.details === undefined ? base : { ...base, details: f.details };
  }
  const code = STORE_ERROR_WIRE[f.code];
  return { code, message: f.message, retryable: isRetryable(code), details: { ...f.details, storeCode: f.code } };
}

/** SQLite result code of a thrown value (`SQLITE_BUSY`, `SQLITE_FULL`, …), if it has one. */
export function sqliteCode(error: unknown): string | undefined {
  const code: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" && code.startsWith("SQLITE_") ? code : undefined;
}

export const isBusy = (error: unknown): boolean => /^SQLITE_(BUSY|LOCKED)/.test(sqliteCode(error) ?? "");
export const isConstraint = (error: unknown): boolean => (sqliteCode(error) ?? "").startsWith("SQLITE_CONSTRAINT");
export const isCorruption = (error: unknown): boolean => /^SQLITE_(CORRUPT|NOTADB)/.test(sqliteCode(error) ?? "");
