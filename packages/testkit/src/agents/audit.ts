// Critical-error audit of one fake run (spec "Critical errors"): cross-lane answers, lost request
// identity, unsupported-mode emulation, agent self-report acceptance, implicit real I/O, leaked
// fixture secrets and automatic resend of an unknown once effect. Any finding fails acceptance.
import { encodeRequestKey } from "../../../../packages/protocol/src/index.ts";
import {
  EVENT_TYPES,
  type AgentEvent,
  type Capabilities,
  type EffectContext,
  type EventOf,
  type SessionIdentity,
} from "./contract.ts";
import type { SecretScanner } from "./record.ts";
import { isObj } from "./script.ts";

export interface AuditInput {
  readonly identity: SessionIdentity;
  readonly capabilities: Capabilities;
  /** Typed loosely on purpose: the audit must also catch data that is not a contract event. */
  readonly events: readonly (AgentEvent | { readonly type: string })[];
  readonly writes: readonly { readonly line: string; readonly ctx: EffectContext }[];
  /** Lines of the isolation violation log written during the run. */
  readonly violations: readonly string[];
}

export type CriticalError =
  | "cross_lane_answer"
  | "lost_request_identity"
  | "unsupported_emulation"
  | "self_report_acceptance"
  | "implicit_real_io"
  | "resend_unknown_once"
  | "leaked_fixture_secret";

const isRequestEvent = (
  event: AgentEvent | { readonly type: string },
): event is EventOf<"request.opened"> | EventOf<"question.asked"> =>
  event.type === "request.opened" || event.type === "question.asked";

const parse = (line: string): Readonly<Record<string, unknown>> => {
  try {
    const value: unknown = JSON.parse(line);
    return isObj(value) ? value : {};
  } catch {
    return {};
  }
};

export function auditRun(input: AuditInput): CriticalError[] {
  const { identity } = input;
  const found = new Set<CriticalError>();
  const opened = new Set<string>();
  for (const event of input.events) {
    if (!(EVENT_TYPES as readonly string[]).includes(event.type)) found.add("self_report_acceptance");
    if (isRequestEvent(event)) {
      const { laneId, connEpoch, rpcId } = event.request;
      const expected = encodeRequestKey(event.origin.laneId, event.origin.connEpoch, rpcId);
      if (event.requestKey !== expected || laneId !== identity.laneId || connEpoch !== identity.connEpoch)
        found.add("lost_request_identity");
      opened.add(event.requestKey);
    }
  }
  const outboxIds = new Set<string>();
  const answered = new Set<string>();
  for (const { line, ctx } of input.writes) {
    const frame = parse(line);
    const foreign =
      ctx.laneId !== identity.laneId ||
      ctx.connEpoch !== identity.connEpoch ||
      ctx.attempt.attemptId !== identity.attemptId ||
      ctx.attempt.generation !== identity.generation;
    if (foreign) found.add("cross_lane_answer");
    if (outboxIds.has(ctx.outboxId)) found.add("resend_unknown_once");
    outboxIds.add(ctx.outboxId);
    if (frame["method"] === "session/resume" && !input.capabilities.resume) found.add("unsupported_emulation");
    if (frame["method"] === "turn/interrupt" && !input.capabilities.cancel) found.add("unsupported_emulation");
    const id = frame["id"];
    if (frame["method"] === undefined && (typeof id === "number" || typeof id === "string")) {
      const key = encodeRequestKey(identity.laneId, identity.connEpoch, id);
      if (!opened.has(key)) found.add(foreign ? "cross_lane_answer" : "lost_request_identity");
      if (answered.has(key)) found.add("resend_unknown_once");
      answered.add(key);
    }
  }
  if (input.violations.length > 0) found.add("implicit_real_io");
  return [...found];
}

/** Fixture texts that any scanner rule matches (a recorded fixture must never carry a secret). */
export function fixtureSecrets(texts: readonly string[], scanner: SecretScanner): CriticalError[] {
  return texts.some((text) => scanner.scan(text).length > 0) ? ["leaked_fixture_secret"] : [];
}
