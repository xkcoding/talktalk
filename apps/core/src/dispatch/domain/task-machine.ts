import {
  bumpsControlVersion,
  stateSpec,
  transition,
  type AttemptId,
  type EntityReason,
  type LaneId,
  type StateOf,
  type TaskId,
} from "@talktalk/protocol";

import type { AttemptRef } from "../../adapters/contract.ts";
import { canFinish, type Completion } from "./done-guard.ts";

export type State = StateOf<"task">;
export type Reason = EntityReason<"task">;
export type Fence = AttemptRef & { readonly controlVersion: number };
export type Attempt = Fence & {
  readonly laneId: LaneId;
  readonly state: State;
  readonly reason: Reason | null;
  readonly fixRounds: number;
};

export function initial(taskId: TaskId, attemptId: AttemptId, laneId: LaneId): Attempt {
  return { taskId, attemptId, laneId, state: "queued", reason: null, generation: 1, controlVersion: 1, fixRounds: 0 };
}

export function fence({ taskId, attemptId, generation, controlVersion }: Attempt): Fence {
  return { taskId, attemptId, generation, controlVersion };
}

export function matches(a: Attempt, f: Fence): boolean {
  return (
    a.taskId === f.taskId &&
    a.attemptId === f.attemptId &&
    a.generation === f.generation &&
    a.controlVersion === f.controlVersion
  );
}

// Terminal for lane IO. The task can still have owner-only resolution transitions.
export function ended(state: State): boolean {
  return state === "cancelled" || state === "failed" || state === "done" || state === "outcome_unknown";
}

function advance(a: Attempt, to: State, reason: Reason | null): Attempt {
  const check = transition("task", a.taskId, a.state, to);
  if (!check.ok) throw new RangeError(check.error.message);
  const allowed = stateSpec("task", to)?.reasons;
  if (!allowed || (reason === null ? allowed.length > 0 && to !== "awaiting_merge" : !allowed.includes(reason)))
    throw new RangeError("Invalid task reason for " + to);
  return { ...a, state: to, reason, controlVersion: a.controlVersion + Number(bumpsControlVersion(to)) };
}

// Replacing the current pointer and archiving the previous terminal attempt is one decision.
// Only the owner command handler can allocate a fresh attempt.
export function replaceAttempt(a: Attempt, attemptId: AttemptId, laneId: LaneId): Attempt {
  if (a.attemptId === attemptId || a.laneId === laneId || !Number.isSafeInteger(a.generation + 1))
    throw new RangeError("Invalid replacement");
  return { ...advance(a, "queued", null), attemptId, laneId, generation: a.generation + 1, fixRounds: 0 };
}

export function move(a: Attempt, to: Exclude<State, "queued" | "done">, reason: Reason | null = null): Attempt {
  if (["queued", "done"].includes(to)) throw new RangeError("Guarded transition");
  return advance(a, to, reason);
}

export function finish(a: Attempt, proof: Completion): Attempt {
  if (a.state !== "finalizing" || !canFinish(a.attemptId, proof)) throw new RangeError("done_requires_merge");
  return advance(a, "done", null);
}
