import { SendPreconditions, isRequestKey, s } from "@talktalk/protocol";

import { sameSession } from "../../../adapters/codex/request-state.ts";
import type { AgentDecision, AgentSession, EffectContext } from "../../../adapters/contract.ts";
import { isRecord } from "../../../store/record.ts";
import type { EffectView, ExecutorResult } from "../../../store/registry.ts";
import { sessionSchema } from "../decide/gate.ts";

export function mapDecision(choice: unknown, available: unknown): AgentDecision | undefined {
  const wire =
    choice === "deny" ? "decline" : choice === "allow_once" || choice === "allow_for_task" ? "accept" : undefined;
  return available === undefined || (Array.isArray(available) && available.includes(wire)) ? wire : undefined;
}

function answers(value: unknown): value is Record<string, string[]> {
  return (
    isRecord(value) &&
    Object.values(value).every((v) => Array.isArray(v) && v.length && v.every((x) => typeof x === "string"))
  );
}
export const payload = s.object({
  origin: sessionSchema,
  conditions: SendPreconditions,
  decider: s.string({ max: 4096 }),
  answer: s.oneOf([
    s.object({
      kind: s.literal("answers"),
      requestKey: s.string({ max: 512 }),
      answers: s.guard(s.unknown(), answers, "expected answer map"),
    }),
    s.object({
      kind: s.literal("decision"),
      requestKey: s.string({ max: 4096 }),
      decision: s.enum(["accept", "decline"]),
    }),
  ]),
});
export async function deliver(
  effect: EffectView,
  session: Pick<AgentSession, "identity" | "respond"> | undefined,
): Promise<ExecutorResult> {
  const decoded = payload.decode(effect.payload);
  if (!decoded.ok || !session) return { kind: "failed", error: "encoding_or_connection" };
  const { origin, conditions, answer } = decoded.value;
  if (
    !sameSession(origin, session.identity) ||
    !isRequestKey(answer.requestKey) ||
    conditions.requestKey !== answer.requestKey
  )
    return { kind: "failed", error: "stale_origin" };
  // C8 requires a sending state even for automatic and timer responses with no sending card.
  const context: EffectContext = {
    outboxId: effect.id,
    claimEpoch: effect.claimEpoch,
    attempt: origin,
    laneId: origin.laneId,
    connEpoch: origin.connEpoch,
    preconditions: answer.kind === "answers" ? conditions : { ...conditions, approvalState: "sending" },
  };
  const result = await session.respond({ ...answer, requestKey: answer.requestKey }, context);
  if (
    !result.ok &&
    result.refusal.code === "transport_lost" &&
    (result.refusal.reason === "response_write_unknown" || result.refusal.reason === "write_outcome_unknown")
  )
    return { kind: "ambiguous" };
  return result.ok && result.value.outboxId === effect.id
    ? { kind: "completed" }
    : { kind: "failed", error: "response_refused" };
}
