import type { ErrorCode, Timestamp } from "@talktalk/protocol";

import type { Store } from "../store/store.ts";

interface RejectionRecord {
  readonly type: "transport.rejected";
  readonly at: Timestamp;
  readonly connectionId: string;
  readonly endpoint: "owner" | "helper";
  readonly code: ErrorCode | "connection_limit";
}

/** Ring for immediate diagnostics; bounded batches append to the durable store audit. */
export class RejectionLog {
  readonly #records: RejectionRecord[] = [];
  readonly #pending = new Map<string, { record: RejectionRecord; count: number }>();
  readonly #store: Store | undefined;
  #active: Promise<void> | undefined;
  #cancel: (() => void) | undefined;
  #next = 0;
  #failed = false;
  constructor(store?: Store) {
    this.#store = store;
  }

  record(record: RejectionRecord): void {
    const { type, at, connectionId, endpoint, code } = record;
    const safe = Object.freeze({ type, at, connectionId, endpoint, code });
    this.#records.push(safe);
    if (this.#records.length > 128) this.#records.shift();
    if (!this.#store) return;
    const key = `${endpoint}/${code}`;
    const pending = this.#pending.get(key);
    if (pending) pending.count = Math.min(Number.MAX_SAFE_INTEGER, pending.count + 1);
    else this.#pending.set(key, { record: safe, count: 1 });
    this.#schedule();
  }

  #schedule(): void {
    if (!this.#store || this.#active || this.#cancel || !this.#pending.size) return;
    const delay = this.#next - this.#store.ports.clock.monotonicMs();
    if (delay <= 0) this.#write();
    else
      this.#cancel = this.#store.ports.scheduler.after(delay, () => {
        this.#cancel = undefined;
        this.#write();
      });
  }

  #write(): void {
    const store = this.#store;
    if (!store || this.#active || !this.#pending.size) return;
    const batch = Array.from(this.#pending.values());
    this.#pending.clear();
    this.#next = store.ports.clock.monotonicMs() + 1000;
    this.#active = store
      .transact("transport.rejected", "code:transport", () => ({
        value: null,
        writes: {
          audit: batch.map(({ record, count }) => ({
            entity: "transport.rejected",
            id: record.endpoint,
            reason: record.code,
            decider: "rule:transport.reject",
            refs: { at: record.at, connectionId: record.connectionId, count },
          })),
        },
      }))
      .then(
        () => undefined,
        () => {
          this.#failed = true;
          return undefined;
        },
      )
      .finally(() => {
        this.#active = undefined;
        this.#schedule();
      });
  }

  #cancelTimer(): void {
    this.#cancel?.();
    this.#cancel = undefined;
  }

  /** Trusted shutdown/acceptance barrier; input never calls this to bypass the write rate. */
  async flush(): Promise<void> {
    do {
      this.#cancelTimer();
      if (this.#active) await this.#active;
      this.#cancelTimer();
      this.#write();
      if (this.#active) await this.#active;
    } while (this.#pending.size);
  }

  /** C6 can report degraded auditing; failed writes never grant transport authority. */
  get auditFailed(): boolean {
    return this.#failed;
  }
  snapshot(): readonly RejectionRecord[] {
    return this.#records.slice();
  }
}
