import type { ErrorCode, Timestamp } from "@talktalk/protocol";

interface RejectionRecord {
  readonly type: "transport.rejected";
  readonly at: Timestamp;
  readonly connectionId: string;
  readonly endpoint: "owner" | "helper";
  readonly code: ErrorCode;
}

/** Bounded local diagnostics: no raw frame, claimed identity, token, or exception text. */
export class RejectionLog {
  readonly #records: RejectionRecord[] = [];
  record(record: RejectionRecord): void {
    const { type, at, connectionId, endpoint, code } = record;
    this.#records.push(Object.freeze({ type, at, connectionId, endpoint, code }));
    if (this.#records.length > 128) this.#records.shift();
  }
  snapshot(): readonly RejectionRecord[] {
    return this.#records.slice();
  }
}
