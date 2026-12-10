// Checked access to rows coming back from SQLite and to JSON columns: every value is narrowed by a
// type guard instead of asserted, so a schema drift fails loudly at the read instead of later.
import type { JsonObject, JsonValue, Precondition } from "./types.ts";

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function isJsonObject(value: unknown): value is JsonObject {
  return isRecord(value) && isJsonValue(value);
}

export function isPrecondition(value: unknown): value is Precondition {
  return (
    isRecord(value) &&
    typeof value["kind"] === "string" &&
    typeof value["ref"] === "string" &&
    Object.hasOwn(value, "expected") &&
    isJsonValue(value["expected"])
  );
}

/**
 * Stands in for a stored precondition list that does not decode. Its kind is reserved (no module can
 * register `store.*`), so the send gate supersedes the row: a damaged list fails closed.
 */
export const UNDECODABLE_PRECONDITION: Precondition = {
  kind: "store.undecodable",
  ref: "preconditions",
  expected: null,
};

export function parseJson(text: string): JsonValue {
  const value: unknown = JSON.parse(text);
  if (!isJsonValue(value)) throw new TypeError("stored JSON is not a JSON value");
  return value;
}

export function parseJsonObject(text: string): JsonObject {
  const value = parseJson(text);
  if (!isJsonObject(value)) throw new TypeError("stored JSON is not an object");
  return value;
}

export function oneOf<const T extends string>(allowed: readonly T[], value: unknown, what: string): T {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) throw new TypeError(`${what}: unexpected value ${JSON.stringify(value)}`);
  return found;
}

/** A row read from SQLite; each accessor checks the column's type. */
export class Rec {
  readonly #row: Readonly<Record<string, unknown>>;

  constructor(row: unknown) {
    if (!isRecord(row)) throw new TypeError("expected a row object");
    this.#row = row;
  }

  static from(row: unknown): Rec | undefined {
    return row === null || row === undefined ? undefined : new Rec(row);
  }

  get raw(): Readonly<Record<string, unknown>> {
    return this.#row;
  }

  str(key: string): string {
    const value = this.#row[key];
    if (typeof value !== "string") throw new TypeError(`column ${key}: expected text, got ${typeof value}`);
    return value;
  }

  num(key: string): number {
    const value = this.#row[key];
    if (typeof value !== "number") throw new TypeError(`column ${key}: expected a number, got ${typeof value}`);
    return value;
  }

  strOrNull(key: string): string | null {
    return this.#row[key] === null ? null : this.str(key);
  }

  numOrNull(key: string): number | null {
    return this.#row[key] === null ? null : this.num(key);
  }

  /** The first column (pragma results). */
  first(): unknown {
    return Object.values(this.#row)[0];
  }
}
