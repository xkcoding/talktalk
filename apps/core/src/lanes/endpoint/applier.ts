// One lane-host connection's record stream on the core side (design D3, INV-DISPATCH-007). Records
// are applied strictly in arrival order. A record is acknowledged only after it and every record
// received before it on this connection committed: an `unavailable` commit (store busy or
// read-only) is retried with backoff and blocks the records behind it, because the lane host treats
// an acknowledgement as cumulative. A closed connection drops the rest without acknowledging; the
// lane host resends them after the next welcome. The queue behind a blocked head is bounded: past
// `maxQueued` records the applier stops and asks the caller to close the stream (backpressure by
// disconnect: the records stay in the lane host's durable journal and are replayed on reconnect).
import type { LaneId } from "@talktalk/protocol";

import type { Scheduler } from "../../kernel/ports.ts";
import type { Store } from "../../store/store.ts";
import type { JournalRecord } from "../journal/record.ts";
import { applyLaneRecord, type ApplyOutcome, type LaneRecordSink } from "./apply.ts";

const RETRY_FIRST_MS = 250;
const RETRY_CAP_MS = 5_000;
const MAX_QUEUED = 1_024;

export interface RecordApplierOptions {
  readonly store: Store;
  readonly laneId: LaneId;
  readonly sink: LaneRecordSink;
  readonly scheduler: Scheduler;
  /** Records waiting behind the head before the stream is closed (default 1024). */
  readonly maxQueued?: number;
  /** The queue overflowed: close the connection (called once; nothing more is applied). */
  readonly overflow?: () => void;
  /** A committed (applied, duplicate or refused) record, in offset order; sends its ack. */
  readonly committed: (record: JournalRecord, outcome: Exclude<ApplyOutcome, { kind: "unavailable" }>) => void;
}

export class RecordApplier {
  readonly #options: RecordApplierOptions;
  #chain: Promise<void> = Promise.resolve();
  #closed = false;
  readonly #wakers = new Set<() => void>();
  /** Records submitted and not yet finished; whether the head one waits out a backoff. */
  #pending = 0;
  #backingOff = false;
  #listeners: (() => void)[] = [];

  constructor(options: RecordApplierOptions) {
    this.#options = options;
  }

  /** Queues a record behind every record received before it. */
  submit(record: JournalRecord): void {
    if (this.#closed) return;
    if (this.#pending >= (this.#options.maxQueued ?? MAX_QUEUED)) {
      this.close();
      this.#options.overflow?.();
      return;
    }
    this.#pending += 1;
    this.#chain = this.#chain
      .then(() => this.#apply(record))
      .finally(() => {
        this.#pending -= 1;
        this.#notify();
      });
  }

  /** Resolves once nothing is in flight: every record finished, or the head one waits out a backoff. */
  settled(): Promise<void> {
    if (this.#quiet) return Promise.resolve();
    return new Promise((resolve) => this.#listeners.push(resolve));
  }

  get #quiet(): boolean {
    return this.#pending === 0 || this.#backingOff;
  }

  #notify(): void {
    if (!this.#quiet) return;
    for (const listener of this.#listeners.splice(0)) listener();
  }

  /** The connection closed: stop retrying and acknowledge nothing more. */
  close(): void {
    this.#closed = true;
    for (const wake of this.#wakers) wake();
    this.#wakers.clear();
  }

  /** Resolves when every submitted record committed or the applier closed. */
  get idle(): Promise<void> {
    return this.#chain;
  }

  async #apply(record: JournalRecord): Promise<void> {
    const { store, laneId, sink } = this.#options;
    for (let delay = RETRY_FIRST_MS; !this.#closed; delay = Math.min(delay * 2, RETRY_CAP_MS)) {
      const outcome = await applyLaneRecord(store, laneId, record, sink);
      if (outcome.kind !== "unavailable") {
        if (!this.#closed) this.#options.committed(record, outcome);
        return;
      }
      await this.#wait(delay);
    }
  }

  #wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        cancel();
        this.#wakers.delete(wake);
        this.#backingOff = false;
        resolve();
      };
      const cancel = this.#options.scheduler.after(ms, wake);
      this.#wakers.add(wake);
      this.#backingOff = true;
      this.#notify();
    });
  }
}
