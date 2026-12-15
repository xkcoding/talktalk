import type { LaneEndpoint } from "../../lanes/endpoint/endpoint.ts";
import type { WritePort } from "../contract.ts";

/** Only an explicit refusal can reopen a request. A rejected write leaves it fenced. */
export function laneWritePort(endpoint: Pick<LaneEndpoint, "write">): WritePort {
  return {
    async write(line, ctx) {
      const outcome = await endpoint.write(ctx.laneId, {
        outboxId: ctx.outboxId,
        claimEpoch: ctx.claimEpoch,
        // CodexTransport terminates the frame and the lane host adds its own LF.
        line: line.endsWith("\n") ? line.slice(0, -1) : line,
      });
      switch (outcome.written) {
        case true:
          return { written: true };
        case false:
          return { written: false, reason: outcome.code === "stale_epoch" ? "stale_claim" : "lane_closed" };
        case "unknown":
          throw new Error("lane_write_outcome_unknown");
        default:
          outcome satisfies never;
          throw new Error("unexpected_lane_write_outcome");
      }
    },
  };
}
