import type { Changed, Snapshot } from "../owner/messages.ts";
import type { Row } from "../owner/rows.ts";
// Rows of one subscription (spec "Subscriptions and snapshots", "Change stream", "Change
// deduplication by identity"): snapshot chunks are buffered and applied atomically at the last
// chunk, replacing every row. Several changes may share a `seq` (one transaction); a change is
// dropped only when its `seq` is below the last applied one, equals the snapshot's `seq`, or repeats
// an identity already applied at the current `seq` (INV-PROTOCOL-008). Gaps are normal.
import type { Infer } from "../schema.ts";

type SnapshotFrame = Infer<typeof Snapshot>;
type ChangedFrame = Infer<typeof Changed>;

export const rowKey = (entity: string, id: string): string => `${entity}/${id}`;

/**
 * The change identity `(seq, entity, id, rowVersion, op)`. A 1.0 frame without `op` / `rowVersion`
 * uses `row.version` and `delete` / `update` from `row`.
 */
export function changeIdentity(frame: ChangedFrame): string {
  const op = frame.op ?? (frame.row === null ? "delete" : "update");
  const version = frame.rowVersion ?? frame.row?.version ?? "";
  return JSON.stringify([frame.seq, frame.entity, frame.id, version, op]);
}

/** `violation`: the frame breaks the stream rules (chunk out of order); the client reconnects. */
export type ApplyOutcome = "applied" | "buffered" | "dropped" | "violation";

export class SubscriptionStore {
  #rows = new Map<string, Row>();
  #asOf: string | null = null;
  #seq = 0;
  /** Identities applied at `#seq`; `null` while `#seq` is the snapshot's (it reflects all of them). */
  #atSeq: Set<string> | null = null;
  #chunks: Row[] = [];
  #nextChunk = 0;
  #early: ChangedFrame[] = [];
  #ready = false;

  get rows(): ReadonlyMap<string, Row> {
    return this.#rows;
  }
  get asOf(): string | null {
    return this.#asOf;
  }
  get seq(): number {
    return this.#seq;
  }
  /** True once a full snapshot has been applied on the current connection. */
  get ready(): boolean {
    return this.#ready;
  }

  /** A new connection: the next snapshot replaces the rows; rows stay visible (stale) until then. */
  reset(): void {
    this.#chunks = [];
    this.#nextChunk = 0;
    this.#early = [];
    this.#ready = false;
  }

  applySnapshot(frame: SnapshotFrame): ApplyOutcome {
    if (frame.chunk.index !== this.#nextChunk) return "violation";
    this.#chunks.push(...frame.rows);
    this.#nextChunk += 1;
    if (!frame.chunk.last) return "buffered";
    this.#rows = new Map(this.#chunks.map((row) => [rowKey(row.entity, row.id), row]));
    this.#asOf = frame.asOf;
    this.#seq = frame.seq;
    this.#atSeq = null;
    this.#chunks = [];
    this.#nextChunk = 0;
    this.#ready = true;
    for (const change of this.#early) this.applyChanged(change);
    this.#early = [];
    return "applied";
  }

  applyChanged(frame: ChangedFrame): ApplyOutcome {
    if (!this.#ready) {
      this.#early.push(frame);
      return "buffered";
    }
    if (frame.seq < this.#seq) return "dropped";
    const identity = changeIdentity(frame);
    if (frame.seq === this.#seq) {
      if (this.#atSeq === null || this.#atSeq.has(identity)) return "dropped";
      this.#atSeq.add(identity);
    } else {
      this.#seq = frame.seq;
      this.#atSeq = new Set([identity]);
    }
    const key = rowKey(frame.entity, frame.id);
    if (frame.row === null) this.#rows.delete(key);
    else this.#rows.set(key, frame.row);
    return "applied";
  }
}
