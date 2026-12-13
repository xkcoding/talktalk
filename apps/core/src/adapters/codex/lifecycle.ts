import { isPlainObject } from "@talktalk/protocol";

import {
  refuse,
  type EffectContext,
  type LifecycleSnapshot,
  type OpResult,
  type ResumeInstruction,
  type SourceRef,
  type TurnInput,
  type WriteAccepted,
} from "../contract.ts";
import { TURN_NOTIFICATIONS, contentEvents, wireId, type EventBody } from "./content-events.ts";
import { readinessValid, publicReadiness } from "./driver-readiness.ts";
import type { Envelope } from "./envelope.ts";
import { validJournalSource } from "./journal-rpc.ts";
import type { LifecycleOptions } from "./lifecycle-options.ts";
import { exitEvent, emitLifecycle, fenceIsolation, recheckIsolation } from "./lifecycle-signals.ts";
import {
  precheckLifecycle,
  checkpoint,
  restoreLifecycle,
  LifecycleState,
  type LifecycleCheckpoint,
} from "./lifecycle-state.ts";
import { MessageRedaction, messageGap } from "./message-redaction.ts";
import { openThread, ResumeUsage } from "./thread-lifecycle.ts";
import { trackTurn } from "./turn-tracker.ts";

/** Lifecycle projections only. Request persistence/decisions and recovery compose alongside it. */
export class CodexLifecycle {
  readonly #options: LifecycleOptions;
  readonly #resumeUsage = new ResumeUsage();
  #state = new LifecycleState();
  #catchingUp = false;
  readonly #messages: MessageRedaction;

  constructor(options: LifecycleOptions) {
    this.#options = options;
    this.#messages = new MessageRedaction(options.redact);
  }

  get workReady(): boolean {
    return (
      readinessValid(this.#options.readiness, this.#options.identity, this.#options.policy, true) &&
      this.#state.started &&
      !this.#state.closed &&
      !this.#catchingUp &&
      this.#options.isolation.ready
    );
  }

  get threadId(): string | undefined {
    return this.#state.threadId;
  }

  checkpoint(): LifecycleCheckpoint {
    return {
      ...checkpoint(this.#state, this.#options.identity, JSON.stringify(this.#options.policy.thread())),
      pendingMessageText: this.#messages.pending,
      settings: this.#options.isolation.checkpointSettings?.(),
    };
  }
  restore(saved: LifecycleCheckpoint): OpResult<true> {
    if (this.#state.started || this.#state.starting) return refuse("busy", "live_restore_requires_new_projection");
    const restored = restoreLifecycle(saved, this.#options.identity, JSON.stringify(this.#options.policy.thread()));
    if (!restored.ok) return restored;
    if (
      this.#options.isolation.restoreSettings &&
      !this.#options.isolation.restoreSettings(saved.settings, saved.threadId)
    )
      return refuse("invalid_origin", "live_settings_checkpoint_missing");
    this.#state = restored.value;
    if (saved.pendingMessageText)
      this.#emit(
        { kind: "exit", laneId: this.#options.identity.laneId, connEpoch: this.#options.identity.connEpoch },
        "redaction",
        messageGap("restore"),
      );
    this.#catchingUp = true;
    return { ok: true, value: true };
  }
  async recheckIsolation(): Promise<OpResult<true>> {
    const result = await recheckIsolation(this.#options, this.#state);
    this.#catchingUp = false;
    return result;
  }
  observeExit(code: number | null, signal: string | null): void {
    this.#emit(
      { kind: "exit", laneId: this.#options.identity.laneId, connEpoch: this.#options.identity.connEpoch },
      "process",
      exitEvent(code, signal, this.snapshot()),
    );
  }

  close(source?: SourceRef): LifecycleSnapshot {
    const previous = this.snapshot();
    for (const gap of this.#messages.cancel())
      this.#emit(
        source ?? { kind: "exit", laneId: this.#options.identity.laneId, connEpoch: this.#options.identity.connEpoch },
        "redaction",
        gap,
      );
    this.#state.closed = true;
    if (source !== undefined)
      this.#emit(source, "transport", {
        type: "session.error",
        code: "transport_lost",
        detail: "connection_ended",
        recoverable: false,
        lastKnown: previous,
      });
    return this.snapshot();
  }

  snapshot(): LifecycleSnapshot {
    return {
      state: this.#state.closed
        ? "closed"
        : this.#state.turnId !== undefined
          ? "turn_active"
          : this.#state.requested
            ? "turn_requested"
            : this.#state.started
              ? "idle"
              : "starting",
      ...(this.#state.turnId === undefined ? {} : { activeTurnId: this.#state.turnId }),
      openItems: this.#state.items.ids(),
      openRequests: [],
      inFlight: [...this.#state.effects.values()],
    };
  }

  start(ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    return this.#open(ctx);
  }
  resume(instruction: ResumeInstruction, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    if (
      (instruction.by !== "owner" && instruction.by !== "recovery_policy") ||
      !wireId(instruction.threadId) ||
      !Number.isSafeInteger(instruction.previousConnEpoch) ||
      instruction.previousConnEpoch < 0 ||
      instruction.previousConnEpoch >= this.#options.identity.connEpoch
    )
      return Promise.resolve(refuse("invalid_origin", "resume_requires_fresh_epoch"));
    return this.#open(ctx, instruction.threadId);
  }
  commandsReaped(): void {
    this.#state.items.commandsReaped();
  }
  commandsRunning(): boolean {
    return this.#state.items.commandsRunning();
  }
  async #open(ctx: EffectContext, resumeId?: string): Promise<OpResult<WriteAccepted>> {
    if (!readinessValid(this.#options.readiness, this.#options.identity, this.#options.policy, true))
      return refuse("not_ready", "version_or_login_not_ready");
    const refused = precheckLifecycle(this.#state, this.#options.identity, ctx);
    if (refused !== undefined) return refused;
    if (this.#state.starting || this.#state.started) return refuse("busy", "thread_already_started");
    this.#state.starting = true;
    this.#state.usedEffects.add(ctx.outboxId);
    try {
      const opened = await openThread(
        { ...this.#options, resumeUsage: this.#resumeUsage, alive: () => !this.#state.closed },
        ctx,
        resumeId,
      );
      if (!opened.ok) {
        this.#state.closed = true;
        return opened;
      }
      const { threadId, source, written } = opened.value;
      if (this.#state.notifiedThreadId !== undefined && this.#state.notifiedThreadId !== threadId) {
        this.#state.closed = true;
        return refuse("protocol_error", "thread_response_mismatch");
      }
      this.#state.threadId = threadId;
      this.#state.started = true;
      this.#state.starting = false;
      this.#emit(
        source,
        resumeId === undefined ? "thread/start" : "thread/resume",
        resumeId === undefined
          ? {
              type: "session.started",
              sessionId: threadId,
              threadId,
              readiness: publicReadiness(this.#options.readiness),
              capabilities: this.#options.capabilities,
            }
          : { type: "session.resumed", sessionId: threadId, threadId, connEpoch: this.#options.identity.connEpoch },
      );
      return { ok: true, value: written };
    } catch {
      this.#state.closed = true;
      return refuse("protocol_error", "thread_start_failed");
    }
  }

  /** Resolves on the host receipt, not on the RPC response or eventual terminal turn. */
  async send(input: TurnInput, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const refused = precheckLifecycle(this.#state, this.#options.identity, ctx);
    if (refused !== undefined) return refused;
    if (!this.workReady || this.#state.threadId === undefined) return refuse("not_ready", "isolated_thread_required");
    if (this.#state.requested || this.#state.turnId !== undefined || this.#state.items.size > 0)
      return refuse("busy", "turn_or_items_active");
    if (typeof input.text !== "string" || input.text.length === 0) return refuse("protocol_error", "empty_turn_input");
    this.#resumeUsage.clear();
    this.#state.requested = true;
    this.#state.responseTurnId = undefined;
    this.#state.usedEffects.add(ctx.outboxId);
    this.#state.effects.set(ctx.outboxId, { outboxId: ctx.outboxId, op: "send", outcome: "unknown" });
    try {
      const call = this.#options.rpc.submit(
        "turn/start",
        this.#options.policy.turn(this.#state.threadId, input.text),
        ctx,
      );
      void call.response
        .then((reply) => {
          if (!reply.ok) {
            if (this.#state.effects.has(ctx.outboxId)) {
              if (reply.source !== undefined && validJournalSource(reply.source, this.#options.identity))
                this.#fail(reply.source, "turn_request_rejected");
              else this.#state.closed = true;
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
            this.#state.closed = true;
            this.#state.broken = true;
            return undefined;
          }
          const turnId = value["turn"]["id"];
          if (this.#state.completedTurns.has(turnId)) return undefined;
          if (this.#state.turnId !== undefined && this.#state.turnId !== turnId)
            this.#fail(source, "turn_response_mismatch");
          this.#state.responseTurnId = turnId;
          // The response is not a terminal event and cannot close any open item.
          return undefined;
        })
        .catch(() => {
          this.#state.closed = true;
        });
      const written = await call.written;
      if (written.ok) {
        this.#options.isolation.expectTurn?.(this.#state.threadId);
        if (this.#state.effects.has(ctx.outboxId))
          this.#state.effects.set(ctx.outboxId, { outboxId: ctx.outboxId, op: "send", outcome: "written" });
      } else if (written.refusal.code === "transport_lost") this.#state.closed = true;
      else {
        this.#state.effects.delete(ctx.outboxId);
        this.#state.requested = false;
      }
      return written;
    } catch {
      this.#state.closed = true;
      return refuse("transport_lost", "write_outcome_unknown");
    }
  }

  /** Safety fence runs before asynchronous request-store work; normal projection remains journal ordered. */
  fenceIsolation(envelope: Envelope, source: SourceRef): Promise<void> {
    return fenceIsolation(this.#options, envelope, source, (detail) => {
      if (!this.#state.closed) this.#fail(source, detail);
    });
  }

  /** Called once per host journal line, after the transport registers the envelope's IDs. */
  observe(envelope: Envelope, source: SourceRef, alreadyFenced = false): void {
    if (this.#state.closed) return;
    if (!validJournalSource(source, this.#options.identity)) {
      this.#state.closed = true;
      this.#state.broken = true;
      return;
    }
    if (source.kind !== "journal" || source.journalOffset <= this.#state.offset) return;
    this.#state.offset = source.journalOffset;
    if (!alreadyFenced) void this.fenceIsolation(envelope, source);
    if (envelope.kind !== "notification") return;
    const { method, params } = envelope;
    if (!isPlainObject(params)) {
      this.#fail(source, "notification_shape_invalid");
      return;
    }
    // History from a resume response is not fed here as live work.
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
        (this.#state.threadId !== undefined && thread["id"] !== this.#state.threadId)
      )
        this.#fail(source, "thread_notification_mismatch");
      else this.#state.notifiedThreadId = thread["id"];
      return;
    }
    if (!TURN_NOTIFICATIONS.has(method)) return;
    if (this.#resumeUsage.consume(method, params, this.#state.offset, this.#options.redact)) return;
    if (
      !this.#state.started ||
      params["threadId"] !== this.#state.threadId ||
      (!this.#options.isolation.ready && !this.#catchingUp)
    ) {
      this.#fail(source, "notification_thread_or_isolation_mismatch");
      return;
    }
    if (method === "turn/started" || method === "turn/completed") {
      this.#turn(method, params["turn"], source);
      return;
    }
    const turnId = params["turnId"];
    if (!wireId(turnId) || (turnId !== this.#state.turnId && !this.#state.completedTurns.has(turnId))) {
      this.#fail(source, "notification_turn_mismatch");
      return;
    }
    if (method === "item/started" || method === "item/completed") {
      this.#item(method, params["item"], turnId, source);
      return;
    }
    const events =
      method === "item/agentMessage/delta"
        ? this.#messages.delta(params)
        : contentEvents(method, params, this.#options.redact);
    if (events === undefined) {
      this.#fail(source, "content_shape_invalid");
      return;
    }
    for (const event of events) this.#emit(source, method, event);
  }

  #turn(method: string, turn: unknown, source: SourceRef): void {
    const projected = trackTurn(this.#state, method, turn);
    if (!projected.ok) {
      this.#fail(source, projected.refusal.reason);
      return;
    }
    if (method === "turn/completed") for (const gap of this.#messages.cancel()) this.#emit(source, "redaction", gap);
    for (const event of projected.value) this.#emit(source, method, event);
  }

  #item(method: string, item: unknown, turnId: string, source: SourceRef): void {
    if (method === "item/completed")
      for (const event of this.#messages.complete(item, turnId)) this.#emit(source, method, event);
    const projected = this.#state.items.observe(
      method,
      item,
      turnId,
      this.#state.completedTurns.has(turnId),
      this.#options.redact,
    );
    if (!projected.ok) {
      this.#fail(source, projected.refusal.reason);
      return;
    }
    for (const event of projected.value) this.#emit(source, method, event);
  }

  #emit(source: SourceRef, vendor: string, body: EventBody): void {
    emitLifecycle(this.#options, source, vendor, body);
  }

  protocolError(source: SourceRef, detail = "unsupported_server_request"): void {
    this.#fail(source, detail);
  }

  #fail(source: SourceRef, detail: string): void {
    this.#state.closed = true;
    this.#state.broken = true;
    this.#emit(source, "protocol", {
      type: "session.error",
      code: "protocol_error",
      detail,
      recoverable: false,
      lastKnown: this.snapshot(),
    });
  }
}
