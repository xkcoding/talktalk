// Fake dialect → normalized events (README.md "Fake dialect"). Shared by both fake modes; it keeps
// the session's observable state (active turn, open items, open requests) and decides nothing.
import { ACTION_KINDS, type Clock, type EffectId, type RequestKey } from "../../../../packages/protocol/src/index.ts";
import {
  requestKeyOf,
  type AgentEvent,
  type Capabilities,
  type ItemStatus,
  type EffectOp,
  type InFlightEffect,
  type LifecycleSnapshot,
  type Readiness,
  type RequestRef,
  type SessionIdentity,
  type SourceRef,
} from "./contract.ts";

type Obj = Readonly<Record<string, unknown>>;
/** An event without the envelope the normalizer adds (distributes over the variants). */
type Body = AgentEvent extends infer E
  ? E extends AgentEvent
    ? Omit<E, "origin" | "observedAt" | "source" | "historical" | "vendor">
    : never
  : never;

const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
function opt<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  if (typeof value === "string") out[key] = value;
  return out;
}
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const ITEM_STATUSES: Readonly<Record<string, ItemStatus>> = {
  completed: "completed",
  failed: "failed",
  declined: "declined",
  interrupted: "interrupted",
};
const TURN_STATUSES = ["completed", "failed", "interrupted"] as const;
const COUNTERS = ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens", "totalTokens"] as const;

export interface OpenRequest {
  readonly ref: RequestRef;
  readonly kind: "approval" | "question";
  readonly availableDecisions?: readonly string[];
  /** `sending`: claimed, the write's outcome is not known yet. */
  state: "open" | "sending" | "answered" | "ambiguous";
  delivery?: { readonly outboxId: EffectId; readonly claimEpoch: number };
  /** The answer's effect, set when claimed; its resolution confirms the effect. */
  outboxId?: EffectId;
}

export class Normalizer {
  readonly #identity: SessionIdentity;
  readonly #clock: Clock;
  readonly #start: { readonly readiness: Readiness; readonly capabilities: Capabilities };
  readonly #emit: (event: AgentEvent) => void;
  readonly requests = new Map<RequestKey, OpenRequest>();
  readonly resolved = new Set<RequestKey>();
  readonly items = new Map<string, string>();
  /** Client requests written to the agent and not yet answered, by JSON-RPC id. */
  readonly clientRequests = new Map<number, { readonly op: EffectOp; readonly outboxId: EffectId }>();
  started = false;
  closed = false;
  closing = false;
  turnRequested = false;
  activeTurnId: string | undefined;
  /** Once effects by outbox id until an observation confirms them; unknown ones are never resent. */
  /** `target`: what the effect acts on (the turn, the session, or one request), for the resend guard. */
  readonly effects = new Map<
    EffectId,
    { readonly op: EffectOp; readonly outcome: "written" | "unknown"; readonly target: string }
  >();

  constructor(
    identity: SessionIdentity,
    clock: Clock,
    start: { readiness: Readiness; capabilities: Capabilities },
    emit: (event: AgentEvent) => void,
  ) {
    this.#identity = identity;
    this.#clock = clock;
    this.#start = start;
    this.#emit = emit;
  }

  snapshot(): LifecycleSnapshot {
    const state = this.closed
      ? "closed"
      : this.activeTurnId !== undefined
        ? "turn_active"
        : this.turnRequested
          ? "turn_requested"
          : this.started
            ? "idle"
            : "starting";
    return {
      state,
      ...(this.activeTurnId === undefined ? {} : { activeTurnId: this.activeTurnId }),
      openItems: [...this.items.keys()],
      openRequests: [...this.requests.entries()].filter(([, entry]) => entry.state === "open").map(([key]) => key),
      inFlight: [...this.effects].map(([outboxId, { op, outcome }]): InFlightEffect => ({ outboxId, op, outcome })),
    };
  }

  #event(source: SourceRef, body: Body, frame?: Obj): void {
    const historical = frame !== undefined && isObj(frame["params"]) && frame["params"]["historical"] === true;
    const method = frame === undefined ? undefined : str(frame["method"]);
    this.#emit({
      ...body,
      origin: this.#identity,
      observedAt: this.#clock.now(),
      source,
      ...(historical ? { historical: true } : {}),
      ...(method === undefined ? {} : { vendor: method }),
    });
  }

  #error(
    source: SourceRef,
    code: "protocol_error" | "agent_error" | "transport_lost",
    detail: string,
    clientRequestId?: number,
  ): void {
    const recoverable = code !== "transport_lost";
    this.#event(source, {
      type: "session.error",
      code,
      detail,
      recoverable,
      ...(clientRequestId === undefined ? {} : { affected: { clientRequestId } }),
      ...(code === "transport_lost" ? { lastKnown: this.snapshot() } : {}),
    });
  }

  /** Agent bytes that could not be framed as a line. */
  malformed(source: SourceRef, detail: string): void {
    this.#error(source, "protocol_error", detail);
  }

  /** An observation confirmed every pending effect of `op` (e.g. turn/started for send). */
  #confirm(op: EffectOp): void {
    for (const [outboxId, effect] of this.effects) if (effect.op === op) this.effects.delete(outboxId);
  }

  /** One agent line at a journal offset. */
  inbound(line: string, source: SourceRef): void {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      this.#error(source, "protocol_error", "malformed agent line");
      return;
    }
    if (!isObj(frame)) {
      this.#error(source, "protocol_error", "agent line is not an object");
      return;
    }
    const method = str(frame["method"]);
    const params: Obj = isObj(frame["params"]) ? frame["params"] : {};
    const id = frame["id"];
    if (method === undefined) this.#response(frame, id, source);
    else if (!Object.hasOwn(frame, "id")) this.#notification(frame, method, params, source);
    else if (typeof id === "number" || typeof id === "string") this.#request(frame, method, params, id, source);
    else this.#error(source, "protocol_error", "request id is not a safe integer or a string");
  }

  /** A response to one of our requests: not an event, unless the agent rejected the request. */
  #response(frame: Obj, id: unknown, source: SourceRef): void {
    const pending = typeof id === "number" ? this.clientRequests.get(id) : undefined;
    if (typeof id !== "number" || pending === undefined) {
      this.#error(source, "protocol_error", "response to no pending client request");
      return;
    }
    this.clientRequests.delete(id);
    // Settlement rule shared with the audit: an unknown-outcome effect is settled only by the
    // agent's error for its own request (reported with that request id) or by the non-historical
    // turn/started (send) / session/resumed (resume) that follows it. A plain result, which the
    // audit cannot see, settles only an effect whose write was accepted.
    const error = frame["error"];
    if (!isObj(error)) {
      if (this.effects.get(pending.outboxId)?.outcome === "written") this.effects.delete(pending.outboxId);
      return;
    }
    if (pending.op === "send") this.turnRequested = false;
    this.effects.delete(pending.outboxId);
    this.#error(source, "agent_error", str(error["message"]) ?? "agent rejected the request", id);
  }

  #request(frame: Obj, method: string, params: Obj, rpcId: number | string, source: SourceRef): void {
    const ref: RequestRef = { laneId: this.#identity.laneId, connEpoch: this.#identity.connEpoch, rpcId };
    const keyed = requestKeyOf(ref);
    if (!keyed.ok) {
      this.#error(source, "protocol_error", "request id is not a safe integer or a string");
      return;
    }
    const requestKey = keyed.value;
    // Resumed history, a journal replay of a request already seen, or of one already resolved,
    // never (re)opens an answerable request: redelivery is idempotent.
    const opens = params["historical"] !== true && !this.requests.has(requestKey) && !this.resolved.has(requestKey);
    const context = { ...opt("itemId", params["itemId"]), ...opt("turnId", params["turnId"]) };
    if (method === "request/approval") {
      const available = Array.isArray(params["availableDecisions"]) ? strings(params["availableDecisions"]) : undefined;
      const action = ACTION_KINDS.find((kind) => kind === params["action"]) ?? "other";
      if (opens)
        this.requests.set(requestKey, {
          ref,
          kind: "approval",
          state: "open",
          ...(available === undefined ? {} : { availableDecisions: available }),
        });
      this.#event(
        source,
        {
          type: "request.opened",
          requestKey,
          request: ref,
          method,
          kind: str(params["kind"]) ?? "approval",
          action: { kind: action, ...opt("summary", params["summary"]) },
          ...context,
          ...opt("threadId", params["threadId"]),
          ...(available === undefined ? {} : { availableDecisions: available }),
        },
        frame,
      );
    } else if (method === "request/question") {
      if (opens) this.requests.set(requestKey, { ref, kind: "question", state: "open" });
      const questions = (Array.isArray(params["questions"]) ? params["questions"] : []).filter(isObj).map((q) => ({
        id: str(q["id"]) ?? "",
        text: str(q["text"]) ?? "",
        options: strings(q["options"]),
      }));
      this.#event(source, { type: "question.asked", requestKey, request: ref, questions, ...context }, frame);
    } else {
      this.#error(source, "protocol_error", `unknown agent request ${method}`);
    }
  }

  #notification(frame: Obj, method: string, params: Obj, source: SourceRef): void {
    const historical = params["historical"] === true;
    const turnId = str(params["turnId"]) ?? this.activeTurnId ?? "";
    switch (method) {
      case "session/started":
        this.started = true;
        this.#event(
          source,
          {
            type: "session.started",
            sessionId: str(params["sessionId"]) ?? "",
            ...opt("threadId", params["threadId"]),
            ...this.#start,
          },
          frame,
        );
        return;
      case "session/resumed":
        this.started = true;
        this.#event(
          source,
          {
            type: "session.resumed",
            sessionId: str(params["sessionId"]) ?? "",
            threadId: str(params["threadId"]) ?? "",
            connEpoch: this.#identity.connEpoch,
          },
          frame,
        );
        if (params["historical"] !== true) this.#confirm("resume");
        return;
      case "turn/started":
        if (!historical) {
          this.turnRequested = false;
          this.#confirm("send");
          this.activeTurnId = turnId;
        }
        this.#event(source, { type: "turn.started", turnId, ...opt("threadId", params["threadId"]) }, frame);
        return;
      case "message/delta":
      case "message/completed": {
        const ids = { messageId: str(params["messageId"]) ?? "", ...opt("itemId", params["itemId"]), turnId };
        if (method === "message/delta")
          this.#event(source, { type: "message.delta", ...ids, delta: str(params["delta"]) ?? "" }, frame);
        else this.#event(source, { type: "message.completed", ...ids, text: str(params["text"]) ?? "" }, frame);
        return;
      }
      case "item/started": {
        const itemId = str(params["itemId"]) ?? "";
        const kind = str(params["kind"]) ?? "unknown";
        if (!historical) this.items.set(itemId, kind);
        this.#event(source, { type: "item.started", itemId, turnId, kind, ...opt("detail", params["detail"]) }, frame);
        return;
      }
      case "item/completed": {
        const itemId = str(params["itemId"]) ?? "";
        const vendorStatus = str(params["status"]) ?? "unknown";
        if (!historical) this.items.delete(itemId);
        this.#event(
          source,
          {
            type: "item.completed",
            itemId,
            turnId,
            status: ITEM_STATUSES[vendorStatus] ?? "unknown",
            vendorStatus,
            ...opt("outcome", params["outcome"]),
          },
          frame,
        );
        return;
      }
      case "request/resolved":
        this.#resolved(params, source, frame);
        return;
      case "plan/updated": {
        const steps = (Array.isArray(params["steps"]) ? params["steps"] : [])
          .filter(isObj)
          .map((step) => ({ step: str(step["step"]) ?? "", status: str(step["status"]) ?? "" }));
        this.#event(source, { type: "plan.updated", turnId, steps }, frame);
        return;
      }
      case "usage": {
        const raw: Obj = isObj(params["counters"]) ? params["counters"] : {};
        const counters: Partial<Record<(typeof COUNTERS)[number], number>> = {};
        for (const name of COUNTERS) if (typeof raw[name] === "number") counters[name] = raw[name];
        this.#event(
          source,
          { type: "usage", ...opt("turnId", params["turnId"]), ...opt("threadId", params["threadId"]), counters },
          frame,
        );
        return;
      }
      case "turn/completed": {
        // A status the dialect does not define (cancelled, timed_out, missing) is unknown, never success.
        const status = TURN_STATUSES.find((known) => known === params["status"]) ?? "unknown";
        if (!historical) {
          if (this.activeTurnId === turnId) this.activeTurnId = undefined;
          this.turnRequested = false;
        }
        this.#event(source, { type: "turn.completed", turnId, status, ...opt("error", params["error"]) }, frame);
        return;
      }
      case "error":
        this.#error(source, "agent_error", str(params["detail"]) ?? "agent reported an error");
        return;
      default:
        return; // unknown notifications are ignored
    }
  }

  #resolved(params: Obj, source: SourceRef, frame: Obj): void {
    const rpcId = params["requestId"];
    const keyed =
      typeof rpcId === "number" || typeof rpcId === "string"
        ? requestKeyOf({ laneId: this.#identity.laneId, connEpoch: this.#identity.connEpoch, rpcId })
        : undefined;
    if (keyed === undefined || !keyed.ok) {
      this.#error(source, "protocol_error", "resolution names no valid request id");
      return;
    }
    if (params["historical"] === true) {
      // Resumed history says nothing about the live request with this id: reported, not applied.
      this.#event(source, { type: "request.resolved", requestKey: keyed.value, resolution: "cleared" }, frame);
      return;
    }
    const entry = this.requests.get(keyed.value);
    this.requests.delete(keyed.value);
    this.resolved.add(keyed.value);
    if (entry?.outboxId !== undefined) this.effects.delete(entry.outboxId);
    // Resolved while our answer's write is still pending: its outcome is unknown, so ambiguous
    // and without delivery evidence. Only an accepted write counts as answered.
    const resolution =
      entry === undefined || entry.state === "open" ? "cleared" : entry.state === "answered" ? "answered" : "ambiguous";
    this.#event(
      source,
      {
        type: "request.resolved",
        requestKey: keyed.value,
        resolution,
        ...(entry?.state === "answered" && entry.delivery !== undefined ? { delivery: entry.delivery } : {}),
      },
      frame,
    );
  }

  /** The connection ended (EOF and exit). Loss is reported unless the caller closed it. */
  exit(code: number | null, signal: string | null): void {
    if (this.closed) return;
    const source: SourceRef = { kind: "exit", laneId: this.#identity.laneId, connEpoch: this.#identity.connEpoch };
    const busy = this.activeTurnId !== undefined || this.turnRequested || this.effects.size > 0;
    if (!this.closing && busy) this.#error(source, "transport_lost", "agent stream ended");
    const open = [...this.items.keys()];
    const activeTurnId = this.activeTurnId;
    this.closed = true;
    this.#event(source, {
      type: "process.exited",
      code,
      signal,
      ...(activeTurnId === undefined ? {} : { activeTurnId }),
      openItems: open,
    });
  }
}
