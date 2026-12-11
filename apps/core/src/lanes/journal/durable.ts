// Journal-before-forward with an availability state (spec "Journal before forward"): records are
// appended strictly in submission order; while the journal cannot be written the queue waits and
// is retried on the injected scheduler, nothing is forwarded, and outbound writes are refused
// (so an `out` record can never be ordered before an agent line that arrived earlier).
import type { Cancel } from "@talktalk/protocol";

import type { Clock, Scheduler } from "../../kernel/ports.ts";
import { Journal, JournalUnavailableError } from "./journal.ts";
import type { JournalPayload, JournalRecord } from "./record.ts";

export interface DurableJournalOptions {
  readonly clock: Pick<Clock, "wallMs" | "monotonicMs">;
  readonly scheduler: Scheduler;
  /** Delay between append attempts while the journal is unavailable. */
  readonly retryMs: number;
  /** Called once on each change: false when an append fails, true when one succeeds again. */
  readonly onAvailability?: (available: boolean) => void;
}

interface Pending {
  readonly payload: JournalPayload;
  readonly connEpoch: number;
  readonly resolve: (record: JournalRecord) => void;
  readonly reject: (error: Error) => void;
}

export class JournalClosedError extends Error {
  constructor() {
    super("journal_closed");
    this.name = "JournalClosedError";
  }
}

export class DurableJournal {
  readonly journal: Journal;
  readonly #options: DurableJournalOptions;
  readonly #queue: Pending[] = [];
  #available = true;
  #retry: Cancel | undefined;
  #closed = false;

  constructor(journal: Journal, options: DurableJournalOptions) {
    this.journal = journal;
    this.#options = options;
  }

  get available(): boolean {
    return this.#available;
  }

  get head(): number {
    return this.journal.head;
  }

  /** Resolves with the record once it is durable; waits (in order) while the journal is unavailable. */
  record(payload: JournalPayload, connEpoch: number): Promise<JournalRecord> {
    if (this.#closed) return Promise.reject(new JournalClosedError());
    const done = new Promise<JournalRecord>((resolve, reject) => {
      this.#queue.push({ payload, connEpoch, resolve, reject });
    });
    if (this.#queue.length === 1 && this.#retry === undefined) this.#drain();
    return done;
  }

  /** One attempt, only when nothing is queued (keeps offset order): the record, or `undefined`. */
  tryRecord(payload: JournalPayload, connEpoch: number): JournalRecord | undefined {
    if (this.#closed || this.#queue.length > 0) return undefined;
    try {
      const record = this.journal.append(payload, connEpoch, this.#at());
      this.#setAvailable(true);
      return record;
    } catch (error) {
      if (!(error instanceof JournalUnavailableError)) throw error;
      this.#setAvailable(false);
      return undefined;
    }
  }

  /** Rejects every waiting record and stops retrying. */
  close(): void {
    this.#closed = true;
    this.#retry?.();
    this.#retry = undefined;
    for (const pending of this.#queue.splice(0)) pending.reject(new JournalClosedError());
  }

  #at() {
    return { wallMs: this.#options.clock.wallMs(), monoMs: this.#options.clock.monotonicMs() };
  }

  #drain(): void {
    this.#retry = undefined;
    for (let pending = this.#queue[0]; pending !== undefined && !this.#closed; pending = this.#queue[0]) {
      let record: JournalRecord;
      try {
        record = this.journal.append(pending.payload, pending.connEpoch, this.#at());
      } catch (error) {
        if (!(error instanceof JournalUnavailableError)) {
          this.#queue.shift();
          pending.reject(error instanceof Error ? error : new Error(String(error)));
          continue;
        }
        this.#setAvailable(false);
        this.#armRetry();
        return;
      }
      this.#queue.shift();
      this.#setAvailable(true);
      pending.resolve(record);
    }
  }

  #armRetry(): void {
    if (this.#retry !== undefined || this.#closed) return;
    this.#retry = this.#options.scheduler.after(this.#options.retryMs, () => this.#drain());
  }

  #setAvailable(available: boolean): void {
    if (available === this.#available) return;
    this.#available = available;
    this.#options.onAvailability?.(available);
  }
}
