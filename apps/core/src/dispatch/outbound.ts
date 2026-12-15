import { isIdOf, isRequestKey, parseRequestKey, type CallId, type RequestKey } from "@talktalk/protocol";

import type { AgentSession, EffectContext, Refusal, RequestAnswer } from "../adapters/contract.ts";
import type { DeliveryOutcome, LaneEndpoint } from "../lanes/endpoint/endpoint.ts";
import { isRecord } from "../store/record.ts";
import type { Registry, OutboxHook, ResultHook, EffectView, ExecutorResult } from "../store/registry.ts";
import type { EffectSpec, Precondition } from "../store/types.ts";
import { mergeWrites } from "../store/writes.ts";
import { fence, ended, matches, move } from "./domain/task-machine.ts";
import { current, update, type Current } from "./rows.ts";
import { sendContext, type Sessions } from "./session-start.ts";
import { fenceSchema } from "./worktree.ts";

type Payloads = {
  turn: { key: string; text: string };
  answer:
    | { key: string; answer: RequestAnswer }
    | { key: string; callId: CallId; value: { answer: { text: string } | { optionId: string } } };
  interrupt: { key: string };
};
export function enqueueAgentSend<K extends keyof Payloads>(
  t: Current,
  kind: K,
  payload: Payloads[K],
  extraPreconditions: readonly Precondition[] = [],
): EffectSpec {
  const { a, mandate, place } = t;
  const connEpoch = t.row.fields["connEpoch"];
  if (kind !== "interrupt" && (ended(a.state) || typeof connEpoch !== "number")) throw new Error("No current session");
  const preconditions: Precondition[] = [
    { kind: "attempt.current", ref: a.taskId, expected: fence(a) },
    { kind: "mandate.version", ref: a.taskId, expected: mandate.version },
    ...extraPreconditions,
  ];
  if ("answer" in payload) {
    const parsed = parseRequestKey(payload.answer.requestKey);
    if (!parsed || parsed.laneId !== a.laneId || parsed.connEpoch !== connEpoch)
      throw new Error("Invalid answer origin");
    preconditions.push({ kind: "dispatch.open", ref: a.taskId, expected: payload.answer.requestKey });
  }
  if ("callId" in payload) preconditions.push({ kind: "dispatch.open", ref: a.taskId, expected: payload.callId });
  return {
    type: "agent." + kind,
    subject: a.taskId,
    serialKey: "attempt:" + a.attemptId,
    dedupeKey: [a.attemptId, kind, payload.key].join(":"),
    preconditions,
    payload: {
      ...payload,
      ...fence(a),
      laneId: a.laneId,
      instanceId: place.instanceId,
      connEpoch: connEpoch ?? 1,
      mandateVersion: mandate.version,
    },
  };
}

function answers(v: unknown): v is Record<string, string[]> {
  return (
    isRecord(v) &&
    Object.values(v).every((item) => Array.isArray(item) && item.every((part) => typeof part === "string"))
  );
}
function answerFor(value: unknown, key: RequestKey): RequestAnswer | undefined {
  if (!isRecord(value)) return undefined;
  const decision = value["decision"];
  if (value["kind"] === "decision" && (decision === "accept" || decision === "decline"))
    return { kind: "decision", decision, requestKey: key };
  const values = value["answers"];
  return value["kind"] === "answers" && answers(values)
    ? { kind: "answers", answers: values, requestKey: key }
    : undefined;
}

async function write(session: AgentSession, ctx: EffectContext, e: EffectView) {
  const p = e.payload;
  if (e.type === "agent.interrupt") return session.interrupt(ctx);
  if (!isRecord(p)) return undefined;
  if (e.type === "agent.turn" && typeof p["text"] === "string") return session.send({ text: p["text"] }, ctx);
  const raw = p["answer"];
  if (!isRecord(raw) || !isRequestKey(raw["requestKey"])) return undefined;
  const requestKey = raw["requestKey"];
  const answer = answerFor(raw, requestKey);
  if (!answer) return undefined;
  const state =
    answer.kind === "answers" ? { questionState: "sending" as const } : { approvalState: "sending" as const };
  return session.respond(answer, { ...ctx, preconditions: { ...ctx.preconditions, ...state, requestKey } });
}

function unhandledOutcome(_outcome: never): ExecutorResult {
  // A new outcome must be classified before it can authorize another send.
  return { kind: "ambiguous" };
}
function deliveryResult(outcome: DeliveryOutcome): ExecutorResult {
  switch (outcome) {
    case "delivered":
      return { kind: "completed" };
    case "outcome_unknown":
      return { kind: "ambiguous" };
    case "no_waiter":
    case "no_lane_host":
      return { kind: "failed", error: outcome };
    default:
      return unhandledOutcome(outcome);
  }
}
function sessionRefusal(
  type: "agent.turn" | "agent.answer",
  { code, reason }: Refusal,
  sessions: Sessions,
): ExecutorResult {
  switch (code) {
    case "transport_lost":
      // respond normalizes uncertain writes to these reasons, as in approval/answer/mapping.ts.
      if (reason === "response_write_unknown" || reason === "write_outcome_unknown") return { kind: "ambiguous" };
      // send also forwards raw transport close reasons to pending writes.
      // Only these two guards prove that the turn never reached the transport.
      if (type === "agent.turn" && reason !== "session_closed" && reason !== "lifecycle_closed")
        return { kind: "ambiguous" };
      break;
    case "unsupported":
    case "invalid_origin":
    case "not_ready":
    case "busy":
    case "protocol_error":
      break;
    default:
      return unhandledOutcome(code);
  }
  return { kind: "failed", error: sessions.redactor.text(reason) };
}

type SendHooks = { unknown: OutboxHook; result: ResultHook; inFlight?: OutboxHook };
export function registerOutbound(
  registry: Registry,
  sessions: Sessions,
  endpoint: Pick<LaneEndpoint, "deliver">,
  hooks: SendHooks,
) {
  registry.registerPrecondition("dispatch.open", (ctx, id, key) => {
    const requests = ctx.get("task", id)?.fields["requests"];
    return typeof key === "string" && Array.isArray(requests) && requests.some((r) => isRecord(r) && r["key"] === key)
      ? { ok: true }
      : { ok: false, detail: "request cleared" };
  });
  for (const type of ["agent.turn", "agent.answer", "agent.interrupt"] as const) {
    registry.registerEffect({
      type,
      class: type === "agent.interrupt" ? "idempotent" : "once",
      deadlineMs: 30000,
      onUnknown: hooks.unknown,
      onResult(ctx, row, result) {
        const other = hooks.result(ctx, row, result);
        if (type !== "agent.turn" || result.kind !== "failed" || !row.subject) return other;
        const t = current(ctx, row.subject),
          proof = fenceSchema.decode(row.payload);
        if (!t || !proof.ok || !matches(t.a, proof.value) || t.a.state !== "running" || !t.row.fields["turnPending"])
          return other;
        return mergeWrites(
          update(t, move(t.a, "failed", "agent_exit"), "rule:dispatch.turn_failed", {
            turnPending: false,
            sessionEnded: true,
          }),
          other,
        );
      },
      ...(hooks.inFlight ? { onInFlight: hooks.inFlight } : {}),
    });
    registry.registerExecutor(type, async (e): Promise<ExecutorResult> => {
      const { ctx, origin } = sendContext(e);
      const p = e.payload;
      try {
        if (type === "agent.answer" && isRecord(p) && isIdOf("call", p["callId"])) {
          const outcome = await endpoint.deliver(origin.laneId, p["callId"], { ok: true, value: p["value"] });
          return deliveryResult(outcome);
        }
        const session = sessions.live.get(origin.attemptId);
        if (!session) return { kind: "failed", error: "session_ended" };
        const result = await write(session, ctx, e);
        if (!result) return { kind: "failed", error: "invalid_args" };
        if (result.ok) return { kind: "completed" };
        if (type !== "agent.interrupt") return sessionRefusal(type, result.refusal, sessions);
        return result.refusal.reason === "write_outcome_unknown"
          ? { kind: "ambiguous" }
          : { kind: "failed", error: sessions.redactor.text(result.refusal.reason) };
      } catch {
        return { kind: "ambiguous" };
      }
    });
  }
}
