// Core side of the lane-host channel (design "Interfaces provided" to C5/C11): C5 owns the
// `lanes.sock` listener and peer checks and hands each connection to `accept`. A lane host is
// accepted only for a lane the core started and only with that lane's token; refusals are audited.
// Journal records are applied in offset order, each exactly once, and acknowledged after commit;
// an acknowledgement never passes a record that has not committed (endpoint/applier.ts).
import {
  isCompatible,
  parseFrame,
  PROTOCOL_VERSION,
  type CallId,
  type EffectId,
  type LaneId,
  type ProtocolError,
} from "@talktalk/protocol";

import type { Ports } from "../../kernel/ports.ts";
import type { Store } from "../../store/store.ts";
import type { FramePort } from "../frames.ts";
import { readLaneRecord, tokenMatches } from "../records.ts";
import { HostFrame, type FrameOf } from "../wire.ts";
import { RecordApplier } from "./applier.ts";
import type { LaneRecordSink } from "./apply.ts";
import { Pending } from "./pending.ts";

type Hello = FrameOf<HostFrame, "lane.hello">;
export type LaneStatusFrame = FrameOf<HostFrame, "lane.status">;
export type TtFrame = FrameOf<HostFrame, "lane.tt">;
export type TtReply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: ProtocolError };

/**
 * Handles a `tt` call forwarded by a lane host (C11/C13); must be idempotent per call id. `deferred`
 * (a `tt ask` waiting for the owner) sends nothing now: the answer goes out later via `deliver`,
 * which distinguishes the host's reply from a disconnect before or after send.
 */
export type TtHandler = (laneId: LaneId, call: TtFrame) => Promise<TtReply | "deferred">;

export interface EndpointOptions {
  readonly store: Store;
  readonly controlDir: string;
  readonly ports: Pick<Ports, "scheduler" | "ids">;
  readonly sink: LaneRecordSink;
  readonly tt?: TtHandler;
  /** A connection that sends no hello within this bound is closed. */
  readonly helloBoundMs?: number;
  /** Records a connection may queue behind an uncommitted one before it is closed (default 1024). */
  readonly maxQueuedRecords?: number;
}

/** Check written explicitly. An unknown outcome may already have reached the agent. */
export type WriteOutcome =
  | { readonly written: true }
  | { readonly written: false; readonly code: string }
  | { readonly written: "unknown"; readonly code: "outcome_unknown" };

type Disconnected = "no_lane_host" | "outcome_unknown";
export type DeliveryOutcome = "delivered" | "no_waiter" | Disconnected;

export type EndpointEvent =
  | { readonly kind: "connected" | "closed"; readonly laneId: LaneId; readonly hello: Hello }
  | {
      readonly kind: "applied";
      readonly laneId: LaneId;
      readonly record: Parameters<LaneRecordSink>[2];
      readonly outcome: "applied" | "duplicate" | "refused";
    }
  | { readonly kind: "refused"; readonly laneId: string; readonly reason: string };

interface Connection {
  readonly laneId: LaneId;
  readonly port: FramePort;
  readonly hello: Hello;
  readonly applier: RecordApplier;
}

const CORE_VERSION = "0.0.0";

export class LaneEndpoint {
  readonly #options: EndpointOptions;
  readonly #connections = new Map<LaneId, Connection>();
  readonly #acked = new Map<LaneId, number>();
  readonly #writes = new Pending<string, WriteOutcome>();
  readonly #statuses = new Pending<number, LaneStatusFrame>();
  readonly #processes = new Pending<number, readonly number[]>();
  readonly #deliveries = new Pending<CallId, boolean>();
  readonly #listeners = new Set<(event: EndpointEvent) => void>();
  #nonce = 0;

  constructor(options: EndpointOptions) {
    this.#options = options;
  }

  /** Connection and apply events (C11 checks a closed lane host for loss; tests await them). */
  onEvent(listener: (event: EndpointEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event: EndpointEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  connected(laneId: LaneId): boolean {
    return this.#connections.has(laneId);
  }

  /** The highest offset this core process committed and acknowledged for the lane; -1 if none. */
  acked(laneId: LaneId): number {
    return this.#acked.get(laneId) ?? -1;
  }

  accept(port: FramePort): void {
    const bound = this.#options.helloBoundMs ?? 5_000;
    const state: { connection?: Connection } = {};
    const timer = this.#options.ports.scheduler.after(bound, () => {
      if (state.connection === undefined) port.close();
    });
    port.onLine((line) => {
      if (state.connection !== undefined) {
        this.#frame(state.connection, line);
        return;
      }
      timer();
      void this.#authenticate(port, line).then((connection) => {
        if (connection !== undefined) state.connection = connection;
        return connection;
      });
    });
    port.onClose(() => {
      timer();
      state.connection?.applier.close();
      const connection = state.connection;
      if (connection === undefined || this.#connections.get(connection.laneId) !== connection) return;
      this.#connections.delete(connection.laneId);
      this.#emit({ kind: "closed", laneId: connection.laneId, hello: connection.hello });
    });
  }

  async #authenticate(port: FramePort, line: string): Promise<Connection | undefined> {
    const parsed = parseFrame(HostFrame, line);
    if (!parsed.ok || parsed.frame.type !== "lane.hello") {
      await this.#refuse(port, "unknown", "hello_required");
      return undefined;
    }
    const hello = parsed.frame;
    const record = readLaneRecord(this.#options.controlDir, hello.laneId);
    const reason =
      record === undefined
        ? "unknown_lane"
        : !tokenMatches(hello.laneToken, record.tokenHash)
          ? "wrong_token"
          : !isCompatible(hello.protocolVersion)
            ? "protocol_mismatch"
            : undefined;
    if (reason !== undefined) {
      await this.#refuse(port, hello.laneId, reason, hello.hostPid);
      return undefined;
    }
    const laneId = hello.laneId;
    const applier = new RecordApplier({
      store: this.#options.store,
      laneId,
      sink: this.#options.sink,
      scheduler: this.#options.ports.scheduler,
      ...(this.#options.maxQueuedRecords === undefined ? {} : { maxQueued: this.#options.maxQueuedRecords }),
      overflow: () => port.close(),
      committed: (applied, outcome) => {
        this.#acked.set(laneId, Math.max(this.acked(laneId), outcome.offset));
        port.send({ type: "lane.ack", offset: outcome.offset });
        this.#emit({ kind: "applied", laneId, record: applied, outcome: outcome.kind });
      },
    });
    const connection: Connection = { laneId, port, hello, applier };
    const previous = this.#connections.get(hello.laneId);
    this.#connections.set(hello.laneId, connection);
    previous?.port.close();
    port.send({
      type: "lane.welcome",
      coreVersion: CORE_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      ackedOffset: this.acked(hello.laneId),
    });
    this.#emit({ kind: "connected", laneId: hello.laneId, hello });
    return connection;
  }

  async #refuse(port: FramePort, laneId: string, reason: string, hostPid?: number): Promise<void> {
    const code =
      reason === "protocol_mismatch" ? "protocol_mismatch" : reason === "hello_required" ? reason : "unauthorized";
    port.send({ type: "error", error: { code, message: `lane host refused: ${reason}`, retryable: false } });
    port.close();
    await this.#options.store.commit(
      {
        commandId: this.#options.ports.ids.id("cmd"),
        name: "lane.auth_refused",
        args: { laneId, reason },
        actor: "module:lanes",
      },
      () => ({
        result: null,
        audit: [
          {
            entity: "lane",
            id: laneId,
            to: "refused",
            reason,
            decider: "code:lanes.endpoint.authenticate",
            refs: hostPid === undefined ? {} : { hostPid },
          },
        ],
      }),
    );
    this.#emit({ kind: "refused", laneId, reason });
  }

  #frame(connection: Connection, line: string): void {
    const parsed = parseFrame(HostFrame, line);
    if (!parsed.ok) return;
    const frame = parsed.frame;
    switch (frame.type) {
      case "lane.record":
        connection.applier.submit(frame.record);
        return;
      case "lane.writeResult":
        this.#writes.settle(
          connection.port,
          `${frame.outboxId}:${frame.claimEpoch}`,
          frame.written ? { written: true } : { written: false, code: frame.error?.code ?? "internal" },
        );
        return;
      case "lane.status":
        if (frame.nonce !== null) this.#statuses.settle(connection.port, frame.nonce, frame);
        return;
      case "lane.processes":
        this.#processes.settle(connection.port, frame.requestId, frame.pids);
        return;
      case "lane.ttDelivery":
        this.#deliveries.settle(connection.port, frame.callId, frame.delivered);
        return;
      case "lane.tt":
        void this.#tt(connection, frame);
        return;
      default:
        return;
    }
  }

  async #tt(connection: Connection, call: TtFrame): Promise<void> {
    const handler = this.#options.tt;
    const reply: TtReply | "deferred" =
      handler === undefined
        ? { ok: false, error: { code: "unavailable", message: "no tt handler", retryable: true } }
        : await handler(connection.laneId, call).catch((): TtReply | "deferred" => ({
            ok: false,
            error: { code: "internal", message: "tt handler failed", retryable: false },
          }));
    if (reply !== "deferred") connection.port.send({ type: "lane.ttReply", callId: call.callId, ...reply });
  }

  /** Register before sending. Without a timeout, only close can settle the waiter without a reply. */
  async #sendForReply<K, V>(laneId: LaneId, frame: object, pending: Pending<K, V>, key: K): Promise<V | Disconnected> {
    const port = this.#connections.get(laneId)?.port;
    if (!port || port.closed) return "no_lane_host";
    const done = pending.wait(key, port);
    let sent = false;
    port.send(frame, () => {
      sent = true;
    });
    const result = await done;
    return result ?? (sent ? "outcome_unknown" : "no_lane_host");
  }

  /** A lost reply after send leaves delivery unknown and cannot authorize a retry. */
  async write(laneId: LaneId, write: { outboxId: EffectId; claimEpoch: number; line: string }): Promise<WriteOutcome> {
    const result = await this.#sendForReply(
      laneId,
      { type: "lane.write", ...write },
      this.#writes,
      `${write.outboxId}:${write.claimEpoch}`,
    );
    if (result === "no_lane_host") return { written: false, code: result };
    if (result === "outcome_unknown") return { written: "unknown", code: result };
    return result;
  }

  /** Probes a lane host; `undefined` when it does not answer within `boundMs` (lost or not connected). */
  probe(laneId: LaneId, boundMs: number): Promise<LaneStatusFrame | undefined> {
    const connection = this.#connections.get(laneId);
    if (connection === undefined) return Promise.resolve(undefined);
    const nonce = (this.#nonce += 1);
    const done = this.#statuses.wait(nonce, connection.port, { scheduler: this.#options.ports.scheduler, ms: boundMs });
    connection.port.send({ type: "lane.probe", nonce });
    return done;
  }

  /** Lists (`list`) or kills (`kill`) the agent's command processes; `undefined` without a lane host. */
  processes(laneId: LaneId, op: "list" | "kill"): Promise<readonly number[] | undefined> {
    const connection = this.#connections.get(laneId);
    if (connection === undefined) return Promise.resolve(undefined);
    const requestId = (this.#nonce += 1);
    const done = this.#processes.wait(requestId, connection.port);
    connection.port.send({ type: "lane.processes?", requestId, op });
    return done;
  }

  /** Only a matching lane.ttDelivery can confirm delivery or the absence of a waiter. */
  async deliver(laneId: LaneId, callId: CallId, reply: TtReply): Promise<DeliveryOutcome> {
    const result = await this.#sendForReply(
      laneId,
      { type: "lane.ttReply", callId, ...reply },
      this.#deliveries,
      callId,
    );
    if (typeof result === "boolean") return result ? "delivered" : "no_waiter";
    return result;
  }

  /** Sends a frame without a reply (closeTt, stop, startAgent). False without a lane host. */
  send(
    laneId: LaneId,
    frame: { readonly type: "lane.closeTt" | "lane.stop" | "lane.startAgent"; readonly reason?: string },
  ): boolean {
    const connection = this.#connections.get(laneId);
    connection?.port.send(frame);
    return connection !== undefined;
  }
}
