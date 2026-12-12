import { errorFrom, isIdOf, type LaneId } from "@talktalk/protocol";

import type { Registry } from "../store/registry.ts";
import type { Handler, JsonObject, Writes } from "../store/types.ts";
import { cancelAttempt } from "./domain/owner-commands.ts";
import type { Attempt } from "./domain/task-machine.ts";
import { enqueueAgentSend } from "./outbound.ts";
import { current, update, type Current } from "./rows.ts";

export function stopEffect(a: Attempt) {
  return {
    type: "dispatch.stop",
    subject: a.taskId,
    serialKey: "attempt:" + a.attemptId,
    dedupeKey: "stop:" + a.attemptId,
    payload: a.laneId,
  };
}
export function registerStop(registry: Registry, stop: (laneId: LaneId) => Promise<void>) {
  registry.registerEffect({ type: "dispatch.stop", class: "idempotent", deadlineMs: 30000 });
  registry.registerExecutor("dispatch.stop", async (e) => {
    if (!isIdOf("lane", e.payload)) throw new Error("Invalid stop");
    await stop(e.payload);
    return { kind: "completed" };
  });
}
export function interrupt(t: Current, a: Attempt, reason: string, decider: string): Writes {
  return {
    ...update(t, a, decider, { requests: [], reviewItemsOpen: 0, endedBy: reason }),
    supersede: [{ serialKey: "attempt:" + a.attemptId, reason, decider }],
    effects: [enqueueAgentSend({ ...t, a }, "interrupt", { key: reason }), stopEffect(a)],
  };
}
export function cancel(id: string): Handler<JsonObject> {
  return (ctx) => {
    const t = current(ctx, id);
    if (!t) return { reject: errorFrom("stale_generation", "No current task") };
    const result = cancelAttempt(t.a, ctx.command.actor);
    if ("reject" in result) return result;
    return { result: {}, ...interrupt(t, result.attempt, "cancelled", "owner") };
  };
}
