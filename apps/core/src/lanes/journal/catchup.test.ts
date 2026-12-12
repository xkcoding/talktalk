// Acknowledged offsets and exactly-once catch-up (task 1.2, INV-DISPATCH-007).
import { describe, expect, test } from "bun:test";
import path from "node:path";

import { fakePorts } from "../../kernel/fakes.ts";
import { applyLaneRecord } from "../endpoint/apply.ts";
import { applications, auditSink, LANE_A, openLaneStore, range, tempDir } from "../testing/support.ts";
import { AckState, ackedOffsetFile } from "./acked.ts";
import { openJournalFile } from "./file.ts";
import { Journal } from "./journal.ts";

async function laneWithRecords(count: number) {
  const dir = tempDir("catchup");
  const journal = Journal.open(openJournalFile(path.join(dir, "journal.ndjson")));
  for (let n = 0; n < count; n += 1) journal.append({ dir: "in", line: `{"n":${n}}` }, 1, { wallMs: n, monoMs: n });
  const ports = fakePorts();
  const dbPath = path.join(dir, "core.db");
  const ack = new AckState(ackedOffsetFile(path.join(dir, "acked.json")));
  return { dir, journal, ports, dbPath, ack, store: await openLaneStore(dbPath, ports) };
}

/** One reconnect: replay everything after the acknowledged offset, apply, then acknowledge. */
async function reconnect(lane: Awaited<ReturnType<typeof laneWithRecords>>, coreAcked: number, ackUpTo = Infinity) {
  const outcomes: string[] = [];
  for (const record of lane.ack.replay(lane.journal, coreAcked)) {
    const outcome = await applyLaneRecord(lane.store, LANE_A, record, auditSink);
    outcomes.push(`${outcome.kind}:${outcome.offset}`);
    if (record.offset <= ackUpTo) lane.ack.ack(outcome.offset, lane.journal.head);
  }
  return outcomes;
}

describe("INV-DISPATCH-007 acknowledged offsets and catch-up", () => {
  test("records 41 to 57 produced while the core was down are applied once, in offset order", async () => {
    const lane = await laneWithRecords(58);
    for (const record of lane.journal.after(-1).slice(0, 41)) {
      await applyLaneRecord(lane.store, LANE_A, record, auditSink);
      lane.ack.ack(record.offset, lane.journal.head);
    }
    expect(lane.ack.acked).toBe(40);
    // The core restarted: it remembers no acknowledged offset (-1); the lane host's file says 40.
    const outcomes = await reconnect(lane, -1);
    expect(outcomes).toEqual(range(41, 57).map((offset) => `applied:${offset}`));
    expect(applications(lane.store, LANE_A, range(0, 57))).toEqual(range(0, 57).map(() => 1));
    expect(new AckState(ackedOffsetFile(path.join(lane.dir, "acked.json"))).acked).toBe(57);
  });

  test("a record whose (laneId, offset) was already committed applies nothing and is acknowledged again", async () => {
    const lane = await laneWithRecords(3);
    await reconnect(lane, -1);
    const again = lane.journal.after(0)[0];
    if (again === undefined) throw new Error("record 1 missing");
    expect(await applyLaneRecord(lane.store, LANE_A, again, auditSink)).toEqual({ kind: "duplicate", offset: 1 });
    expect(lane.ack.ack(1, lane.journal.head)).toBe(true);
    expect(applications(lane.store, LANE_A, [0, 1, 2])).toEqual([1, 1, 1]);
  });

  test("a crash between the commit of 41 and its acknowledgement resends 41 without a second apply", async () => {
    const lane = await laneWithRecords(45);
    await reconnect(lane, -1, 40);
    expect(lane.ack.acked).toBe(40);
    lane.store.close();
    lane.store = await openLaneStore(lane.dbPath, lane.ports);
    const outcomes = await reconnect(lane, -1);
    expect(outcomes).toEqual(["duplicate:41", "duplicate:42", "duplicate:43", "duplicate:44"]);
    expect(applications(lane.store, LANE_A, range(0, 44))).toEqual(range(0, 44).map(() => 1));
    expect(lane.ack.acked).toBe(44);
  });

  test("the welcome's acknowledged offset skips records the core already holds", async () => {
    const lane = await laneWithRecords(10);
    await reconnect(lane, -1, 3);
    expect(lane.ack.replay(lane.journal, 9)).toEqual([]);
    expect(lane.ack.replay(lane.journal, 7).map((record) => record.offset)).toEqual([8, 9]);
  });

  test("an acknowledgement beyond the journal head is refused", async () => {
    const lane = await laneWithRecords(2);
    expect(lane.ack.ack(5, lane.journal.head)).toBe(false);
    expect(lane.ack.acked).toBe(-1);
  });
});
