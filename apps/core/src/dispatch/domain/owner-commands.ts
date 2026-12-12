import { errorFrom, type AttemptId, type LaneId, type ProtocolError } from "@talktalk/protocol";

import { ended, move, replaceAttempt, type Attempt } from "./task-machine.ts";

type Decision = { attempt: Attempt } | { reject: ProtocolError };
export const denied = () => ({ reject: errorFrom("not_permitted", "Only the owner can control this task") });

export function nextGeneration(
  current: Attempt,
  actor: string,
  action: "retry" | "redispatch",
  allocate: () => { attemptId: AttemptId; laneId: LaneId },
): Decision {
  if (actor !== "owner") return denied();
  if (current.state !== (action === "retry" ? "failed" : "outcome_unknown"))
    return { reject: errorFrom("invalid_transition", "Cannot " + action + " from " + current.state) };
  const { attemptId, laneId } = allocate();
  return { attempt: replaceAttempt(current, attemptId, laneId) };
}

export function cancelAttempt(current: Attempt, actor: string): Decision {
  if (actor !== "owner") return denied();
  if (ended(current.state) || current.state === "finalizing" || current.state === "awaiting_merge")
    return {
      reject: errorFrom("invalid_transition", "Cannot cancel from " + current.state, {
        details: { reason: "not_cancellable" },
      }),
    };
  return { attempt: move(current, "cancelled") };
}
