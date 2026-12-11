import type { Changed, Infer, Row, Snapshot } from "@talktalk/protocol";
import { rowKey } from "@talktalk/protocol";

export type SnapshotMessage = Infer<typeof Snapshot>;
export type ChangedMessage = Infer<typeof Changed>;

export interface TopicState {
  readonly rows: ReadonlyMap<string, Row>;
  readonly asOf: string | null;
  readonly lastSeq: number;
  readonly hasSnapshot: boolean;
  readonly pendingChunks: readonly Row[];
  readonly nextChunkIndex: number;
}

export type ReduceResult =
  | { readonly action: "applied"; readonly state: TopicState }
  | { readonly action: "buffered"; readonly state: TopicState }
  | { readonly action: "ignored"; readonly state: TopicState }
  | { readonly action: "resubscribe"; readonly state: TopicState };

export function initialTopicState(): TopicState {
  return {
    rows: new Map(),
    asOf: null,
    lastSeq: 0,
    hasSnapshot: false,
    pendingChunks: [],
    nextChunkIndex: 0,
  };
}

/**
 * Mark a topic ready for a new session's snapshot while keeping existing rows visible (stale)
 * until the full snapshot arrives.
 */
export function markReconnectPending(state: TopicState): TopicState {
  return {
    rows: state.rows,
    asOf: state.asOf,
    lastSeq: state.lastSeq,
    hasSnapshot: false,
    pendingChunks: [],
    nextChunkIndex: 0,
  };
}

function rowVersion(row: Row): number {
  return "version" in row && typeof row.version === "number" ? row.version : 0;
}

function reduceSnapshot(state: TopicState, frame: SnapshotMessage): ReduceResult {
  if (frame.chunk.index !== state.nextChunkIndex) {
    return {
      action: "resubscribe",
      state: markReconnectPending(state),
    };
  }
  const combined = [...state.pendingChunks, ...frame.rows];
  if (!frame.chunk.last) {
    return {
      action: "buffered",
      state: {
        ...state,
        pendingChunks: combined,
        nextChunkIndex: state.nextChunkIndex + 1,
      },
    };
  }
  const nextRows = new Map<string, Row>();
  for (const row of combined) {
    nextRows.set(rowKey(row.entity, row.id), row);
  }
  return {
    action: "applied",
    state: {
      rows: nextRows,
      asOf: frame.asOf,
      lastSeq: frame.seq,
      hasSnapshot: true,
      pendingChunks: [],
      nextChunkIndex: 0,
    },
  };
}

function reduceChanged(state: TopicState, frame: ChangedMessage): ReduceResult {
  if (!state.hasSnapshot) {
    return { action: "ignored", state };
  }
  if (frame.seq <= state.lastSeq) {
    return { action: "ignored", state };
  }
  // Per C0 (packages/protocol/src/client/store.ts): seq is a global audit sequence shared
  // across topics, so gaps on one topic (e.g. 37 -> 41) are normal and applied in order.
  const key = rowKey(frame.entity, frame.id);
  const existing = state.rows.get(key);
  if (frame.row !== null && existing !== undefined && rowVersion(frame.row) < rowVersion(existing)) {
    return {
      action: "applied",
      state: {
        ...state,
        lastSeq: frame.seq,
      },
    };
  }
  const nextRows = new Map(state.rows);
  if (frame.row === null) {
    nextRows.delete(key);
  } else {
    nextRows.set(key, frame.row);
  }
  const nextAsOf =
    frame.row !== null && "asOf" in frame.row && typeof frame.row.asOf === "string" ? frame.row.asOf : state.asOf;
  return {
    action: "applied",
    state: {
      ...state,
      rows: nextRows,
      asOf: nextAsOf,
      lastSeq: frame.seq,
    },
  };
}

export function reduceTopicFrame(state: TopicState, frame: SnapshotMessage | ChangedMessage): ReduceResult {
  return frame.type === "snapshot" ? reduceSnapshot(state, frame) : reduceChanged(state, frame);
}
