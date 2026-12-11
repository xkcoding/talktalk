import { describe, expect, test } from "bun:test";

import { rowKey, type Row } from "@talktalk/protocol";
import * as fc from "fast-check";

import {
  initialTopicState,
  markReconnectPending,
  reduceTopicFrame,
  type ChangedMessage,
  type SnapshotMessage,
} from "../../src/transport/reducer.ts";

const SUB_ID = "sub_01J00000000000000000000001" as const;
const REPO_ID = "repo_01J00000000000000000000001" as const;
const AGENT_ID = "agent_01J00000000000000000000001" as const;
const ATTEMPT_ID = "attempt_01J00000000000000000000001" as const;

function makeTaskRow(suffix: string, version: number, state: "queued" | "running" | "verifying" | "done"): Row {
  const id = `task_01J0000000000000000000000${suffix}` as const;
  return {
    entity: "task",
    id,
    state,
    since: "2026-12-10T12:00:00.000Z",
    asOf: `2026-12-10T12:00:${String(version).padStart(2, "0")}.000Z`,
    version,
    repoId: REPO_ID,
    kind: "change",
    changeId: `change-${suffix}`,
    title: `任务 ${suffix}`,
    instanceId: AGENT_ID,
    attemptId: ATTEMPT_ID,
    generation: 1,
    fixRounds: { used: 0, max: 2 },
    coverageGaps: [],
    reviewItemsOpen: 0,
  };
}

function makeSnapshot(seq: number, rows: Row[], chunk = { index: 0, last: true }): SnapshotMessage {
  return {
    type: "snapshot",
    subscriptionId: SUB_ID,
    asOf: "2026-12-10T12:00:00.000Z",
    seq,
    chunk,
    rows,
  };
}

function makeChanged(seq: number, id: string, row: Row | null): ChangedMessage {
  return {
    type: "changed",
    subscriptionId: SUB_ID,
    seq,
    entity: "task",
    id,
    row,
  };
}

describe("snapshot/change topic reducer", () => {
  test("applies live change with next seq and preserves immutable previous state", () => {
    const row1 = makeTaskRow("1", 1, "running");
    const snap = reduceTopicFrame(initialTopicState(), makeSnapshot(10, [row1]));
    expect(snap.action).toBe("applied");

    const updated = makeTaskRow("1", 2, "verifying");
    const res = reduceTopicFrame(snap.state, makeChanged(11, updated.id, updated));
    expect(res.action).toBe("applied");
    expect(res.state.lastSeq).toBe(11);
    expect(res.state.rows.get(rowKey("task", updated.id))).toEqual(updated);
    // Previous snapshot map was not mutated.
    expect(snap.state.rows.get(rowKey("task", row1.id))).toEqual(row1);
  });

  test("ignores duplicate or reordered seq without replacing state reference", () => {
    const row1 = makeTaskRow("1", 2, "running");
    const snap = reduceTopicFrame(initialTopicState(), makeSnapshot(10, [row1]));

    const dup = reduceTopicFrame(snap.state, makeChanged(10, row1.id, makeTaskRow("1", 3, "done")));
    expect(dup.action).toBe("ignored");
    expect(dup.state).toBe(snap.state);

    const old = reduceTopicFrame(snap.state, makeChanged(9, row1.id, makeTaskRow("1", 3, "done")));
    expect(old.action).toBe("ignored");
    expect(old.state).toBe(snap.state);
  });

  test("never overwrites a newer row version with an older version", () => {
    const newer = makeTaskRow("1", 5, "verifying");
    const snap = reduceTopicFrame(initialTopicState(), makeSnapshot(10, [newer]));

    const older = makeTaskRow("1", 4, "running");
    const res = reduceTopicFrame(snap.state, makeChanged(11, older.id, older));
    expect(res.action).toBe("applied");
    expect(res.state.lastSeq).toBe(11);
    expect(res.state.rows.get(rowKey("task", newer.id))).toEqual(newer);
  });

  test("applies per-topic seq gap (37 -> 41 with 38-40 on other topics) without resubscribing (C0 contract)", () => {
    const row1 = makeTaskRow("1", 1, "running");
    const snap = reduceTopicFrame(initialTopicState(), makeSnapshot(37, [row1]));
    expect(snap.action).toBe("applied");

    const updated = makeTaskRow("1", 2, "verifying");
    const gap = reduceTopicFrame(snap.state, makeChanged(41, updated.id, updated));
    expect(gap.action).toBe("applied");
    expect(gap.state.hasSnapshot).toBe(true);
    expect(gap.state.lastSeq).toBe(41);
    expect(gap.state.rows.get(rowKey("task", updated.id))).toEqual(updated);
  });

  test("requests resubscribe on out-of-order snapshot chunk index", () => {
    const row1 = makeTaskRow("1", 1, "running");
    const snap = reduceTopicFrame(initialTopicState(), makeSnapshot(10, [row1]));
    const pending = markReconnectPending(snap.state);

    const badChunk = reduceTopicFrame(pending, makeSnapshot(12, [row1], { index: 1, last: true }));
    expect(badChunk.action).toBe("resubscribe");
    expect(badChunk.state.hasSnapshot).toBe(false);
    // Previous rows stay visible (stale) until the fresh snapshot arrives.
    expect(badChunk.state.rows.get(rowKey("task", row1.id))).toEqual(row1);
  });

  test("replaces rows wholesale on reconnect snapshot (rollback invisibility)", () => {
    const committed = makeTaskRow("1", 1, "running");
    const rolledBackGhost = makeTaskRow("2", 1, "queued");
    const snap1 = reduceTopicFrame(initialTopicState(), makeSnapshot(10, [committed, rolledBackGhost]));
    const pending = markReconnectPending(snap1.state);
    expect(pending.rows.size).toBe(2);

    // Multi-chunk fresh snapshot omits the ghost row.
    const chunk0 = reduceTopicFrame(pending, makeSnapshot(15, [committed], { index: 0, last: false }));
    expect(chunk0.action).toBe("buffered");
    const chunk1 = reduceTopicFrame(chunk0.state, makeSnapshot(15, [], { index: 1, last: true }));
    expect(chunk1.action).toBe("applied");
    expect([...chunk1.state.rows.keys()]).toEqual([rowKey("task", committed.id)]);
  });

  test("property (fixed seed): final rows always equal last snapshot plus monotonic applied changes", () => {
    const eventArb = fc.oneof(
      fc.record({
        kind: fc.constant("snapshot" as const),
        seq: fc.integer({ min: 1, max: 40 }),
        rows: fc.array(
          fc.record({
            suffix: fc.constantFrom("1", "2", "3", "4"),
            version: fc.integer({ min: 1, max: 10 }),
            state: fc.constantFrom("queued" as const, "running" as const, "verifying" as const, "done" as const),
          }),
          { maxLength: 4 },
        ),
      }),
      fc.record({
        kind: fc.constant("change" as const),
        delta: fc.constantFrom(-1, 0, 1, 1, 2, 4),
        suffix: fc.constantFrom("1", "2", "3", "4"),
        version: fc.integer({ min: 1, max: 12 }),
        remove: fc.boolean(),
        state: fc.constantFrom("queued" as const, "running" as const, "verifying" as const, "done" as const),
      }),
    );

    fc.assert(
      fc.property(fc.array(eventArb, { minLength: 1, maxLength: 40 }), (events) => {
        let state = initialTopicState();
        let expected = new Map<string, Row>();
        let expectedSeq = 0;
        let expectedReady = false;

        for (const ev of events) {
          if (ev.kind === "snapshot") {
            const rows = ev.rows.map((r) => makeTaskRow(r.suffix, r.version, r.state));
            const res = reduceTopicFrame(state, makeSnapshot(ev.seq, rows));
            expect(res.action).toBe("applied");
            state = res.state;
            expected = new Map(rows.map((r) => [rowKey(r.entity, r.id), r]));
            expectedSeq = ev.seq;
            expectedReady = true;
          } else {
            const seq = Math.max(0, expectedSeq + ev.delta);
            const row = ev.remove ? null : makeTaskRow(ev.suffix, ev.version, ev.state);
            const id = `task_01J0000000000000000000000${ev.suffix}` as const;
            const res = reduceTopicFrame(state, makeChanged(seq, id, row));
            if (!expectedReady || seq <= expectedSeq) {
              expect(res.action).toBe("ignored");
            } else {
              expect(res.action).toBe("applied");
              const key = rowKey("task", id);
              const existing = expected.get(key);
              if (row === null) {
                expected.delete(key);
              } else if (existing === undefined || row.version >= existing.version) {
                expected.set(key, row);
              }
              expectedSeq = seq;
            }
            state = res.state;
          }
          expect(state.rows).toEqual(expected);
        }
      }),
      { seed: 20261210, numRuns: 100 },
    );
  });
});
