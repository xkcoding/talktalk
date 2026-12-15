import { expect, test } from "bun:test";

import { effectContext, testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import type { LaneEndpoint, WriteOutcome } from "../../lanes/endpoint/endpoint.ts";
import type { WritePort } from "../contract.ts";
import { laneWritePort } from "./lane-write-port.ts";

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
