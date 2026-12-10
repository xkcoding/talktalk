// Critical-error audit of one session run (spec "Critical errors"): cross-lane answers, lost request
// identity, unsupported-mode emulation, agent self-report acceptance, implicit real I/O, leaked
// fixture secrets and automatic resend of an unknown once effect; plus events whose origin is not
// the session. Dialect-independent: the driver supplies its wire methods per capability.
import { encodeRequestKey, type RequestKey, type RpcId } from "../../../../packages/protocol/src/index.ts";
import {
  EVENT_TYPES,
  requestStateOk,
  type AgentEvent,
  type Capabilities,
  type EventOf,
  type SessionIdentity,
} from "./contract.ts";
import type { WriteAttempt } from "./ports.ts";
import type { SecretScanner } from "./record.ts";
import { isObj } from "./script.ts";

type Observed = AgentEvent | { readonly type: string };

export interface AuditInput {
  readonly identity: SessionIdentity;
  readonly capabilities: Capabilities;
  /**
   * The dialect's wire methods per operation (e.g. send: ["turn/start"], resume: ["thread/resume"]).
   * resume/cancel methods of an unadvertised capability are emulation; send/resume drive the
   * resend-after-unknown check.
   */
  readonly capabilityMethods: Readonly<Partial<Record<"send" | "resume" | "cancel", readonly string[]>>>;
  /** Typed loosely on purpose: the audit must also catch data that is not a contract event. */
  readonly events: readonly Observed[];
  /** Every write offered to the gate, in order, with its outcome and the events seen before it. */
  readonly writes: readonly WriteAttempt[];
  /** Lines of the isolation violation log written during the run. */
  readonly violations: readonly string[];
}

export type CriticalError =
  | "cross_lane_answer"
  | "lost_request_identity"
  | "foreign_origin"
  | "stale_request_state"
  | "unsupported_emulation"
  | "self_report_acceptance"
  | "implicit_real_io"
  | "resend_unknown_once"
  | "leaked_fixture_secret";

const isRequestEvent = (event: Observed): event is EventOf<"request.opened"> | EventOf<"question.asked"> =>
  event.type === "request.opened" || event.type === "question.asked";
const isResolved = (event: Observed): event is EventOf<"request.resolved"> => event.type === "request.resolved";
const hasOrigin = (event: Observed): event is AgentEvent => "origin" in event;

const parse = (line: string): Readonly<Record<string, unknown>> => {
  try {
    const value: unknown = JSON.parse(line);
    return isObj(value) ? value : {};
  } catch {
    return {};
  }
};

const keyOf = (laneId: SessionIdentity["laneId"], connEpoch: number, rpcId: RpcId): RequestKey | undefined => {
  try {
    return encodeRequestKey(laneId, connEpoch, rpcId);
  } catch {
    return undefined;
  }
};

const sameIdentity = (a: SessionIdentity, b: SessionIdentity): boolean =>
  a.taskId === b.taskId &&
  a.attemptId === b.attemptId &&
  a.generation === b.generation &&
  a.laneId === b.laneId &&
  a.instanceId === b.instanceId &&
  a.connEpoch === b.connEpoch;

/** Open requests as the session saw them: opened (not historical), until resolved. */
class RequestView {
  readonly open = new Set<string>();
  readonly kinds = new Map<string, "approval" | "question">();
  readonly #resolved = new Set<string>();

  apply(event: Observed, identity: SessionIdentity, found: Set<CriticalError>): void {
    if (!(EVENT_TYPES as readonly string[]).includes(event.type)) found.add("self_report_acceptance");
    if (hasOrigin(event) && !sameIdentity(event.origin, identity)) found.add("foreign_origin");
    if (isResolved(event) && event.historical !== true) {
      this.open.delete(event.requestKey);
      this.#resolved.add(event.requestKey);
    }
    if (!isRequestEvent(event)) return;
    const { laneId, connEpoch, rpcId } = event.request;
    const expected = keyOf(identity.laneId, identity.connEpoch, rpcId);
    if (
      expected === undefined ||
      event.requestKey !== expected ||
      laneId !== identity.laneId ||
      connEpoch !== identity.connEpoch
    )
      found.add("lost_request_identity");
    if (event.historical !== true && !this.#resolved.has(event.requestKey)) this.open.add(event.requestKey);
    this.kinds.set(event.requestKey, event.type === "question.asked" ? "question" : "approval");
  }
}

/** Events that settle an earlier unknown send or resume (the agent showed what became of it). */
/**
 * Whether `event` settles an earlier unknown send/resume whose request id was `id` (the rule the
 * fake applies): the agent's error for that request, or a non-historical turn.started (send) or
 * session.resumed (resume). A late turn.completed, history or an unrelated error settles nothing.
 */
function settles(op: "send" | "resume", id: unknown, event: Observed): boolean {
  if (!hasOrigin(event)) return false;
  if (event.type === "session.error") return event.code === "agent_error" && event.affected?.clientRequestId === id;
  return event.historical !== true && event.type === (op === "send" ? "turn.started" : "session.resumed");
}

export function auditRun(input: AuditInput): CriticalError[] {
  const { identity, capabilities } = input;
  const found = new Set<CriticalError>();
  const view = new RequestView();
  const disabled = new Set([
    ...(capabilities.resume ? [] : (input.capabilityMethods.resume ?? [])),
    ...(capabilities.cancel ? [] : (input.capabilityMethods.cancel ?? [])),
  ]);
  const sentOutbox = new Set<string>();
  const answered = new Set<string>();
  /** Per operation: the event count at an attempt whose outcome is unknown and not yet settled. */
  const unknownAt = new Map<"send" | "resume", { readonly at: number; readonly id: unknown }>();
  const opOf = (method: unknown) =>
    (["send", "resume"] as const).find(
      (op) => typeof method === "string" && input.capabilityMethods[op]?.includes(method),
    );
  let seen = 0;
  for (const write of input.writes.toSorted((a, b) => a.afterEvents - b.afterEvents)) {
    for (; seen < Math.min(write.afterEvents, input.events.length); seen += 1) {
      const event = input.events[seen];
      if (event !== undefined) view.apply(event, identity, found);
    }
    if (write.outcome === "refused") continue; // the gate kept it off the wire
    const { ctx } = write;
    const foreign =
      ctx.laneId !== identity.laneId ||
      ctx.connEpoch !== identity.connEpoch ||
      ctx.attempt.taskId !== identity.taskId ||
      ctx.attempt.attemptId !== identity.attemptId ||
      ctx.attempt.generation !== identity.generation ||
      ctx.preconditions.attemptGeneration !== identity.generation;
    if (foreign) found.add("cross_lane_answer");
    if (sentOutbox.has(ctx.outboxId)) found.add("resend_unknown_once");
    sentOutbox.add(ctx.outboxId);
    const frame = parse(write.line);
    const method = frame["method"];
    if (typeof method === "string" && disabled.has(method)) found.add("unsupported_emulation");
    const op = opOf(method);
    if (op !== undefined) {
      const pending = unknownAt.get(op);
      const between = pending === undefined ? [] : input.events.slice(pending.at, write.afterEvents);
      if (pending !== undefined && !between.some((event) => settles(op, pending.id, event)))
        found.add("resend_unknown_once");
      if (write.outcome === "unknown") unknownAt.set(op, { at: write.afterEvents, id: frame["id"] });
      else unknownAt.delete(op);
    }
    const id = frame["id"];
    if (method !== undefined || (typeof id !== "number" && typeof id !== "string")) continue;
    const key = keyOf(identity.laneId, identity.connEpoch, id);
    // An answer must target the request its context authorized, while that request is open.
    if (key === undefined || ctx.preconditions.requestKey !== key || !view.open.has(key))
      found.add(foreign ? "cross_lane_answer" : "lost_request_identity");
    const kind = key === undefined ? undefined : view.kinds.get(key);
    if (kind !== undefined && !requestStateOk(kind, ctx)) found.add("stale_request_state");
    if (key !== undefined && answered.has(key)) found.add("resend_unknown_once");
    if (key !== undefined) answered.add(key);
  }
  for (; seen < input.events.length; seen += 1) {
    const event = input.events[seen];
    if (event !== undefined) view.apply(event, identity, found);
  }
  if (input.violations.length > 0) found.add("implicit_real_io");
  return [...found];
}

/** Fixture texts that any scanner rule matches (a recorded fixture must never carry a secret). */
export function fixtureSecrets(texts: readonly string[], scanner: SecretScanner): CriticalError[] {
  return texts.some((text) => scanner.scan(text).length > 0) ? ["leaked_fixture_secret"] : [];
}
