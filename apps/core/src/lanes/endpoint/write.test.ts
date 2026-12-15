import { expect, test } from "bun:test";

import { encodeFrame, FRAME_LIMITS, PROTOCOL_VERSION, type LaneId } from "@talktalk/protocol";

import { SocketFrames } from "../frames.ts";
import { hashToken, writeLaneRecord } from "../records.ts";
import { nextEvent } from "../testing/core.ts";
import { hostRig, TOKEN_A, TOKEN_B } from "../testing/host.ts";
import { LANE_A, LANE_B } from "../testing/support.ts";
import type { LaneEndpoint } from "./endpoint.ts";

const request = { outboxId: "effect_01JF00000000000000000000R1", claimEpoch: 1, line: "answer" } as const;
const frame = encodeFrame({ type: "lane.write", ...request });
const unsent = { written: false, code: "no_lane_host" } as const;
const lost = { written: "unknown", code: "outcome_unknown" } as const;
const callId = "call_01JF00000000000000000000A1";
const answer = { ok: true, value: { answer: { optionId: "yes" } } } as const;
const answerFrame = encodeFrame({ type: "lane.ttReply", callId, ...answer });

/** Use real framing and control exactly how many bytes the socket accepts. */
async function attach(endpoint: LaneEndpoint, laneId: LaneId, laneToken: string) {
  let room = Infinity;
  let sent = "";
  const port = new SocketFrames(
    {
      write(bytes: Uint8Array) {
        const count = Math.min(bytes.length, room);
        sent += new TextDecoder().decode(bytes.subarray(0, count));
        room -= count;
        return count;
      },
      end() {},
    },
    FRAME_LIMITS.lane,
  );
  const receive = (message: object) => port.data(new TextEncoder().encode(encodeFrame(message)));
  const ready = nextEvent(endpoint, (event) => event.kind === "connected" && event.laneId === laneId);
  endpoint.accept(port);
  receive({
    type: "lane.hello",
    laneId,
    laneToken,
    protocolVersion: PROTOCOL_VERSION,
    hostPid: 4242,
    agentPid: null,
    connEpoch: 1,
    journalHead: -1,
  });
  await ready;
  sent = "";
  return {
    write: (claimEpoch = 1) => endpoint.write(laneId, { ...request, claimEpoch }),
    deliver: () => endpoint.deliver(laneId, callId, answer),
    close: () => port.ended(),
    sent: () => sent,
    allow(bytes: number) {
      room = bytes;
      port.drain();
    },
    receive,
  };
}

async function connected() {
  const { endpoint, store } = await hostRig();
  const lane = await attach(endpoint, LANE_A, TOKEN_A);
  return {
    ...lane,
    close() {
      lane.close();
      store.close();
    },
  };
}

test("INV-OUTBOX-002 another lane cannot confirm writes or deliveries with identical keys", async () => {
  const { endpoint, store, controlDir } = await hostRig();
  writeLaneRecord(controlDir, {
    laneId: LANE_B,
    tokenHash: hashToken(TOKEN_B),
    hostPid: null,
    hostStart: null,
    agentRealPath: null,
  });
  const a = await attach(endpoint, LANE_A, TOKEN_A);
  const b = await attach(endpoint, LANE_B, TOKEN_B);
  const pendingA = Promise.all([a.write(), a.deliver()]);
  const pendingB = Promise.all([b.write(), b.deliver()]);
  b.receive({ type: "lane.writeResult", outboxId: request.outboxId, claimEpoch: 1, written: true });
  b.receive({ type: "lane.ttDelivery", callId, delivered: true });
  a.close();
  b.close();
  store.close();
  expect(await pendingB).toEqual([{ written: true }, "delivered"]);
  expect(await pendingA).toEqual([lost, "outcome_unknown"]);
});

test("INV-OUTBOX-002 close before send reports no_lane_host without a write frame", async () => {
  const lane = await connected();
  lane.close();
  expect(await lane.write()).toEqual(unsent);
  expect(lane.sent()).toBe("");
});

test("INV-OUTBOX-002 close after send before reply leaves the write unknown", async () => {
  const lane = await connected();
  const result = lane.write();
  lane.close();
  expect(lane.sent()).toBe(frame);
  expect(await result).toEqual(lost);
});

test("INV-OUTBOX-002 a matching write result wins over the following close", async () => {
  const lane = await connected();
  const result = lane.write();
  lane.receive({ type: "lane.writeResult", outboxId: request.outboxId, claimEpoch: 1, written: true });
  lane.close();
  expect(lane.sent()).toBe(frame);
  expect(await result).toEqual({ written: true });
});

test("INV-OUTBOX-002 only complete frames are unknown when the socket closes during drain", async () => {
  const lane = await connected();
  lane.allow(frame.length - 1);
  const first = lane.write();
  const second = lane.write(2);
  const third = lane.write(3);
  lane.allow(2); // Finish the first frame and accept one byte of the second.
  lane.close();
  expect(lane.sent()).toBe(frame + "{");
  expect(await second).toEqual(unsent);
  expect(await third).toEqual(unsent);
  expect(await first).toEqual(lost);
});

test("INV-OUTBOX-002 close before tt answer send reports no_lane_host", async () => {
  const lane = await connected();
  lane.close();
  expect(await lane.deliver()).toBe("no_lane_host");
  expect(lane.sent()).toBe("");
});

test("INV-OUTBOX-002 close after tt answer send without a matching reply reports outcome_unknown", async () => {
  const lane = await connected();
  const result = lane.deliver();
  lane.receive({ type: "lane.ttDelivery", callId: "call_01JF00000000000000000000B2", delivered: true });
  lane.close();
  expect(lane.sent()).toBe(answerFrame);
  expect(await result).toBe("outcome_unknown");
});

test.each([true, false])("INV-OUTBOX-002 tt delivery reply %j wins over close", async (delivered) => {
  const lane = await connected();
  const result = lane.deliver();
  lane.receive({ type: "lane.ttDelivery", callId, delivered });
  lane.close();
  expect(lane.sent()).toBe(answerFrame);
  expect(await result).toBe(delivered ? "delivered" : "no_waiter");
});

test.each([0, 1])("INV-OUTBOX-002 tt answer is sent only after draining the final byte (%i)", async (bytes) => {
  const lane = await connected();
  lane.allow(answerFrame.length - 1);
  const result = lane.deliver();
  lane.allow(bytes);
  lane.close();
  expect(lane.sent()).toBe(bytes ? answerFrame : answerFrame.slice(0, -1));
  expect(await result).toBe(bytes ? "outcome_unknown" : "no_lane_host");
});
