import {
  parseRequestKey,
  s,
  type CallId,
  type QuestionId,
  type RequestKey,
  type DecodedTtCall,
} from "@talktalk/protocol";

import type { EventOf, RequestAnswer } from "../adapters/contract.ts";
import type { Action } from "../authz/action.ts";
import { decide, type Decision } from "../authz/pipeline/decide.ts";
import { decisionAudit, deciderOf } from "../authz/record.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { Registry } from "../store/registry.ts";
import type { HandlerContext, Writes } from "../store/types.ts";
import { mergeWrites } from "../store/writes.ts";
import { move } from "./domain/task-machine.ts";
import type { InboundHooks } from "./inbound.ts";
import { enqueueAgentSend } from "./outbound.ts";
import { awaitingAttachment, current, update, type Current } from "./rows.ts";

type Request = EventOf<"request.opened"> | EventOf<"question.asked">;
type Ask = Extract<DecodedTtCall, { op: "ask" }>["args"];
type Relay = (
  ctx: HandlerContext,
  t: Current,
  request: Request | (Ask & { callId: CallId }),
  decision: Decision,
) => { writes: Writes; questionId?: QuestionId } | undefined;

const open = s.array(
  s.object({
    key: s.string({ min: 1, max: 512 }),
    owner: s.boolean(),
    kind: s.enum(["approval", "question"]),
    questionId: s.optional(s.id("question")),
  }),
  { max: 4096 },
);
function requests(t: Current) {
  const value = open.decode(t.row.fields["requests"] ?? []);
  if (!value.ok) throw new Error("Invalid request list");
  return value.value;
}

function waiting(t: Current, list: ReturnType<typeof requests>): Writes {
  const owners = list.filter((r) => r.owner);
  const blocked = t.row.fields["blockedReport"];
  const first = owners.find((r) => r.kind === "approval") ?? owners[0];
  const { a } = t;
  const desired =
    awaitingAttachment(t) && t.row.fields["reconnectBlocked"]
      ? "blocked"
      : first?.kind === "approval"
        ? "waiting_approval"
        : first || blocked
          ? "blocked"
          : "running";
  const next =
    a.state === desired
      ? a
      : a.state === "running"
        ? move(a, desired, desired === "blocked" ? "owner_input" : null)
        : move(a, "running");
  const writes = update(t, next, "rule:dispatch.wait", {
    requests: list,
    reviewItemsOpen: owners.length + Number(!!blocked),
    requestKey: first?.kind === "approval" ? first.key : undefined,
    questionId: first?.questionId,
  });
  // C0 has no direct blocked <-> waiting_approval edge. Publish running first and
  // complete the transition from the latest request set on a durable continuation.
  return next.state === desired
    ? writes
    : {
        ...writes,
        timers: [
          {
            op: "arm",
            kind: "dispatch.wait",
            id: "wait:" + a.attemptId + ":" + t.row.version,
            subject: a.taskId,
            dueAt: 0,
          },
        ],
      };
}
export function registerWaiting(registry: Registry) {
  registry.registerTimerHandler("dispatch.wait", (ctx, timer) => {
    const t = current(ctx, timer.subject);
    return t && timer.id.startsWith("wait:" + t.a.attemptId + ":") && t.a.state === "running"
      ? waiting(t, requests(t))
      : {};
  });
}

export function closeRequest(t: Current, key: RequestKey | CallId): Writes {
  const list = requests(t);
  if (!list.some((r) => r.key === key)) return {};
  return waiting(
    t,
    list.filter((r) => r.key !== key),
  );
}

export function requestHooks(
  redactor: Redactor,
  normalize: (event: EventOf<"request.opened">) => Action | undefined,
  relay?: Relay,
): InboundHooks {
  const route = (ctx: HandlerContext, t: Current, input: Request | (Ask & { callId: CallId })): Writes => {
    const key = "callId" in input ? input.callId : input.requestKey;
    const list = requests(t);
    if (list.some((r) => r.key === key)) return {};
    const approval = "type" in input && input.type === "request.opened";
    let action: Action | undefined;
    if (approval) {
      try {
        action = normalize(input);
      } catch {
        action = undefined;
      }
    }
    const decision = decide({ action, mandate: t.mandate, secretFound: (text) => redactor.spans(text).length > 0 });
    const audit = decisionAudit({ decision, requestRef: key, mandateId: t.mandate.id, action, redactor });
    const assigned = decision.outcome === "owner" ? relay?.(ctx, t, input, decision) : undefined;
    const entry = {
      key,
      kind: approval ? ("approval" as const) : ("question" as const),
      owner: !!assigned,
      ...(assigned?.questionId ? { questionId: assigned.questionId } : {}),
    };
    if (assigned) return mergeWrites({ audit: [audit] }, waiting(t, [...list, entry]), assigned.writes);
    const unavailable = decision.outcome === "owner";
    const record = {
      entity: "dispatch.request",
      id: key,
      decider: unavailable ? "code" : deciderOf(decision.decider),
      reason: unavailable ? "approval_relay_unavailable" : decision.outcome,
    };
    if ("callId" in input) return { audit: [audit, record] };
    const requestKey = input.requestKey;
    const allow = decision.outcome === "allow" && approval && (input.availableDecisions?.includes("accept") ?? true);
    const answer: RequestAnswer = approval
      ? { requestKey, kind: "decision", decision: allow ? "accept" : "decline" }
      : { kind: "answers", requestKey, answers: {} };
    return mergeWrites(waiting(t, [...list, entry]), {
      audit: [audit, record],
      effects: [enqueueAgentSend(t, "answer", { key, answer })],
    });
  };
  return {
    event(ctx, t, e) {
      if (e.type !== "request.opened" && e.type !== "question.asked" && e.type !== "request.resolved") return undefined;
      const parsed = parseRequestKey(e.requestKey);
      if (
        !parsed ||
        parsed.laneId !== t.a.laneId ||
        parsed.connEpoch !== e.origin.connEpoch ||
        (e.type !== "request.resolved" &&
          (parsed.rpcId !== e.request.rpcId ||
            parsed.laneId !== e.request.laneId ||
            parsed.connEpoch !== e.request.connEpoch))
      )
        return {
          audit: [{ entity: "lane", id: t.a.laneId, decider: "rule:dispatch.inbound", reason: "lane_mismatch" }],
        };
      if (e.type === "request.resolved") return closeRequest(t, e.requestKey);
      return route(ctx, t, e);
    },
    ask(ctx, t, callId, args) {
      const writes = route(ctx, t, { ...args, callId });
      return writes.changes?.length ? writes : undefined;
    },
  };
}
