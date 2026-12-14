import { MAX_FIX_ROUNDS } from "../../authz/mandate/model.ts";
import { move, type Attempt } from "./task-machine.ts";

function fixLimit(max: number): number {
  return Number.isSafeInteger(max) && max > 0 ? Math.min(max, MAX_FIX_ROUNDS) : 0;
}

export function fixRoundsExhausted(used: number, max: number) {
  return used >= fixLimit(max);
}

type Cause = "code_fail" | "rebase" | "reverifyFailed" | "sendBack";
type Repair = { attempt: Attempt; turn: "fix" | "owner" | null; decider: string };

// Persist the resulting attempt in the same transaction as its turn, before any IO.
// A conflict is first published as blocked by finalize. A repair may then leave blocked.
export function repair(a: Attempt, cause: Cause, max: number, sessionLive: boolean): Repair {
  const decider = "rule:dispatch." + cause;
  if (cause === "sendBack") {
    if (a.state !== "awaiting_review" && a.state !== "awaiting_merge") throw new RangeError("invalid_transition");
    if (!sessionLive) throw new RangeError("session_ended");
    return { attempt: move(a, "running"), turn: "owner", decider: "owner" };
  }
  if (cause === "reverifyFailed") {
    if (a.state !== "finalizing") throw new RangeError("invalid_transition");
    return { attempt: move(a, "failed", "tests"), turn: null, decider };
  }
  if (cause === "rebase" ? a.state !== "blocked" || a.reason !== "merge_conflict" : a.state !== "verifying")
    throw new RangeError("invalid_transition");
  if (fixRoundsExhausted(a.fixRounds, max))
    return { attempt: cause === "rebase" ? a : move(a, "failed", "tests"), turn: null, decider };
  if (!sessionLive) return { attempt: move(a, "failed", "agent_exit"), turn: null, decider };
  return { attempt: { ...move(a, "running"), fixRounds: a.fixRounds + 1 }, turn: "fix", decider };
}
