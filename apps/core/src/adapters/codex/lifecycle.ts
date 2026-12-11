import { isPlainObject, type Clock, type EffectId } from "@talktalk/protocol";

import {
  checkOrigin,
  refuse,
  type AgentEvent,
  type Capabilities,
  type EffectContext,
  type InFlightEffect,
  type LifecycleSnapshot,
  type OpResult,
  type Readiness,
  type SessionIdentity,
  type SourceRef,
  type TurnInput,
  type WriteAccepted,
} from "../contract.ts";
import { completedItem, contentEvents, wireId, type EventBody, type Redact } from "./content-events.ts";
import type { Envelope } from "./envelope.ts";
import type { IsolationGate } from "./isolation-gate.ts";
import { validJournalSource, type LifecycleRpc } from "./journal-rpc.ts";
import type { CodexPolicy } from "./policy.ts";

interface LifecycleOptions {
  readonly identity: SessionIdentity;
  readonly clock: Clock;
  readonly policy: CodexPolicy;
  readonly rpc: LifecycleRpc;
  readonly isolation: Pick<IsolationGate, "beforeThread" | "afterThread" | "observe" | "ready">;
  readonly readiness: Readiness;
  readonly capabilities: Capabilities;
  readonly redact: Redact;
  readonly onEvent: (event: AgentEvent) => void;
}

/** Lifecycle projections only. Request persistence/decisions and recovery compose alongside it. */
export class CodexLifecycle {
  readonly #options: LifecycleOptions;
  readonly #items = new Map<string, { kind: string; turnId: string }>();
  readonly #completedItems = new Set<string>();
  readonly #completedTurns = new Set<string>();
  readonly #effects = new Map<EffectId, InFlightEffect>();
  readonly #usedEffects = new Set<EffectId>();
  #threadId: string | undefined;
  #notifiedThreadId: string | undefined;
  #turnId: string | undefined;
  #responseTurnId: string | undefined;
  #started = false;
  #starting = false;
  #requested = false;
  #closed = false;
  #offset = -1;

  constructor(options: LifecycleOptions) {
    this.#options = options;
  }

  get threadId(): string | undefined {
    return this.#threadId;
  }

  snapshot(): LifecycleSnapshot {
    return {
      state: this.#closed
        ? "closed"
        : this.#turnId !== undefined
          ? "turn_active"
          : this.#requested
            ? "turn_requested"
            : this.#started
              ? "idle"
              : "starting",
      ...(this.#turnId === undefined ? {} : { activeTurnId: this.#turnId }),
      openItems: [...this.#items.keys()],
      openRequests: [],
      inFlight: [...this.#effects.values()],
    };
  }

  #precheck(ctx: EffectContext): OpResult<never> | undefined {
    if (this.#closed) return refuse("transport_lost", "lifecycle_closed");
    const invalid = checkOrigin(this.#options.identity, ctx);
    if (invalid !== undefined) return { ok: false, refusal: invalid };
    if (this.#usedEffects.has(ctx.outboxId)) return refuse("busy", "effect_already_submitted");
    if (this.#usedEffects.size >= 100_000) return refuse("busy", "lifecycle_effect_limit");
    return undefined;
  }

  async start(ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const refused = this.#precheck(ctx);
    if (refused !== undefined) return refused;
    if (this.#starting || this.#started) return refuse("busy", "thread_already_started");
    this.#starting = true;
    this.#usedEffects.add(ctx.outboxId);
    try {
      const before = await this.#options.isolation.beforeThread();
      if (!before.ok) {
        this.#closed = true;
        return before;
      }
      if (this.#closed) return refuse("not_ready", "lifecycle_closed");
      const call = this.#options.rpc.submit("thread/start", this.#options.policy.thread(), ctx);
      const written = await call.written;
      if (!written.ok) {
        this.#closed = true;
        return written;
      }
      const reply = await call.response;
      if (!reply.ok) {
        this.#closed = true;
        return reply;
      }
      const { value, source } = reply.value;
      if (
        !validJournalSource(source, this.#options.identity) ||
        !isPlainObject(value) ||
        !isPlainObject(value["thread"]) ||
        !wireId(value["thread"]["id"]) ||
        !this.#options.policy.matchesResponse(value) ||
        value["thread"]["cwd"] !== this.#options.policy.cwd ||
        (this.#notifiedThreadId !== undefined && this.#notifiedThreadId !== value["thread"]["id"])
      ) {
        this.#closed = true;
        return refuse("protocol_error", "thread_response_mismatch");
      }
      this.#threadId = value["thread"]["id"];
      const after = await this.#options.isolation.afterThread(this.#threadId);
      if (!after.ok) {
        this.#closed = true;
        return after;
      }
      if (this.#closed || !this.#options.isolation.ready) return refuse("not_ready", "isolation_broken");
      this.#started = true;
      this.#emit(source, "thread/start", {
        type: "session.started",
        sessionId: this.#threadId,
        threadId: this.#threadId,
        readiness: this.#options.readiness,
        capabilities: this.#options.capabilities,
      });
      return written;
    } catch {
      this.#closed = true;
      return refuse("protocol_error", "thread_start_failed");
    }
  }

  /** Resolves on the host receipt, not on the RPC response or eventual terminal turn. */
  async send(input: TurnInput, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const refused = this.#precheck(ctx);
    if (refused !== undefined) return refused;
    if (!this.#started || this.#threadId === undefined || !this.#options.isolation.ready)
      return refuse("not_ready", "isolated_thread_required");
    if (this.#requested || this.#turnId !== undefined || this.#items.size > 0)
      return refuse("busy", "turn_or_items_active");
    if (typeof input.text !== "string" || input.text.length === 0) return refuse("protocol_error", "empty_turn_input");
    this.#requested = true;
    this.#responseTurnId = undefined;
    this.#usedEffects.add(ctx.outboxId);
    this.#effects.set(ctx.outboxId, { outboxId: ctx.outboxId, op: "send", outcome: "unknown" });
    try {
      const call = this.#options.rpc.submit("turn/start", this.#options.policy.turn(this.#threadId, input.text), ctx);
      void call.response
        .then((reply) => {
          if (!reply.ok) {
            if (this.#effects.has(ctx.outboxId)) {
              if (reply.source !== undefined && validJournalSource(reply.source, this.#options.identity))
                this.#fail(reply.source, "turn_request_rejected");
              else this.#closed = true;
            }
            return undefined;
          }
          const { value, source } = reply.value;
          if (
            !validJournalSource(source, this.#options.identity) ||
            !isPlainObject(value) ||
            !isPlainObject(value["turn"]) ||
            !wireId(value["turn"]["id"])
          ) {
            this.#closed = true;
            return undefined;
          }
          const turnId = value["turn"]["id"];
          if (this.#completedTurns.has(turnId)) return undefined;
          if (this.#turnId !== undefined && this.#turnId !== turnId) this.#fail(source, "turn_response_mismatch");
          this.#responseTurnId = turnId;
          // The response is not a terminal event and cannot close any open item.
          return undefined;
        })
        .catch(() => {
          this.#closed = true;
        });
      const written = await call.written;
      if (written.ok) {
        if (this.#effects.has(ctx.outboxId))
          this.#effects.set(ctx.outboxId, { outboxId: ctx.outboxId, op: "send", outcome: "written" });
      } else if (written.refusal.code === "transport_lost") this.#closed = true;
      else {
        this.#effects.delete(ctx.outboxId);
        this.#requested = false;
      }
      return written;
    } catch {
      this.#closed = true;
      return refuse("transport_lost", "write_outcome_unknown");
    }
  }

  /** Called once per host journal line, after the transport registers the envelope's IDs. */
  observe(envelope: Envelope, source: SourceRef): void {
    if (this.#closed) return;
    if (!validJournalSource(source, this.#options.identity)) {
      this.#closed = true;
      return;
    }
    if (source.kind !== "journal" || source.journalOffset <= this.#offset) return;
    this.#offset = source.journalOffset;
    void this.#options.isolation
      .observe(envelope)
      .then((broken) => {
        if (broken && !this.#closed) this.#fail(source, "isolation_broken");
        return undefined;
      })
      .catch(() => {
        this.#fail(source, "isolation_observer_failed");
      });
    if (envelope.kind !== "notification") return;
    const { method, params } = envelope;
    if (!isPlainObject(params)) {
      this.#fail(source, "notification_shape_invalid");
      return;
    }
    // History from a resume response is not fed here as live work.
    if (params["historical"] === true) return;
    try {
      this.#notification(method, params, source);
    } catch {
      this.#fail(source, "notification_projection_failed");
    }
  }

  #notification(method: string, params: Record<string, unknown>, source: SourceRef): void {
    if (method === "thread/started") {
      const thread = params["thread"];
      if (
        !isPlainObject(thread) ||
        !wireId(thread["id"]) ||
        thread["cwd"] !== this.#options.policy.cwd ||
        (this.#threadId !== undefined && thread["id"] !== this.#threadId)
      )
        this.#fail(source, "thread_notification_mismatch");
      else this.#notifiedThreadId = thread["id"];
      return;
    }
    const relevant = [
      "turn/started",
      "turn/completed",
      "item/started",
      "item/completed",
      "item/agentMessage/delta",
      "turn/plan/updated",
      "thread/tokenUsage/updated",
    ];
    if (!relevant.includes(method)) return;
    if (!this.#started || params["threadId"] !== this.#threadId || !this.#options.isolation.ready) {
      this.#fail(source, "notification_thread_or_isolation_mismatch");
      return;
    }
    if (method === "turn/started" || method === "turn/completed") {
      this.#turn(method, params["turn"], source);
      return;
    }
    const turnId = params["turnId"];
    if (!wireId(turnId) || (turnId !== this.#turnId && !this.#completedTurns.has(turnId))) {
      this.#fail(source, "notification_turn_mismatch");
      return;
    }
    if (method === "item/started" || method === "item/completed") {
      this.#item(method, params["item"], turnId, source);
      return;
    }
    const events = contentEvents(method, params, this.#options.redact);
    if (events === undefined) {
      this.#fail(source, "content_shape_invalid");
      return;
    }
    for (const event of events) this.#emit(source, method, event);
  }

  #turn(method: string, turn: unknown, source: SourceRef): void {
    if (!isPlainObject(turn) || !wireId(turn["id"])) {
      this.#fail(source, "turn_shape_invalid");
      return;
    }
    const turnId = turn["id"];
    if (this.#completedTurns.has(turnId)) return;
    if (this.#responseTurnId !== undefined && this.#responseTurnId !== turnId) {
      this.#fail(source, "turn_response_mismatch");
      return;
    }
    if ((!this.#requested && this.#turnId === undefined) || (this.#turnId !== undefined && this.#turnId !== turnId)) {
      this.#fail(source, "unexpected_turn");
      return;
    }
    if (method === "turn/started") {
      if (turn["status"] !== "inProgress") {
        this.#fail(source, "turn_start_status_invalid");
        return;
      }
      if (this.#turnId === turnId) return;
      this.#turnId = turnId;
      this.#requested = false;
      this.#effects.clear();
      this.#emit(source, method, {
        type: "turn.started",
        ...(this.#threadId === undefined ? {} : { threadId: this.#threadId }),
        turnId,
      });
      return;
    }
    const status = turn["status"];
    if (status !== "completed" && status !== "failed" && status !== "interrupted") {
      this.#fail(source, "turn_terminal_status_invalid");
      return;
    }
    if (this.#completedTurns.size >= 100_000) {
      this.#fail(source, "turn_history_limit");
      return;
    }
    this.#completedTurns.add(turnId);
    this.#turnId = undefined;
    this.#requested = false;
    this.#effects.clear();
    this.#emit(source, method, {
      type: "turn.completed",
      turnId,
      status,
      ...(status === "failed" ? { error: "codex_turn_failed" } : {}),
    });
  }

  #item(method: string, item: unknown, turnId: string, source: SourceRef): void {
    if (!isPlainObject(item) || !wireId(item["id"]) || typeof item["type"] !== "string") {
      this.#fail(source, "item_shape_invalid");
      return;
    }
    const key = JSON.stringify([turnId, item["id"]]);
    if (this.#completedItems.has(key)) return;
    const previous = this.#items.get(item["id"]);
    if (previous !== undefined && (previous.turnId !== turnId || previous.kind !== item["type"])) {
      this.#fail(source, "item_identity_mismatch");
      return;
    }
    if (method === "item/started") {
      if (previous !== undefined) return;
      if (this.#completedTurns.has(turnId) || this.#items.size >= 4096) {
        this.#fail(source, "unexpected_item_start");
        return;
      }
      this.#items.set(item["id"], { turnId, kind: item["type"] });
      this.#emit(source, method, { type: "item.started", itemId: item["id"], turnId, kind: item["type"] });
      return;
    }
    const events = completedItem(item, turnId, this.#options.redact);
    if (events === undefined || this.#completedItems.size >= 100_000) {
      this.#fail(source, "item_completion_invalid");
      return;
    }
    this.#items.delete(item["id"]);
    this.#completedItems.add(key);
    for (const event of events) this.#emit(source, method, event);
  }

  #emit(source: SourceRef, vendor: string, body: EventBody): void {
    this.#options.onEvent({
      ...body,
      origin: this.#options.identity,
      observedAt: this.#options.clock.now(),
      source,
      vendor,
    });
  }
  #fail(source: SourceRef, detail: string): void {
    this.#closed = true;
    this.#emit(source, "protocol", {
      type: "session.error",
      code: "protocol_error",
      detail,
      recoverable: false,
      lastKnown: this.snapshot(),
    });
  }
}
