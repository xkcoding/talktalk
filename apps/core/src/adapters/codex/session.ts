import { isPlainObject } from "@talktalk/protocol";

import {
  refuse,
  type AgentSession,
  type EffectContext,
  type LifecycleSnapshot,
  type OpResult,
  type RequestAnswer,
  type ResumeInstruction,
  type SessionIdentity,
  type SourceRef,
  type TurnInput,
  type WriteAccepted,
} from "../contract.ts";
import { decodeEnvelope, type Envelope } from "./envelope.ts";
import { validJournalSource, type JournalRpc } from "./journal-rpc.ts";
import type { LifecycleCheckpoint } from "./lifecycle-state.ts";
import type { CodexLifecycle } from "./lifecycle.ts";
import type { CodexProtocolGuard } from "./protocol-guard.ts";
import type { CodexRecovery } from "./recovery.ts";
import { terminalRequest } from "./request-observations.ts";
import { sameSession, type RequestSnapshot } from "./request-state.ts";
import type { CodexRequests } from "./requests.ts";
import type { CodexResolution } from "./resolution.ts";
import type { TransportCheckpoint } from "./transport-state.ts";
import type { CodexTransport } from "./transport.ts";

interface SessionComponents {
  readonly identity: SessionIdentity;
  readonly lifecycle: CodexLifecycle;
  readonly requests: CodexRequests;
  readonly resolution: CodexResolution;
  readonly recovery: CodexRecovery;
  readonly rpc: JournalRpc;
  readonly transport: CodexTransport;
  readonly protocol: CodexProtocolGuard;
  readonly stop: () => void;
  /** C13 compares the supplied answer with the current persisted authorized payload, including question arrays. */
  readonly matchesAuthorizedAnswer: (answer: RequestAnswer, ctx: EffectContext) => Promise<boolean>;
}
export interface LiveCheckpoint {
  readonly lifecycle: LifecycleCheckpoint;
  readonly requests: RequestSnapshot;
  readonly transport: TransportCheckpoint;
  readonly journal: { readonly nextId: number; readonly offset: number };
}
export interface LiveCatchup {
  readonly identity: SessionIdentity;
  readonly hostAlive: true;
  readonly initialized: true;
  /** C7 certifies complete ordered replay through this offset for this exact surviving process epoch. */
  readonly through: number;
  readonly records: readonly { readonly line: string; readonly source: SourceRef }[];
}

/** C2 session assembled from injected C7/C9/C13 ports. No process discovery, spawn or storage implementation. */
export class CodexSession implements AgentSession {
  readonly identity: SessionIdentity;
  readonly #parts: SessionComponents;
  #tail: Promise<void> = Promise.resolve();
  #closed = false;
  #endQueued = false;
  #hostStopped = false;
  #ending: Promise<void> = Promise.resolve();
  constructor(parts: SessionComponents) {
    this.#parts = parts;
    this.identity = structuredClone(parts.identity);
  }
  /** Wire this to JournalRpc's observer; normalized lifecycle events also feed recovery.observe. */
  observe(envelope: Envelope, source: SourceRef): void {
    const frame = structuredClone(envelope),
      origin = structuredClone(source);
    if (!validJournalSource(origin, this.identity)) {
      this.#end();
      return;
    }
    // Unsupported requests start their response bound at arrival, independent of projection I/O.
    const accepted = this.#parts.protocol.observe(frame, origin, true);
    const fenced = this.#parts.lifecycle.fenceIsolation(frame, origin);
    this.#tail = this.#tail
      .then(async () => {
        await fenced;
        if (!accepted && frame.kind === "request") {
          this.#parts.lifecycle.protocolError(origin);
          await this.#parts.protocol.drain();
          this.#end();
          return undefined;
        }
        if (
          frame.kind === "request" &&
          frame.method !== "mcpServer/elicitation/request" &&
          (this.#parts.lifecycle.snapshot().state === "closed" ||
            !isPlainObject(frame.params) ||
            frame.params["threadId"] !== this.#parts.lifecycle.threadId)
        ) {
          await this.#parts.protocol.reject(frame, origin);
          this.#end();
          return undefined;
        }
        const projected = !accepted && frame.kind === "notification" ? { ...frame, params: {} } : frame;
        const persisted = await this.#parts.requests.consume(projected, origin);
        if (!persisted.ok) {
          if (projected.kind === "request") await this.#parts.protocol.reject(projected, origin);
          this.#end();
          return undefined;
        }
        this.#parts.lifecycle.observe(projected, origin, true);
        if (this.#parts.lifecycle.snapshot().state === "closed") this.#end();
        for (const event of persisted.value) {
          if (event.type === "request.resolved") {
            const entry = this.#parts.requests.lookup(event.requestKey);
            if (entry !== undefined) this.#parts.transport.resolveServer(entry.request.rpcId);
          }
        }
        return undefined;
      })
      .catch(() => {
        this.#end();
      });
    if (!accepted && frame.kind === "request") void this.#parts.protocol.drain().then(() => this.transportError());
  }
  async receive(line: string, source: SourceRef): Promise<void> {
    if (this.#closed || this.#endQueued) {
      const frame = decodeEnvelope(line);
      if (frame?.kind === "request" && validJournalSource(source, this.identity))
        this.#tail = this.#tail.then(() => this.#parts.lifecycle.protocolError(source));
      await this.#tail;
      await this.#ending;
      return;
    }
    this.#parts.rpc.receive(line, source);
    await this.#tail;
    if (this.#parts.transport.closed || this.#parts.lifecycle.snapshot().state === "closed") this.transportError();
    await this.#tail;
    await this.#ending;
  }
  async send(input: TurnInput, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    await this.#tail;
    if (this.#closed) return refuse("transport_lost", "session_closed");
    return this.#parts.lifecycle.send(input, ctx);
  }
  async respond(answer: RequestAnswer, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    await this.#tail;
    if (this.#closed || !this.#parts.lifecycle.workReady)
      return refuse("not_ready", "isolated_session_required", answer.requestKey);
    const entry = this.#parts.requests.lookup(answer.requestKey);
    if (entry === undefined || terminalRequest(entry))
      return refuse("invalid_origin", "request_not_current", answer.requestKey);
    try {
      if (!(await this.#parts.matchesAuthorizedAnswer(structuredClone(answer), structuredClone(ctx))))
        return refuse("invalid_origin", "answer_not_authorized", answer.requestKey);
      const queued = await this.#parts.resolution.queue(
        answer.requestKey,
        entry.requestVersion,
        answer.kind === "decision" ? answer.decision : "answers",
        ctx,
      );
      return queued.ok ? this.#parts.resolution.send(answer.requestKey, queued.value.requestVersion) : queued;
    } catch {
      return refuse("not_ready", "answer_gate_failed", answer.requestKey);
    }
  }
  interrupt(ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    if (this.#endQueued || this.#closed) return Promise.resolve(refuse("transport_lost", "session_closed"));
    return this.#parts.recovery.interrupt(ctx);
  }
  async resume(instruction: ResumeInstruction, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    await this.#tail;
    if (this.#closed || this.#parts.requests.snapshot().requests.length > 0)
      return refuse("invalid_origin", "resume_requires_new_session");
    return this.#parts.lifecycle.resume(instruction, ctx);
  }
  snapshot(): LifecycleSnapshot {
    const lifecycle = this.#parts.lifecycle.snapshot(),
      entries = this.#parts.requests.snapshot().requests;
    const effects = entries.flatMap((entry) =>
      entry.effect !== undefined && ["sending", "written", "ambiguous"].includes(entry.state)
        ? [
            {
              outboxId: entry.effect.outboxId,
              op: "respond" as const,
              outcome: entry.state === "written" ? ("written" as const) : ("unknown" as const),
            },
          ]
        : [],
    );
    return {
      ...lifecycle,
      openRequests: entries.filter((entry) => !terminalRequest(entry)).map((entry) => entry.requestKey),
      inFlight: [...lifecycle.inFlight, ...effects],
    };
  }
  #end(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#parts.recovery.end();
    this.#parts.lifecycle.close({ kind: "exit", laneId: this.identity.laneId, connEpoch: this.identity.connEpoch });
    this.#parts.transport.close();
    this.#stopHost();
    this.#ending = this.#tail.then(async () => {
      const ended = await this.#parts.requests.end();
      if (!ended.ok)
        this.#parts.lifecycle.protocolError(
          { kind: "exit", laneId: this.identity.laneId, connEpoch: this.identity.connEpoch },
          "request_terminalization_failed",
        );
      return undefined;
    });
  }
  #stopHost(): void {
    if (this.#hostStopped) return;
    this.#hostStopped = true;
    this.#parts.stop();
  }
  /** Stop I/O immediately; closing the projection must follow already received journal frames. */
  transportError(): void {
    this.#queueEnd();
  }
  #queueEnd(beforeClose?: () => void): void {
    if (this.#closed || this.#endQueued) return;
    this.#endQueued = true;
    this.#tail = this.#tail.then(() => {
      beforeClose?.();
      this.#end();
      return undefined;
    });
    this.#parts.transport.close();
    this.#stopHost();
  }
  exit(code: number | null, signal: string | null): void {
    this.#queueEnd(() => this.#parts.lifecycle.observeExit(code, signal));
  }
  eof(): void {
    this.#parts.transport.eof();
    this.transportError();
  }
  async close(): Promise<LifecycleSnapshot> {
    this.#end();
    await this.#ending;
    return this.snapshot();
  }
  async checkpoint(): Promise<LiveCheckpoint> {
    await this.#tail;
    await this.#ending;
    return {
      lifecycle: this.#parts.lifecycle.checkpoint(),
      requests: this.#parts.requests.snapshot(),
      transport: this.#parts.transport.checkpoint(),
      journal: this.#parts.rpc.checkpoint(),
    };
  }

  /** The caller freezes dispatch and supplies an atomic core-store/outbox checkpoint before attaching. */
  async restoreLive(saved: LiveCheckpoint, catchup: LiveCatchup): Promise<OpResult<true>> {
    const current = this.#parts.requests.snapshot();
    if (
      !sameSession(catchup.identity, this.identity) ||
      !catchup.hostAlive ||
      !catchup.initialized ||
      !sameSession(saved.requests.identity, this.identity) ||
      saved.requests.ended === true ||
      JSON.stringify(current) !== JSON.stringify(saved.requests) ||
      saved.lifecycle.offset !== saved.requests.journalOffset ||
      saved.journal.offset !== saved.requests.journalOffset ||
      !Number.isSafeInteger(catchup.through) ||
      catchup.through < saved.journal.offset ||
      catchup.records.length > 100_000
    )
      return refuse("invalid_origin", "live_host_checkpoint_mismatch");
    try {
      const lifecycle = this.#parts.lifecycle.restore(saved.lifecycle);
      const transport = lifecycle.ok ? this.#parts.transport.restore(saved.transport) : lifecycle;
      const journal = transport.ok ? this.#parts.rpc.restore(saved.journal) : transport;
      if (!journal.ok) {
        await this.close();
        return journal;
      }
      let cursor = saved.journal.offset;
      for (const record of catchup.records) {
        if (
          !validJournalSource(record.source, this.identity) ||
          record.source.journalOffset <= cursor ||
          record.source.journalOffset > catchup.through
        ) {
          await this.close();
          return refuse("invalid_origin", "live_journal_order_invalid");
        }
        cursor = record.source.journalOffset;
        await this.receive(record.line, record.source);
        if (this.#closed) return refuse("not_ready", "live_replay_failed");
      }
      if (cursor !== catchup.through) {
        await this.close();
        return refuse("invalid_origin", "live_journal_incomplete");
      }
      return this.#parts.lifecycle.recheckIsolation();
    } catch {
      await this.close();
      return refuse("not_ready", "live_restore_failed");
    }
  }
}
