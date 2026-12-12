// Forwarding of durable journal records to the current core connection (design D3). Records enter
// only after the journal returned them (INV-LANE-001); after a welcome every record beyond the
// acknowledged offset is resent in order before live records follow; an acknowledgement trims the
// backlog. Records produced while no core is connected wait here (and in the journal).
import type { AckState } from "../journal/acked.ts";
import type { Journal } from "../journal/journal.ts";
import type { JournalRecord } from "../journal/record.ts";

export interface RecordSink {
  send(record: JournalRecord): void;
}

export class Forwarder {
  readonly #journal: Journal;
  readonly #ack: AckState;
  #backlog: JournalRecord[];
  #sink: RecordSink | undefined;
  readonly #ackWaiters: { offset: number; resolve: () => void }[] = [];

  constructor(journal: Journal, ack: AckState) {
    this.#journal = journal;
    this.#ack = ack;
    this.#backlog = journal.after(ack.acked);
  }

  /** Records not yet acknowledged by a core. */
  get backlog(): number {
    return this.#backlog.length;
  }

  /** A durable record: sent at once when a core is attached, kept otherwise. */
  push(record: JournalRecord): void {
    this.#backlog.push(record);
    this.#sink?.send(record);
  }

  /** A welcomed core connection: drop what it already holds, resend the rest in offset order. */
  attach(sink: RecordSink, coreAcked: number): void {
    this.acknowledge(coreAcked);
    this.#sink = sink;
    for (const record of this.#backlog) sink.send(record);
  }

  detach(sink: RecordSink): void {
    if (this.#sink === sink) this.#sink = undefined;
  }

  /** The core committed every record up to `offset`. False for an offset beyond the journal head. */
  acknowledge(offset: number): boolean {
    if (offset < 0) return true;
    if (!this.#ack.ack(offset, this.#journal.head)) return false;
    const acked = this.#ack.acked;
    this.#backlog = this.#backlog.filter((record) => record.offset > acked);
    for (const waiter of this.#ackWaiters.filter((entry) => entry.offset <= acked)) {
      this.#ackWaiters.splice(this.#ackWaiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    return true;
  }

  /** Resolves once the core acknowledged `offset` (at once if it already did). */
  whenAcked(offset: number): Promise<void> {
    if (offset <= this.#ack.acked) return Promise.resolve();
    return new Promise((resolve) => this.#ackWaiters.push({ offset, resolve }));
  }
}
