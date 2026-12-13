import { isPlainObject, type EffectId, type Scheduler } from "@talktalk/protocol";

import {
  cancelWithFallback,
  checkOrigin,
  refuse,
  type AgentEvent,
  type CancelReport,
  type EffectContext,
  type EventOf,
  type LaneControlPort,
  type OpResult,
  type SessionIdentity,
  type WriteAccepted,
} from "../contract.ts";
import { validJournalSource, type LifecycleRpc } from "./journal-rpc.ts";
import type { CodexLifecycle } from "./lifecycle.ts";
import { sameSession } from "./request-state.ts";

type Cancellation = OpResult<CancelReport & { quiescent: boolean }>;
type Terminal = OpResult<EventOf<"turn.completed">>;
interface RecoveryPorts {
  readonly identity: SessionIdentity;
  readonly scheduler: Scheduler;
  readonly stepTimeoutMs: number;
  readonly rpc: LifecycleRpc;
  readonly lifecycle: CodexLifecycle;
  readonly lane: LaneControlPort;
  /** C13 commits cancellation and invalidates queued effects before any interrupt bytes. */
  readonly supersedeQueued: (ctx: EffectContext) => Promise<OpResult<true>>;
}
interface Operation {
  readonly submission: Promise<OpResult<WriteAccepted>>;
  readonly terminal: Promise<Terminal>;
}
export class CodexRecovery {
  readonly #ports: RecoveryPorts;
  readonly #operations = new Map<EffectId, Operation>();
  readonly #waiters = new Map<string, { finish: (result: Terminal) => void }>();
  readonly #cancellations = new Map<EffectId, { cleanup: EffectId; result: Promise<Cancellation> }>();
  readonly #cleanupEffects = new Set<EffectId>();
  #closed = false;
  constructor(ports: RecoveryPorts) {
    if (!Number.isSafeInteger(ports.stepTimeoutMs) || ports.stepTimeoutMs < 1 || ports.stepTimeoutMs > 60_000)
      throw new Error("cancel_bound_invalid");
    this.#ports = ports;
  }

  /** Register terminal evidence first. RPC success/local acceptance never settles the terminal waiter. */
  interrupt(ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const invalid = checkOrigin(this.#ports.identity, ctx);
    if (invalid !== undefined) return Promise.resolve({ ok: false, refusal: invalid });
    const existing = this.#operations.get(ctx.outboxId);
    if (existing !== undefined) return existing.submission;
    const turnId = this.#ports.lifecycle.snapshot().activeTurnId,
      threadId = this.#ports.lifecycle.threadId;
    if (this.#closed || !this.#ports.lifecycle.workReady || turnId === undefined || threadId === undefined)
      return Promise.resolve(refuse("not_ready", "interrupt_active_turn_required"));
    if (this.#waiters.has(turnId) || this.#operations.size >= 10_000)
      return Promise.resolve(refuse("busy", "interrupt_already_pending"));
    const terminal = Promise.withResolvers<Terminal>();
    const cancel = this.#ports.scheduler.after(this.#ports.stepTimeoutMs, () =>
      this.#finish(turnId, refuse("transport_lost", "turn_terminal_timeout")),
    );
    this.#waiters.set(turnId, {
      finish: (result) => {
        cancel();
        terminal.resolve(result);
      },
    });
    const submission = this.#submitInterrupt(threadId, turnId, ctx);
    this.#operations.set(ctx.outboxId, { submission, terminal: terminal.promise });
    return submission;
  }
  async #submitInterrupt(threadId: string, turnId: string, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    try {
      const call = this.#ports.rpc.submit("turn/interrupt", { threadId, turnId }, ctx);
      void call.response
        .then((reply) => {
          if (!reply.ok) this.#finish(turnId, refuse("protocol_error", "interrupt_rpc_failed"));
          return undefined;
        })
        .catch(() => this.#finish(turnId, refuse("transport_lost", "interrupt_rpc_unknown")));
      const written = await call.written;
      if (!written.ok) this.#finish(turnId, written);
      return written;
    } catch {
      const unknown = refuse("transport_lost", "interrupt_write_unknown");
      this.#finish(turnId, unknown);
      return unknown;
    }
  }

  observe(event: AgentEvent): void {
    if (!sameSession(event.origin, this.#ports.identity) || event.historical === true) return;
    if (event.type === "turn.completed" && validJournalSource(event.source, this.#ports.identity))
      this.#finish(event.turnId, { ok: true, value: event });
    if (event.type === "process.exited" || (event.type === "session.error" && !event.recoverable)) this.end();
  }
  end(): void {
    this.#closed = true;
    for (const turnId of this.#waiters.keys()) this.#finish(turnId, refuse("transport_lost", "terminal_evidence_lost"));
  }
  #finish(turnId: string, result: Terminal): void {
    const waiter = this.#waiters.get(turnId);
    if (waiter === undefined) return;
    this.#waiters.delete(turnId);
    waiter.finish(result);
  }

  /** Cleanup is a separate host-fenced effect supplied by dispatch, never an invented outbox ID. */
  cancel(ctx: EffectContext, cleanup: EffectContext): Promise<Cancellation> {
    const previous = this.#cancellations.get(ctx.outboxId);
    if (previous !== undefined)
      return previous.cleanup === cleanup.outboxId
        ? previous.result
        : Promise.resolve(refuse("invalid_origin", "cancel_cleanup_changed"));
    if (this.#cleanupEffects.has(cleanup.outboxId) || this.#cancellations.size >= 10_000)
      return Promise.resolve(refuse("busy", "cleanup_effect_reused"));
    const result = this.#cancel(structuredClone(ctx), structuredClone(cleanup));
    this.#cleanupEffects.add(cleanup.outboxId);
    this.#cancellations.set(ctx.outboxId, { cleanup: cleanup.outboxId, result });
    return result;
  }
  async #cancel(ctx: EffectContext, cleanup: EffectContext): Promise<Cancellation> {
    const invalid = checkOrigin(this.#ports.identity, ctx) ?? checkOrigin(this.#ports.identity, cleanup);
    if (invalid !== undefined) return { ok: false, refusal: invalid };
    if (cleanup.outboxId === ctx.outboxId) return refuse("invalid_origin", "cancel_effects_must_differ");
    try {
      const superseded = await this.#ports.supersedeQueued(ctx);
      if (!superseded.ok) return superseded;
      const threadId = this.#ports.lifecycle.threadId;
      if (threadId === undefined) return refuse("not_ready", "cancel_thread_required");
      const report = await cancelWithFallback(
        {
          interrupt: async () => {
            const accepted = await this.interrupt(ctx);
            if (!accepted.ok) return accepted;
            return this.#operations.get(ctx.outboxId)?.terminal ?? refuse("not_ready", "interrupt_waiter_missing");
          },
          clean: async () => {
            const call = this.#ports.rpc.submit("thread/backgroundTerminals/clean", { threadId }, cleanup);
            const written = await call.written;
            if (!written.ok) return written;
            const reply = await call.response;
            if ((await this.#ports.lane.commandProcesses()).length === 0) this.#ports.lifecycle.commandsReaped();
            return reply.ok &&
              validJournalSource(reply.value.source, this.#ports.identity) &&
              isPlainObject(reply.value.value) &&
              Object.keys(reply.value.value).length === 0
              ? { ok: true, value: { confirmedBy: "thread/backgroundTerminals/clean" } }
              : refuse("transport_lost", "background_cleanup_unconfirmed");
          },
          commandsRunning: () => this.#ports.lifecycle.commandsRunning(),
        },
        this.#ports.lane,
        { scheduler: this.#ports.scheduler, stepTimeoutMs: this.#ports.stepTimeoutMs },
      );
      const quiescent = (await this.#ports.lane.commandProcesses()).length === 0;
      if (quiescent) this.#ports.lifecycle.commandsReaped();
      return { ok: true, value: { ...report, quiescent } };
    } catch {
      return refuse("transport_lost", "cancel_outcome_unknown");
    }
  }
}
