// Contiguous acknowledgement (spec "Acknowledged offsets and exactly-once catch-up",
// INV-DISPATCH-007): a record whose commit came back unavailable is retried and blocks every later
// acknowledgement on the connection, so a cumulative ack can never skip an uncommitted record.
import { expect, test } from "bun:test";
import path from "node:path";

import { PROTOCOL_VERSION } from "@talktalk/protocol";

import { drive, fakePorts } from "../../kernel/fakes.ts";
import { framePair } from "../frames.ts";
import type { JournalRecord } from "../journal/record.ts";
import { hashToken, writeLaneRecord } from "../records.ts";
import { TOKEN_A } from "../testing/host.ts";
import { applications, auditSink, injectStoreBusy, LANE_A, openLaneStore, tempDir } from "../testing/support.ts";
import { LaneEndpoint } from "./endpoint.ts";

const record = (offset: number): JournalRecord => ({
  offset,
  connEpoch: 1,
  dir: "in",
  at: { wallMs: offset, monoMs: offset },
  line: `{"n":${offset}}`,
});

const typeOf = (frame: unknown): unknown =>
  typeof frame === "object" && frame !== null ? Reflect.get(frame, "type") : undefined;

/** An endpoint with one welcomed lane-host connection whose `lane.record` commits `busy` may refuse. */
async function welcomed(busy: (offset: number) => boolean, maxQueuedRecords?: number) {
  const controlDir = path.join(tempDir("ack"), "ctl");
  const lane = { laneId: LANE_A, tokenHash: hashToken(TOKEN_A), hostPid: null, hostStart: null, agentRealPath: null };
  writeLaneRecord(controlDir, lane);
  const ports = fakePorts();
  const store = await openLaneStore(path.join(controlDir, "core.db"), ports);
  injectStoreBusy(store, (args) => busy(Number(args["offset"])));
  const endpoint = new LaneEndpoint({
    store,
    controlDir,
    ports,
    sink: auditSink,
    ...(maxQueuedRecords === undefined ? {} : { maxQueuedRecords }),
  });
  const [host, core] = framePair();
  endpoint.accept(core);
  const acks: number[] = [];
  const ackWaiters: { offset: number; resolve: () => void }[] = [];
  const welcome = new Promise<void>((resolve) =>
    host.onLine((line) => {
      const frame: unknown = JSON.parse(line);
      if (typeOf(frame) === "lane.welcome") resolve();
      if (typeOf(frame) !== "lane.ack" || typeof frame !== "object" || frame === null) return;
      const offset = Number(Reflect.get(frame, "offset"));
      acks.push(offset);
      for (const waiter of ackWaiters.filter((entry) => entry.offset === offset)) waiter.resolve();
    }),
  );
  host.send({
    type: "lane.hello",
    laneId: LANE_A,
    laneToken: TOKEN_A,
    protocolVersion: PROTOCOL_VERSION,
    hostPid: 4242,
    agentPid: null,
    connEpoch: 1,
    journalHead: 2,
  });
  await welcome;
  const acked = (offset: number) => new Promise<void>((resolve) => ackWaiters.push({ offset, resolve }));
  return { ports, store, host, acks, acked };
}

test("INV-DISPATCH-007 an unavailable commit blocks later acks until it commits", async () => {
  let busyLeft = 3; // offset 1 is busy three times, then commits
  const { ports, store, host, acks, acked } = await welcomed((offset) => offset === 1 && (busyLeft -= 1) >= 0);
  const last = acked(2);
  for (const offset of [0, 1, 2]) host.send({ type: "lane.record", record: record(offset) });
  await drive(ports.time, last);
  expect(acks).toEqual([0, 1, 2]);
  expect(applications(store, LANE_A, [0, 1, 2])).toEqual([1, 1, 1]);
  store.close();
});

test("INV-DISPATCH-007 a connection that closes while a record is unavailable acks nothing after it", async () => {
  let attempts = 0;
  const retried: { resolve?: () => void } = {};
  const twice = new Promise<void>((resolve) => (retried.resolve = resolve));
  const { ports, store, host, acks } = await welcomed((offset) => {
    if (offset !== 1) return false;
    attempts += 1;
    if (attempts === 2) retried.resolve?.();
    return true;
  });
  for (const offset of [0, 1, 2]) host.send({ type: "lane.record", record: record(offset) });
  await drive(ports.time, twice); // offset 1 was refused and retried once
  host.close();
  for (let step = 0; step < 50; step += 1) ports.time.advanceToNext();
  await Promise.resolve();
  expect(acks).toEqual([0]);
  expect(applications(store, LANE_A, [0, 1, 2])).toEqual([1, 0, 0]);
  expect(attempts).toBe(2);
  store.close();
});

test("INV-DISPATCH-007 records queued behind an unavailable commit are bounded: past the cap the stream is closed", async () => {
  const { store, host, acks } = await welcomed((offset) => offset === 1, 4);
  const closed = new Promise<void>((resolve) => host.onClose(resolve));
  for (let offset = 0; offset < 10; offset += 1) host.send({ type: "lane.record", record: record(offset) });
  await closed; // the lane host reconnects and replays from its acknowledged offset
  expect(acks.filter((offset) => offset > 0)).toEqual([]); // nothing past the blocked record
  expect(applications(store, LANE_A, [1, 2])).toEqual([0, 0]);
  store.close();
}, 3_000);
