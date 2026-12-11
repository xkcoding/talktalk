// The single writer's transaction runner (design.md D2, D13; INV-STORE-006). Every write
// transaction starts with `BEGIN IMMEDIATE`. `SQLITE_BUSY` is retried with bounded backoff driven by
// the Scheduler, so callers never see it. Any other failure that is not a refusal (disk full, I/O,
// an injected fault) rolls back, returns `store_unavailable` and moves the store to `read_only`:
// no further writes or claims until an owner probe write or a restart; reads keep working.
import type { Scheduler } from "../kernel/ports.ts";
import { isBusy, isConstraint, sqliteCode, StoreError } from "./errors.ts";
import type { Sql, StoreHooks } from "./sql.ts";
import type { StoreHealth } from "./types.ts";

export const BUSY_MAX_ATTEMPTS = 8;
const BUSY_BASE_MS = 2;
const BUSY_CAP_MS = 100;

type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class Writer {
  readonly sql: Sql;
  readonly #hooks: StoreHooks;
  readonly #scheduler: Scheduler;
  readonly #listeners = new Set<(health: StoreHealth) => void>();
  #health: StoreHealth = "ok";

  constructor(sql: Sql, hooks: StoreHooks, scheduler: Scheduler) {
    this.sql = sql;
    this.#hooks = hooks;
    this.#scheduler = scheduler;
  }

  get health(): StoreHealth {
    return this.#health;
  }

  onHealth(listener: (health: StoreHealth) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #setHealth(health: StoreHealth): void {
    if (this.#health === health) return;
    this.#health = health;
    for (const listener of this.#listeners) listener(health);
  }

  /**
   * Run `body` in one `BEGIN IMMEDIATE` transaction; see the file comment for failure handling.
   * `after` runs synchronously in the same continuation as the COMMIT (also after a busy retry), so
   * no other transaction can commit between a commit and its `after`: whatever `after` publishes
   * is published in commit (audit seq) order.
   */
  run<T>(label: string, body: () => T, after?: (result: T) => void): Promise<T> {
    if (this.#health === "read_only") {
      return Promise.reject(
        new StoreError("store_unavailable", `${label}: the store is read-only after a failed commit`),
      );
    }
    return new Promise<T>((resolve, reject) => {
      this.#attempt(label, body, 1, (settled) => {
        let outcome = settled;
        try {
          if (outcome.ok) after?.(outcome.value);
        } catch (error) {
          outcome = { ok: false, error };
        }
        if (outcome.ok) resolve(outcome.value);
        else reject(outcome.error);
      });
    });
  }

  #attempt<T>(label: string, body: () => T, attempt: number, finish: (settled: Settled<T>) => void): void {
    let value: T;
    try {
      this.#hooks.beforeBegin?.(attempt);
      value = this.sql.db
        .transaction(() => {
          this.sql.begin();
          const result = body();
          this.#hooks.beforeCommit?.();
          return result;
        })
        .immediate();
    } catch (error) {
      if (isBusy(error) && attempt < BUSY_MAX_ATTEMPTS) {
        const delay = Math.min(BUSY_CAP_MS, BUSY_BASE_MS * 2 ** (attempt - 1));
        this.#scheduler.after(delay, () => this.#attempt(label, body, attempt + 1, finish));
        return;
      }
      finish({ ok: false, error: this.#classify(label, error) });
      return;
    }
    finish({ ok: true, value });
  }

  #classify(label: string, error: unknown): StoreError {
    if (error instanceof StoreError) return error;
    if (isBusy(error)) {
      return new StoreError(
        "store_busy",
        `${label}: database stayed busy for ${BUSY_MAX_ATTEMPTS} attempts`,
        {},
        { cause: error },
      );
    }
    if (isConstraint(error)) {
      return new StoreError(
        "handler_failed",
        `${label}: ${message(error)}`,
        { sqlite: sqliteCode(error) ?? "" },
        { cause: error },
      );
    }
    this.#setHealth("read_only");
    return new StoreError(
      "store_unavailable",
      `${label} failed; the store is read-only: ${message(error)}`,
      { sqlite: sqliteCode(error) ?? "none" },
      { cause: error },
    );
  }

  /** The owner's probe write: leaves read-only mode only if a real write commits. */
  probe(at: string): void {
    this.sql.db
      .transaction(() => {
        this.sql.begin();
        this.sql.write(
          "meta.probe",
          "INSERT INTO meta (key, value) VALUES ('health_probe', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          at,
        );
      })
      .immediate();
    this.#setHealth("ok");
  }
}
