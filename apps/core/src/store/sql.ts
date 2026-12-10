// Statement layer: every write goes through `write()`, which numbers the statements of the current
// transaction and calls the test-only fault hook after each one (design.md D12).
import type { Database, SQLQueryBindings } from "bun:sqlite";

import { Rec } from "./record.ts";

/**
 * Test-only construction parameters. Production code never passes them. `volatileForTests` turns
 * off fsync for high-volume logic tests (property and crash-model runs); every durability test
 * opens with the default full durability.
 */
export interface StoreHooks {
  /** Before each `BEGIN IMMEDIATE` attempt (throw a `SQLITE_BUSY` error to force a retry). */
  readonly beforeBegin?: (attempt: number) => void;
  /** After statement `index` (1-based within its transaction) succeeded. Throw or SIGKILL here. */
  readonly afterStatement?: (index: number, label: string) => void;
  /** Inside the transaction, after its last statement and before `COMMIT`. */
  readonly beforeCommit?: () => void;
  /** After a command committed and before its changes are published (crash-matrix row 2). */
  readonly afterCommit?: () => void;
  /** Replace a pragma value read back at open (simulate a misconfigured file system). */
  readonly readPragma?: (name: string, value: unknown) => unknown;
  readonly volatileForTests?: boolean;
}

export type Bindings = readonly SQLQueryBindings[];

export class Sql {
  readonly db: Database;
  readonly #hooks: StoreHooks;
  #count = 0;

  constructor(db: Database, hooks: StoreHooks) {
    this.db = db;
    this.#hooks = hooks;
  }

  /** Start numbering statements for a new transaction. */
  begin(): void {
    this.#count = 0;
  }

  get statements(): number {
    return this.#count;
  }

  write(label: string, sql: string, ...params: Bindings): number {
    const { changes } = this.db.query(sql).run(...params);
    this.#count += 1;
    this.#hooks.afterStatement?.(this.#count, label);
    return changes;
  }

  /** A counted write whose `RETURNING` row is returned. */
  writeReturning(label: string, sql: string, ...params: Bindings): Rec | undefined {
    const row: unknown = this.db.query(sql).get(...params);
    this.#count += 1;
    this.#hooks.afterStatement?.(this.#count, label);
    return Rec.from(row);
  }

  get(sql: string, ...params: Bindings): Rec | undefined {
    return Rec.from(this.db.query(sql).get(...params));
  }

  all(sql: string, ...params: Bindings): Rec[] {
    return this.db
      .query(sql)
      .all(...params)
      .map((row) => new Rec(row));
  }
}

/** Stable JSON: object keys sorted, so equal values have equal text (receipt digests). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
