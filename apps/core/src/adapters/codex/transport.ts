import { FrameDecoder, FRAME_LIMITS, isPlainObject, type Cancel, type RpcId, type Scheduler } from "@talktalk/protocol";

import {
  checkOrigin,
  refuse,
  type EffectContext,
  type OpResult,
  type SessionIdentity,
  type WritePort,
} from "../contract.ts";
import { CLIENT_METHODS, decodeEnvelope, validId, type Envelope } from "./envelope.ts";
import type { InitializeParams } from "./generated/InitializeParams.ts";
import { validTransportCheckpoint, type TransportCheckpoint, type ServerState } from "./transport-state.ts";

export function initializeParams(): InitializeParams {
  return {
    clientInfo: { name: "talktalk", title: "talktalk", version: "0.0.0" },
    capabilities: { experimentalApi: true, requestAttestation: false },
  };
}

type Result = OpResult<unknown>;
type Request = Extract<Envelope, { kind: "request" }>;
type Notification = Extract<Envelope, { kind: "notification" }>;
interface Pending {
  readonly resolve: (result: Result) => void;
  readonly cancel: Cancel;
  written: boolean;
  response?: Result;
}

interface TransportOptions {
  readonly identity: SessionIdentity;
  readonly write: WritePort;
  readonly scheduler: Scheduler;
  readonly onRequest: (request: Request) => void;
  readonly onNotification: (notification: Notification) => void;
  /** Receives fixed codes only. Raw wire data and exceptions never enter diagnostics. */
  readonly onError: (code: string) => void;
  readonly maxFrameBytes?: number;
  readonly requestTimeoutMs?: number;
}

/** A sans-IO stdio endpoint. The lane host owns bytes, journaling, fencing and process effects. */
export class CodexTransport {
  readonly #options: TransportOptions;
  readonly #decoder: FrameDecoder;
  readonly #clients = new Map<RpcId, Pending>();
  readonly #usedClientIds = new Set<RpcId>();
  readonly #writes = new Map<Cancel, (result: Result) => void>();
  readonly #servers = new Map<RpcId, ServerState>();
  readonly #orphanedClients = new Set<RpcId>();
  #state: "new" | "initializing" | "ready" | "closed" = "new";
  #partial = false;
  #initialized = false;
  #nextId = 0;

  constructor(options: TransportOptions) {
    this.#options = options;
    this.#decoder = new FrameDecoder(options.maxFrameBytes ?? FRAME_LIMITS.lane);
  }

  get closed(): boolean {
    return this.#state === "closed";
  }

  get ready(): boolean {
    return this.#state === "ready";
  }

  checkpoint(): TransportCheckpoint {
    return {
      identity: structuredClone(this.#options.identity),
      initialized: this.#initialized,
      partial: this.#partial,
      nextId: this.#nextId,
      usedClientIds: [...this.#usedClientIds],
      pendingClientIds: [...this.#clients.keys(), ...this.#orphanedClients],
      servers: [...this.#servers].map(([id, state]) => ({ id, state })),
    };
  }
  /** Attach only to the same initialized live host. Never emit another handshake or resend RPCs. */
  restore(saved: TransportCheckpoint): Result {
    if (this.#state !== "new" || !validTransportCheckpoint(saved, this.#options.identity))
      return refuse("invalid_origin", "transport_checkpoint_mismatch");
    this.#nextId = saved.nextId;
    for (const id of saved.usedClientIds) this.#usedClientIds.add(id);
    for (const id of saved.pendingClientIds) this.#orphanedClients.add(id);
    for (const entry of saved.servers) this.#servers.set(entry.id, entry.state === "sending" ? "unknown" : entry.state);
    this.#state = "ready";
    this.#initialized = true;
    return { ok: true, value: undefined };
  }

  /** The dialect passes generated InitializeParams; this layer does not invent a second schema. */
  async initialize(params: unknown, ctx: EffectContext): Promise<Result> {
    if (this.#state !== "new") return refuse("not_ready", "handshake_already_started");
    this.#state = "initializing";
    const input = isPlainObject(params) ? params : initializeParams();
    const result = await this.#request(
      "initialize",
      {
        ...input,
        capabilities: {
          ...(isPlainObject(input.capabilities) ? input.capabilities : {}),
          experimentalApi: true,
        },
      },
      ctx,
      this.#nextId++,
    );
    if (!result.ok) {
      this.close("handshake_failed");
      return result;
    }
    if (this.#closed()) return refuse("transport_lost", "connection_closed");
    const initialized = await this.#write({ method: "initialized" }, ctx);
    if (!initialized.ok) {
      this.close("handshake_failed");
      return initialized;
    }
    if (this.#closed()) return refuse("transport_lost", "connection_closed");
    this.#state = "ready";
    this.#initialized = true;
    return result;
  }

  request(method: string, params: unknown, ctx: EffectContext, id?: RpcId): Promise<Result> {
    return this.submit(method, params, ctx, id).response;
  }

  /** Local host acceptance and remote RPC acknowledgement are separate observations. */
  submit(
    method: string,
    params: unknown,
    ctx: EffectContext,
    id?: RpcId,
  ): {
    written: Promise<Result>;
    response: Promise<Result>;
  } {
    const written = Promise.withResolvers<Result>();
    const response = !this.ready
      ? Promise.resolve(refuse("not_ready", "handshake_incomplete"))
      : !CLIENT_METHODS.has(method)
        ? Promise.resolve(refuse("unsupported", "forbidden_method"))
        : this.#request(method, params, ctx, id ?? this.#nextId++, written.resolve);
    // Pre-write validation and connection shutdown also settle the submission waiter.
    void response.then((result) => {
      if (!result.ok) written.resolve(result);
      return undefined;
    });
    return { written: written.promise, response };
  }

  #request(
    method: string,
    params: unknown,
    ctx: EffectContext,
    id: RpcId,
    onWrite?: (result: Result) => void,
  ): Promise<Result> {
    if (!validId(id) || this.#usedClientIds.has(id))
      return Promise.resolve(refuse("protocol_error", "client_id_conflict"));
    if (this.#usedClientIds.size >= 100_000) return Promise.resolve(refuse("busy", "connection_id_limit"));
    if (this.#clients.size >= 1024) return Promise.resolve(refuse("busy", "pending_request_limit"));
    const result = Promise.withResolvers<Result>();
    const cancel = this.#options.scheduler.after(this.#options.requestTimeoutMs ?? 60_000, () => {
      this.close("rpc_timeout");
    });
    const pending: Pending = { resolve: result.resolve, cancel, written: false };
    // Register before writing: a replay or local host may deliver the response synchronously.
    this.#clients.set(id, pending);
    this.#usedClientIds.add(id);
    void this.#write({ id, method, params }, ctx).then((receipt) => {
      onWrite?.(receipt);
      if (this.#clients.get(id) !== pending) return undefined;
      if (!receipt.ok) {
        this.#finish(id, receipt);
        return undefined;
      }
      pending.written = true;
      if (pending.response !== undefined) this.#finish(id, pending.response);
      return undefined;
    });
    return result.promise;
  }

  /** Reserved for the current authorized dialect response; the host checks the send preconditions. */
  async respond(id: RpcId, result: unknown, ctx: EffectContext): Promise<Result> {
    if (this.#closed()) return refuse("transport_lost", "connection_closed");
    if (this.#servers.get(id) !== "pending") return refuse("invalid_origin", "server_request_not_pending");
    this.#servers.set(id, "sending");
    const receipt = await this.#write({ id, result }, ctx);
    if (this.#servers.has(id))
      this.#servers.set(id, receipt.ok ? "sent" : receipt.refusal.code === "transport_lost" ? "unknown" : "pending");
    return receipt;
  }

  /** Fixed protocol error only; caller supplies the host-fenced effect for this exact request. */
  async rejectUnknown(id: RpcId, ctx: EffectContext): Promise<Result> {
    if (this.#closed()) return refuse("transport_lost", "connection_closed");
    if (this.#servers.get(id) !== "pending") return refuse("invalid_origin", "server_request_not_pending");
    this.#servers.set(id, "sending");
    const receipt = await this.#write({ id, error: { code: -32601, message: "Method not supported" } }, ctx);
    if (this.#servers.has(id))
      this.#servers.set(id, receipt.ok ? "sent" : receipt.refusal.code === "transport_lost" ? "unknown" : "pending");
    return receipt;
  }

  /** Resolution/clear is observed by the dialect. A duplicate reply can never reuse this entry. */
  resolveServer(id: RpcId): void {
    this.#servers.delete(id);
  }

  /** Incoming UTF-8 bytes may end inside a character or contain many newline-delimited envelopes. */
  receive(chunk: Uint8Array): void {
    if (this.#closed()) return;
    const lastNewline = chunk.lastIndexOf(0x0a);
    this.#partial = lastNewline === -1 ? this.#partial || chunk.length > 0 : lastNewline < chunk.length - 1;
    for (const frame of this.#decoder.push(chunk)) {
      if (this.#closed()) break;
      if (frame.kind === "error") {
        this.close("invalid_frame");
        break;
      }
      const envelope = decodeEnvelope(frame.line);
      if (envelope === undefined) {
        this.close("invalid_envelope");
        break;
      }
      try {
        this.#route(envelope);
      } catch {
        this.close("handler_failed");
      }
    }
  }

  #route(envelope: Envelope): void {
    if (envelope.kind === "notification") {
      this.#options.onNotification(envelope);
      return;
    }
    if (envelope.kind === "request") {
      if (this.#servers.has(envelope.id)) {
        this.close("duplicate_server_request");
        return;
      }
      if (this.#servers.size >= 1024) {
        this.close("server_request_limit");
        return;
      }
      this.#servers.set(envelope.id, "pending");
      this.#options.onRequest(envelope);
      return;
    }
    if (this.#orphanedClients.delete(envelope.id)) return;
    const pending = this.#clients.get(envelope.id);
    if (pending === undefined) {
      this.#options.onError("unmatched_response");
      return;
    }
    const response: Result =
      envelope.kind === "error" ? refuse("protocol_error", "remote_rpc_error") : { ok: true, value: envelope.result };
    if (pending.written) this.#finish(envelope.id, response);
    else if (pending.response !== undefined) this.close("duplicate_client_response");
    else pending.response = response;
  }

  #finish(id: RpcId, result: Result): void {
    const pending = this.#clients.get(id);
    if (pending === undefined) return;
    this.#clients.delete(id);
    pending.cancel();
    pending.resolve(result);
  }

  async #write(frame: object, ctx: EffectContext): Promise<Result> {
    if (this.#closed()) return refuse("transport_lost", "connection_closed");
    const invalid = checkOrigin(this.#options.identity, ctx);
    if (invalid !== undefined) return { ok: false, refusal: invalid };
    let line: string;
    try {
      line = `${JSON.stringify(frame)}\n`;
    } catch {
      return refuse("protocol_error", "unserializable_frame");
    }
    if (new TextEncoder().encode(line).length - 1 > (this.#options.maxFrameBytes ?? FRAME_LIMITS.lane)) {
      return refuse("protocol_error", "outbound_frame_too_large");
    }
    const timeout = Promise.withResolvers<Result>();
    const cancel = this.#options.scheduler.after(this.#options.requestTimeoutMs ?? 60_000, () => {
      this.close("write_timeout");
      timeout.resolve(refuse("transport_lost", "write_timeout"));
    });
    this.#writes.set(cancel, timeout.resolve);
    try {
      const write = this.#options.write
        .write(line, ctx)
        .then((receipt): Result =>
          receipt.written
            ? { ok: true, value: { delivery: "accepted_locally", outboxId: ctx.outboxId } }
            : refuse("invalid_origin", "host_write_refused"),
        );
      return await Promise.race([write, timeout.promise]);
    } catch {
      this.close("write_outcome_unknown");
      return refuse("transport_lost", "write_outcome_unknown");
    } finally {
      cancel();
      this.#writes.delete(cancel);
    }
  }

  /** stderr is never protocol evidence and may contain arbitrary secrets. Do not retain it. */
  stderr(chunk: Uint8Array): void {
    if (chunk.length > 0 && !this.#closed()) this.#options.onError("stderr_omitted");
  }

  eof(): void {
    this.close(this.#partial ? "unterminated_frame" : "stdout_eof");
  }

  close(code = "connection_closed"): void {
    if (this.#closed()) return;
    this.#state = "closed";
    for (const id of this.#clients.keys()) {
      this.#orphanedClients.add(id);
      this.#finish(id, refuse("transport_lost", code));
    }
    for (const [cancel, resolve] of this.#writes) {
      cancel();
      resolve(refuse("transport_lost", code));
    }
    this.#writes.clear();
    this.#options.onError(code);
  }

  #closed(): boolean {
    return this.#state === "closed";
  }
}
