import { isPlainObject } from "@talktalk/protocol";

import { refuse, type OpResult } from "../contract.ts";
import { wireId, type EventBody } from "./content-events.ts";
import type { LifecycleState } from "./lifecycle-state.ts";
export function trackTurn(state: LifecycleState, method: string, turn: unknown): OpResult<readonly EventBody[]> {
  if (!isPlainObject(turn) || !wireId(turn["id"])) return refuse("protocol_error", "turn_shape_invalid");
  const turnId = turn["id"];
  if (state.completedTurns.has(turnId)) return { ok: true, value: [] };
  if (state.responseTurnId !== undefined && state.responseTurnId !== turnId)
    return refuse("protocol_error", "turn_response_mismatch");
  if ((!state.requested && state.turnId === undefined) || (state.turnId !== undefined && state.turnId !== turnId))
    return refuse("protocol_error", "unexpected_turn");
  if (method === "turn/started") {
    if (turn["status"] !== "inProgress") return refuse("protocol_error", "turn_start_status_invalid");
    if (state.turnId === turnId) return { ok: true, value: [] };
    state.turnId = turnId;
    state.requested = false;
    state.effects.clear();
    return {
      ok: true,
      value: [{ type: "turn.started", ...(state.threadId === undefined ? {} : { threadId: state.threadId }), turnId }],
    };
  }
  const status = turn["status"];
  if (status !== "completed" && status !== "failed" && status !== "interrupted")
    return refuse("protocol_error", "turn_terminal_status_invalid");
  if (state.completedTurns.size >= 100_000) return refuse("protocol_error", "turn_history_limit");
  state.completedTurns.add(turnId);
  if (status === "interrupted") state.items.interrupt(turnId);
  state.turnId = undefined;
  state.requested = false;
  state.effects.clear();
  return {
    ok: true,
    value: [{ type: "turn.completed", turnId, status, ...(status === "failed" ? { error: "codex_turn_failed" } : {}) }],
  };
}
