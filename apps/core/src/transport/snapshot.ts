import {
  Changed,
  CoreFrame,
  FRAME_LIMITS,
  Row,
  changeIdentity,
  encodeFrame,
  errorFrom,
  topicOfRow,
  type Infer,
  type SubscriptionId,
} from "@talktalk/protocol";

import type { Store } from "../store/store.ts";
import type { ChangeEvent, RecordRow, Snapshot, StateRow } from "../store/types.ts";

class FrameLimit extends Error {}

type Change = Omit<Infer<typeof Changed>, "type" | "subscriptionId" | "seq">;
export interface Projection {
  rows(snapshot: Snapshot): readonly Row[];
  changes(event: ChangeEvent): readonly Change[];
}

const state = (row: StateRow): Row => {
  const decoded = Row.decode({
    ...row.fields,
    entity: row.entity,
    id: row.id,
    version: row.version,
    asOf: row.asOf,
    state: row.state,
    since: row.since,
    ...(row.reason === undefined ? {} : { reason: row.reason }),
  });
  if (!decoded.ok) throw new Error("invalid_projection");
  return decoded.value;
};
/** A record owner (C10 etc.) supplies its projection; no generic record fields leave the core. */
export function projection(records: {
  row(record: RecordRow): readonly Row[];
  deleted(kind: string, id: string, version: number): readonly Change[];
}): Projection {
  return {
    rows: (snapshot) => [...snapshot.rows.map(state), ...snapshot.records.flatMap((row) => records.row(row))],
    changes(event) {
      if (event.kind === "outbox") return [];
      if (event.kind === "deleted")
        return event.entity.includes(".")
          ? records.deleted(event.entity, event.id, event.version)
          : [{ entity: event.entity, id: event.id, row: null, rowVersion: event.version, op: "delete" }];
      const rows = event.kind === "row" ? [state(event.row)] : records.row(event.record);
      return rows.map((row) => ({ entity: row.entity, id: row.id, row, op: event.op, rowVersion: row.version }));
    },
  };
}

export function openCommittedView(
  store: Pick<Store, "subscribe" | "snapshot">,
  topics: readonly string[],
  onChange: (event: ChangeEvent) => void,
) {
  let cut = Infinity;
  const close = store.subscribe(topics, (event) => {
    if (event.seq > cut) onChange(event);
  });
  try {
    const snapshot = store.snapshot(topics);
    cut = snapshot.seq;
    return { snapshot, close };
  } catch (error) {
    close();
    throw error;
  }
}

export interface SnapshotSink {
  /** false means not accepted; resume by calling drain once the sink has capacity. */
  offer(frame: CoreFrame): boolean;
  fail(frame: CoreFrame): void;
}

export interface SnapshotOptions {
  store: Pick<Store, "subscribe" | "snapshot">;
  projection: Projection;
  subscriptionId: SubscriptionId;
  topics: readonly string[];
  sink: SnapshotSink;
  safe(value: unknown): boolean;
}

/** Owns one subscription's committed cut, immutable snapshot and ordered post-cut buffer. */
export class SnapshotStream {
  readonly #options: SnapshotOptions;
  readonly #members = new Set<string>();
  readonly #queue: { frame: CoreFrame; bytes: number }[] = [];
  #bytes = 0;
  #stop: (() => void) | undefined;
  #snapshot: Generator<CoreFrame> | undefined;
  #pending: CoreFrame | undefined;
  #pumping = false;
  #closed = false;
  #seq = 0;
  readonly #identities = new Set<string>();

  constructor(options: SnapshotOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#stop || this.#closed) return;
    const o = this.#options;
    // Dynamic topic tables use the base topic; projection membership scopes them to a task.
    const topics = [...new Set(o.topics.map((topic) => topic.split(":")[0] ?? topic))];
    let initializing = true;
    const early: ChangeEvent[] = [];
    let earlyBytes = 0;
    try {
      const view = openCommittedView(o.store, topics, (event) => {
        if (initializing) {
          earlyBytes += Buffer.byteLength(JSON.stringify(event));
          if (early.length >= 1024 || earlyBytes > 8 * 1024 * 1024) this.#overflow();
          else early.push(event);
        } else this.#accept(event);
      });
      this.#stop = view.close;
      this.#seq = view.snapshot.seq;
      const rows = o.projection.rows(view.snapshot).filter((row) => o.topics.includes(topicOfRow(row)));
      for (const row of rows) this.#members.add(`${row.entity}/${row.id}`);
      this.#snapshot = this.#chunks(rows, view.snapshot);
      initializing = false;
      for (const event of early) this.#accept(event, false);
      if (this.#closed) {
        view.close();
        return;
      }
      this.drain();
    } catch {
      this.#overflow();
    }
  }

  close(): void {
    this.#closed = true;
    this.#stop?.();
    this.#queue.length = 0;
    this.#bytes = 0;
    this.#pending = undefined;
    this.#snapshot = undefined;
    this.#members.clear();
    this.#identities.clear();
  }

  #overflow(): void {
    if (this.#closed) return;
    this.close();
    this.#options.sink.fail({
      type: "error",
      error: errorFrom("unavailable", "resnapshot_required", { details: { resnapshotRequired: true } }),
      fatal: true,
      ref: { subscriptionId: this.#options.subscriptionId },
    });
  }

  #limit(): void {
    if (this.#closed) return;
    this.close();
    this.#options.sink.fail({
      type: "error",
      error: errorFrom("frame_too_large", "projection_limit", { details: { limit: FRAME_LIMITS.owner } }),
      fatal: false,
      ref: { subscriptionId: this.#options.subscriptionId },
    });
  }

  *#chunks(rows: readonly Row[], snapshot: Snapshot): Generator<CoreFrame> {
    let index = 0;
    let chunk: Row[] = [];
    let bytes = 0;
    const frame = (last: boolean): CoreFrame => ({
      type: "snapshot",
      subscriptionId: this.#options.subscriptionId,
      asOf: snapshot.asOf,
      seq: snapshot.seq,
      chunk: { index, last },
      rows: chunk,
    });
    for (const row of rows) {
      const size = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (size > FRAME_LIMITS.owner - 1024) throw new FrameLimit("projection_too_large");
      if (bytes + size > FRAME_LIMITS.owner - 1024) {
        yield frame(false);
        index += 1;
        chunk = [];
        bytes = 0;
      }
      chunk.push(row);
      bytes += size;
    }
    yield frame(true);
  }

  #accept(event: ChangeEvent, drain = true): void {
    if (this.#closed || event.seq < this.#seq) return;
    try {
      if (event.seq > this.#seq) {
        this.#seq = event.seq;
        this.#identities.clear();
      }
      for (const change of this.#options.projection.changes(event)) {
        const key = `${change.entity}/${change.id}`;
        const included = change.row !== null && this.#options.topics.includes(topicOfRow(change.row));
        if (!included && !this.#members.has(key)) continue;
        const frame: Infer<typeof Changed> = {
          ...change,
          type: "changed",
          subscriptionId: this.#options.subscriptionId,
          seq: event.seq,
          ...(!included ? { row: null, op: "delete" } : {}),
        };
        const identity = changeIdentity(frame);
        if (this.#identities.has(identity)) continue;
        this.#identities.add(identity);
        // Bound identity memory too, even if the sink keeps up with an unbounded equal-seq source.
        if (this.#identities.size > 1024) {
          this.#overflow();
          return;
        }
        if (included) this.#members.add(key);
        else this.#members.delete(key);
        const bytes = Buffer.byteLength(encodeFrame(frame));
        if (bytes > FRAME_LIMITS.owner) {
          this.#limit();
          return;
        }
        if (this.#queue.length >= 1024 || this.#bytes + bytes > 8 * 1024 * 1024) {
          this.#overflow();
          return;
        }
        this.#queue.push({ frame, bytes });
        this.#bytes += bytes;
      }
      if (drain) this.drain();
    } catch {
      this.#overflow();
    }
  }

  drain(): void {
    if (this.#pumping || this.#closed) return;
    this.#pumping = true;
    try {
      while (!this.#closed) {
        if (!this.#pending && this.#snapshot) {
          const next = this.#snapshot.next();
          if (next.done) this.#snapshot = undefined;
          else this.#pending = next.value;
        }
        const frame = this.#pending ?? this.#queue[0]?.frame;
        if (!frame) break;
        if (Buffer.byteLength(encodeFrame(frame)) > FRAME_LIMITS.owner) {
          this.#limit();
          break;
        }
        if (!CoreFrame.decode(frame).ok || !this.#options.safe(frame)) {
          this.#overflow();
          break;
        }
        if (!this.#options.sink.offer(frame)) break;
        if (this.#closed) break;
        if (this.#pending) this.#pending = undefined;
        else {
          const removed = this.#queue.shift();
          this.#bytes -= removed?.bytes ?? 0;
        }
      }
    } catch (error) {
      if (error instanceof FrameLimit) this.#limit();
      else this.#overflow();
    } finally {
      this.#pumping = false;
    }
  }
}
