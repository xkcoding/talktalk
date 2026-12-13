import { FRAME_LIMITS, type RpcId } from "@talktalk/protocol";

import {
  refuse,
  type EffectContext,
  type OpResult,
  type SessionIdentity,
  type SourceRef,
  type WriteAccepted,
} from "../contract.ts";
import { decodeEnvelope, type Envelope } from "./envelope.ts";
import type { ClientRequest } from "./generated/ClientRequest.ts";
import type { CodexTransport } from "./transport.ts";

type Method =
  | "thread/start"
  | "thread/resume"
  | "turn/start"
  | "turn/interrupt"
  | "thread/backgroundTerminals/clean"
  | "account/read"
  | "hooks/list"
  | "mcpServerStatus/list"
  | "skills/list";
type RpcParams = { [M in Method]: Extract<ClientRequest, { method: M }>["params"] };

export function validJournalSource(
  source: SourceRef,
  identity: SessionIdentity,
): source is Extract<SourceRef, { kind: "journal" }> {
  return (
    source.kind === "journal" &&
    source.laneId === identity.laneId &&
    source.connEpoch === identity.connEpoch &&
    Number.isSafeInteger(source.journalOffset) &&
    source.journalOffset >= 0
  );
}

export interface RpcSubmission {
  readonly written: Promise<OpResult<WriteAccepted>>;
  readonly response: Promise<
    OpResult<{ readonly value: unknown; readonly source: SourceRef }> & { readonly source?: SourceRef }
  >;
}
export interface LifecycleRpc {
  submit<M extends Method>(method: M, params: RpcParams[M], ctx: EffectContext): RpcSubmission;
}

/** The host passes complete journal lines; framing arbitrary stdout chunks remains transport-owned. */
export class JournalRpc implements LifecycleRpc {
  readonly #transport: CodexTransport;
  readonly #pending = new Map<RpcId, { source?: SourceRef }>();
  readonly #observe: (envelope: Envelope, source: SourceRef) => void;
  readonly #identity: SessionIdentity;
  #offset = -1;
  #nextId = 0;

  constructor(
    transport: CodexTransport,
    identity: SessionIdentity,
    observe: (envelope: Envelope, source: SourceRef) => void,
  ) {
    this.#transport = transport;
    this.#observe = observe;
    this.#identity = identity;
  }

  checkpoint(): { nextId: number; offset: number } {
    return { nextId: this.#nextId, offset: this.#offset };
  }
  restore(saved: { nextId: number; offset: number }): OpResult<true> {
    if (
      this.#nextId !== 0 ||
      this.#offset !== -1 ||
      !Number.isSafeInteger(saved.nextId) ||
      saved.nextId < 0 ||
      saved.nextId > 100_000 ||
      !Number.isSafeInteger(saved.offset) ||
      saved.offset < -1
    )
      return refuse("invalid_origin", "journal_checkpoint_mismatch");
    this.#nextId = saved.nextId;
    this.#offset = saved.offset;
    return { ok: true, value: true };
  }

  receive(line: string, source: SourceRef): void {
    if (!validJournalSource(source, this.#identity)) {
      this.#transport.close("invalid_journal_source");
      return;
    }
    if (source.journalOffset <= this.#offset) return;
    this.#offset = source.journalOffset;
    if (new TextEncoder().encode(line).length > FRAME_LIMITS.lane) {
      this.#transport.close("invalid_frame");
      return;
    }
    const frame = decodeEnvelope(line);
    if (frame !== undefined) {
      if (frame.kind === "response" || frame.kind === "error") {
        const pending = this.#pending.get(frame.id);
        if (pending !== undefined && pending.source === undefined) pending.source = source;
      }
    }
    this.#transport.receive(new TextEncoder().encode(`${line}\n`));
    // Register server IDs first: an isolation handler may synchronously decline the request.
    if (frame !== undefined && !this.#transport.closed) this.#observe(frame, source);
  }

  submit<M extends Method>(method: M, params: RpcParams[M], ctx: EffectContext): RpcSubmission {
    const id = `lifecycle:${this.#nextId++}`;
    const pending: { source?: SourceRef } = {};
    this.#pending.set(id, pending);
    const call = this.#transport.submit(method, params, ctx, id);
    return {
      written: call.written.then((result) =>
        result.ok ? { ok: true, value: { delivery: "accepted_locally", outboxId: ctx.outboxId } } : result,
      ),
      response: call.response.then((result) => {
        this.#pending.delete(id);
        if (!result.ok) return { ...result, ...(pending.source === undefined ? {} : { source: pending.source }) };
        if (pending.source === undefined) return refuse("protocol_error", "response_source_missing");
        return { ok: true, value: { value: result.value, source: pending.source } };
      }),
    };
  }
}
