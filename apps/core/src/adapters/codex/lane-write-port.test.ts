import { expect, test } from "bun:test";

import { effectContext, testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import type { LaneEndpoint, WriteOutcome } from "../../lanes/endpoint/endpoint.ts";
import type { WritePort } from "../contract.ts";
import { laneWritePort } from "./lane-write-port.ts";
import { activeRecovery, approvalContext, recoveryFixture } from "./recovery-fixture.test.ts";

const unknownWrite = { written: "unknown", code: "outcome_unknown" } as const;
const closed = { written: false, reason: "lane_closed" } as const;

function recordingEndpoint(first: WriteOutcome | Error) {
  const calls: Parameters<LaneEndpoint["write"]>[] = [];
  const endpoint: Pick<LaneEndpoint, "write"> = {
    async write(...args) {
      calls.push(args);
      if (calls.length > 1) return { written: true };
      if (first instanceof Error) throw first;
      return first;
    },
  };
  return { endpoint, calls };
}

test.each([
  ["written", { written: true }, { written: true }],
  ["no host", { written: false, code: "no_lane_host" }, closed],
  ["fence", { written: false, code: "stale_epoch" }, { written: false, reason: "stale_claim" }],
  ["closed", { written: false, code: "lane_closed" }, closed],
  ["unavailable", { written: false, code: "unavailable" }, closed],
  ["internal", { written: false, code: "internal" }, closed],
  ["unknown", unknownWrite, "lane_write_outcome_unknown"],
  ["rejection", new Error("endpoint_failure"), "endpoint_failure"],
] as const)("INV-ADAPTER-005 lane write preserves identity and outcome: %s", async (_, outcome, expected) => {
  const { endpoint, calls } = recordingEndpoint(outcome);
  const ctx = effectContext(testIdentity(), { claimEpoch: 2 });
  const line = '{"id":0,"result":{"decision":"accept"}}';
  const port: WritePort = laneWritePort(endpoint);
  const write = port.write(line + "\n", ctx);
  if (typeof expected === "string") expect(await write.catch((error: unknown) => error)).toEqual(new Error(expected));
  else expect(await write).toEqual(expected);
  expect(calls).toEqual([[ctx.laneId, { outboxId: ctx.outboxId, claimEpoch: 2, line }]]);
});

test.each([
  ["x ", "x "],
  ["x\n\n", "x\n"],
])("INV-ADAPTER-005 strip at most one LF: %j", async (input, expected) => {
  const { endpoint, calls } = recordingEndpoint({ written: true });
  await laneWritePort(endpoint).write(input, effectContext(testIdentity()));
  expect(calls[0]?.[1].line).toBe(expected);
});

async function approval(first: WriteOutcome, map: typeof laneWritePort = laneWritePort) {
  const h = await recoveryFixture();
  await activeRecovery(h, true, 41);
  const { endpoint, calls } = recordingEndpoint(first);
  h.control.writePort = map(endpoint);
  const { requestKey } = h.book.snapshot().requests[0]!;
  const ctx = approvalContext(h.identity, requestKey);
  const before = h.store.history.length;
  const result = await h.session.respond({ kind: "decision", requestKey, decision: "accept" }, ctx);
  const decline = () => {
    h.control.decision = "decline";
    return h.session.respond(
      { kind: "decision", requestKey, decision: "decline" },
      approvalContext(h.identity, requestKey),
    );
  };
  const states = () => h.store.history.slice(before).map((s) => s.requests[0]?.state);
  return { h, result, states, decline, calls, ctx, requestKey };
}

function checkNeverReopened(states: readonly (string | undefined)[]) {
  expect(states).not.toContain("open");
}

test("INV-OUTBOX-002 unknown write fences request 41 until journal resolution classifies it ambiguous", async () => {
  const { h, result, states, decline, calls, requestKey } = await approval(unknownWrite);
  checkNeverReopened(states());
  expect(result).toMatchObject({ ok: false, refusal: { code: "transport_lost", reason: "response_write_unknown" } });
  expect(h.book.lookup(requestKey)?.state).toBe("sending");
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0]![1].line)).toEqual({ id: 41, result: { decision: "accept" } });
  expect(await decline()).toMatchObject({ ok: false, refusal: { reason: "request_not_open" } });
  expect(calls).toHaveLength(1);

  // Replay the journal directly into the request map after the transport has closed.
  const replay = await h.book.consume(
    {
      kind: "notification",
      method: "serverRequest/resolved",
      params: { threadId: "thread", requestId: 41 },
    },
    h.source(),
  );
  expect(replay.ok).toBe(true);
  expect(h.book.lookup(requestKey)?.state).toBe("ambiguous");
  expect(h.store.events.at(-1)).toMatchObject({ type: "request.resolved", requestKey, resolution: "ambiguous" });
  checkNeverReopened(states());
  expect(calls).toHaveLength(1);
});

test("INV-OUTBOX-002 no host reopens request 41 for one decline under a new effect", async () => {
  const { h, result, decline, ctx, calls, requestKey } = await approval({ written: false, code: "no_lane_host" });
  expect(result).toMatchObject({ ok: false, refusal: { code: "invalid_origin", reason: "host_response_refused" } });
  expect(h.book.lookup(requestKey)).toMatchObject({ state: "open", refusedEffects: [ctx.outboxId] });
  expect((await decline()).ok).toBe(true);
  expect(calls.map(([, frame]) => JSON.parse(frame.line))).toEqual([
    { id: 41, result: { decision: "accept" } },
    { id: 41, result: { decision: "decline" } },
  ]);
});

test("INV-OUTBOX-002 negative control catches unknown misclassified as lane_closed", async () => {
  const { states } = await approval(unknownWrite, (endpoint) => ({
    write: async (line, ctx) => {
      const outcome = await endpoint.write(ctx.laneId, { outboxId: ctx.outboxId, claimEpoch: ctx.claimEpoch, line });
      return outcome.written === "unknown" ? closed : { written: true };
    },
  }));
  expect(states().at(-1)).toBe("open");
  expect(() => checkNeverReopened(states())).toThrow();
});
