import {
  ClientFrame,
  CoreFrame,
  CoreToLaneFrame,
  LaneHostFrame,
  FrameDecoder,
  FRAME_LIMITS,
  PROTOCOL_VERSION,
  decodeCommand,
  decodeTtCall,
  errorFrom,
  invalidTopics,
  isCompatible,
  notifyOnlyAllows,
  parseFrame,
  presenceAllowed,
  type BootId,
  type SubscriptionId,
  type CommandId,
  type DecodedCommand,
  type ErrorCode,
  type Infer,
  type ProtocolError,
} from "@talktalk/protocol";

import type { Ports } from "../kernel/ports.ts";
import { Authenticator, type Principal, type Session } from "./auth.ts";
import type { HelperConnection } from "./helper-fences.ts";
import { LaneCalls } from "./lane-calls.ts";
import type { HelperPrincipal, LaneHooks } from "./lane-port.ts";
import type { Peer } from "./peer.ts";
import type { PresenceSink } from "./presence.ts";
import { RejectionLog } from "./rejections.ts";

export type WireFrame = CoreFrame | Infer<typeof CoreToLaneFrame>;
type Owner = Extract<Principal, { kind: "owner" }>;
type Helper = HelperPrincipal;
type Client = ClientFrame;
type Lane = Infer<typeof LaneHostFrame>;

export interface IngressHooks extends LaneHooks {
  /** C3/C16 must supply a refs-only/redaction check; false or exceptions fail closed. */
  safe(value: unknown): boolean;
  send(frame: WireFrame): void;
  close(): void;
  command(actor: Owner, commandId: CommandId, command: DecodedCommand): Promise<CoreFrame>;
  subscribe(frame: Extract<Client, { type: "subscribe" }>): void;
  unsubscribe(subscriptionId: SubscriptionId): void;
  disconnected(): void;
}

export interface IngressOptions {
  readonly connectionId: string;
  readonly presence?: PresenceSink;
  readonly rejections?: Pick<RejectionLog, "record">;
  readonly endpoint: "owner" | "helper";
  readonly peer: Peer | undefined;
  readonly auth: Authenticator;
  readonly ports: Ports;
  readonly bootId: BootId;
  readonly coreVersion: string;
  readonly hooks: IngressHooks;
}

/** Serial authenticated ingress. Raw hello bytes live only in the bounded decoding queue. */
export class Ingress {
  readonly #options: IngressOptions;
  readonly #rejections: Pick<RejectionLog, "record">;
  #decoder: FrameDecoder;
  readonly #calls: LaneCalls;
  readonly #abort = new AbortController();
  readonly #cancelHello: () => void;
  #draining: Promise<void> | undefined;
  #session: Session | undefined;
  #helperConnection: HelperConnection | undefined;
  #hello: Extract<Client, { type: "hello" }> | undefined;
  #laneEpoch = 0;
  #closed = false;
  #presenceDelivered = false;

  constructor(options: IngressOptions) {
    this.#options = options;
    this.#calls = new LaneCalls(
      options.ports,
      options.auth.helperConnections,
      (actor, frame, signal) => options.hooks.lane(actor, frame, signal),
      (frame) => this.send(frame),
      async () => (await this.#session?.valid()) ?? false,
    );
    this.#rejections = options.rejections ?? new RejectionLog();
    this.#decoder = new FrameDecoder(64 * 1024);
    this.#cancelHello = options.ports.scheduler.after(5000, () => this.fail("timeout", true));
  }

  get closed(): boolean {
    return this.#closed;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    const cleanup = [
      () => this.#cancelHello(),
      () => this.#calls.close(),
      () => this.#abort.abort(),
      () => this.#session?.close(),
      () => this.#helperConnection?.close(),
      () => {
        if (this.#presenceDelivered) this.#options.presence?.disconnected(this.#options.connectionId);
      },
      () => this.#options.hooks.disconnected(),
      () => this.#options.hooks.close(),
    ];
    for (const action of cleanup) {
      try {
        action();
      } catch {
        /* A foreign sink must not stop independent cleanup or escape a socket event. */
      }
    }
  }

  #reject(code: ErrorCode): void {
    if (this.#closed) return;
    const { connectionId, endpoint, ports } = this.#options;
    try {
      this.#rejections.record({ type: "transport.rejected", at: ports.clock.now(), connectionId, endpoint, code });
    } catch {
      /* Logging failure cannot grant authority or escape a socket callback. */
    }
  }

  fail(code: ErrorCode, fatal = false): void {
    this.#reject(code);
    this.send({ type: "error", error: errorFrom(code, code), fatal });
    if (fatal) this.close();
  }

  send(frame: WireFrame): void {
    if (this.#closed) return;
    const schema = this.#options.endpoint === "owner" || frame.type === "error" ? CoreFrame : CoreToLaneFrame;
    try {
      if (!schema.decode(frame).ok || !this.#options.hooks.safe(frame)) {
        this.close();
        return;
      }
      this.#options.hooks.send(frame);
    } catch {
      this.close();
    }
  }

  /** The producer must await this promise before supplying another read. */
  receive(chunk: Uint8Array): Promise<void> {
    if (this.#closed) return Promise.resolve();
    if (this.#draining) return Promise.reject(new Error("ingress_backpressure"));
    this.#draining = this.#consume(chunk).finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  async #consume(chunk: Uint8Array): Promise<void> {
    try {
      // Decode one bounded piece at a time; await each handler before decoding more.
      // A read boundary is not a message boundary and must never discard valid frames.
      for (let offset = 0; offset < chunk.length && !this.#closed;) {
        const newline = chunk.indexOf(10, offset);
        const end = Math.min(offset + 64 * 1024, newline < 0 ? chunk.length : newline + 1);
        const events = this.#decoder.push(chunk.slice(offset, end));
        offset = end;
        for (const event of events) {
          if (this.#closed) break;
          if (event.kind === "error") {
            this.fail(event.error.code, true);
            break;
          }
          await this.#line(event.line);
        }
      }
    } catch {
      this.fail("internal", true);
    }
  }

  async #line(line: string): Promise<void> {
    const owner = this.#options.endpoint === "owner";
    const decoded = owner ? parseFrame(ClientFrame, line) : parseFrame(LaneHostFrame, line);
    if (!decoded.ok) {
      this.fail(
        this.#session ? decoded.error.code : "hello_required",
        !this.#session || decoded.error.code !== "unknown_message_type",
      );
      return;
    }
    const frame = decoded.frame;
    if (!this.#session) {
      await this.#authenticate(frame);
      return;
    }
    if (!(await this.#session.valid()) || this.#closed) return;
    if (frame.type === "hello" || frame.type === "lane.hello") {
      this.fail("not_permitted");
      return;
    }
    if (!this.#options.hooks.safe(frame)) {
      this.fail("not_permitted");
      return;
    }
    if (this.#session.principal.kind === "owner") {
      const parsed = ClientFrame.decode(frame);
      if (!parsed.ok) {
        this.fail("not_permitted");
        return;
      }
      await this.#owner(parsed.value, this.#session.principal);
    } else {
      const parsed = LaneHostFrame.decode(frame);
      if (!parsed.ok || parsed.value.type === "lane.hello") {
        this.fail("not_permitted");
        return;
      }
      const connection = this.#helperConnection;
      if (!connection?.current()) {
        this.close();
        return;
      }
      await this.#helper(parsed.value, { ...this.#session.principal, connection });
    }
  }

  async #authenticate(frame: Client | Lane): Promise<void> {
    const { auth, endpoint, peer, ports, hooks, bootId, coreVersion } = this.#options;
    if (
      frame.type !== (endpoint === "owner" ? "hello" : "lane.hello") ||
      (frame.type !== "hello" && frame.type !== "lane.hello")
    ) {
      this.fail("hello_required", true);
      return;
    }
    const session = await auth.authenticate({
      endpoint,
      peer,
      token: frame.type === "hello" ? frame.token : frame.laneToken,
      ...(frame.type === "lane.hello" ? { laneId: frame.laneId, hostPid: frame.hostPid } : {}),
      disconnect: () => this.close(),
    });
    if (this.#closed) {
      session?.close();
      return;
    }
    if (!session) {
      this.fail("unauthorized", true);
      return;
    }
    this.#session = session;
    if (!isCompatible(frame.protocolVersion)) {
      this.send({
        type: "error",
        error: errorFrom("protocol_mismatch", "protocol_mismatch", {
          details: { core: PROTOCOL_VERSION, client: frame.protocolVersion },
        }),
        fatal: true,
      });
      this.close();
      return;
    }
    if (frame.type === "hello") {
      // Keep client metadata only; discard authentication bytes immediately.
      this.#hello = { ...frame, token: null };
      this.send({
        type: "welcome",
        coreVersion,
        protocolVersion: PROTOCOL_VERSION,
        bootId,
        serverTime: ports.clock.now(),
      });
    } else if (session.principal.kind === "helper") {
      const connection = auth.helperConnections.claim(session.principal.registration.laneId, () => this.close());
      this.#helperConnection = connection;
      const { type, laneId, protocolVersion, hostPid, agentPid, connEpoch, journalHead } = frame;
      const ackedOffset = await hooks.laneWelcome(
        { ...session.principal, connection },
        {
          type,
          laneId,
          protocolVersion,
          hostPid,
          agentPid,
          connEpoch,
          journalHead,
        },
      );
      if (!(await session.valid()) || this.#closed) return;
      this.#laneEpoch = frame.connEpoch;
      this.send({ type: "lane.welcome", coreVersion, protocolVersion: PROTOCOL_VERSION, ackedOffset });
    }
    this.#decoder = new FrameDecoder(endpoint === "owner" ? FRAME_LIMITS.owner : FRAME_LIMITS.lane);
    this.#cancelHello();
  }

  #result(commandId: CommandId, error: ProtocolError): void {
    this.#reject(error.code);
    this.send({ type: "result", commandId, ok: false, error: errorFrom(error.code, error.code) });
  }

  async #owner(frame: Client, actor: Owner): Promise<void> {
    const hooks = this.#options.hooks;
    if (this.#hello?.mode === "notify-only" && !notifyOnlyAllows(frame)) {
      if (frame.type === "command") this.#result(frame.commandId, errorFrom("not_permitted", "not_permitted"));
      else this.fail("not_permitted");
      return;
    }
    switch (frame.type) {
      case "presence":
        if (!this.#hello || !presenceAllowed({ kind: this.#hello.client.kind, mode: this.#hello.mode })) {
          this.fail("not_permitted");
          return;
        }
        if (!this.#options.presence) {
          this.fail("unavailable");
          return;
        }
        this.#presenceDelivered = true;
        this.#options.presence.present(this.#options.connectionId, frame);
        return;
      case "ping":
        this.send({ type: "pong", nonce: frame.nonce });
        return;
      case "subscribe":
        if (invalidTopics(frame.topics).length) {
          this.send({
            type: "error",
            error: errorFrom("invalid_args", "invalid_args"),
            fatal: false,
            ref: { subscriptionId: frame.subscriptionId },
          });
          return;
        }
        hooks.subscribe(frame);
        return;
      case "unsubscribe":
        hooks.unsubscribe(frame.subscriptionId);
        return;
      case "command": {
        // The value-bearing credential path is composed separately by C16, never receipted here.
        if (frame.name === "credential.set") {
          this.#result(frame.commandId, errorFrom("not_permitted", "not_permitted"));
          return;
        }
        const decoded = decodeCommand(frame.name, frame.args);
        if (!decoded.ok) {
          this.#result(frame.commandId, decoded.error);
          return;
        }
        const result = await hooks.command(actor, frame.commandId, decoded.command);
        if (await this.#session?.valid()) this.send(result);
        return;
      }
      default:
        this.fail("not_permitted");
    }
  }

  async #helper(frame: Exclude<Lane, { type: "lane.hello" }>, actor: Helper): Promise<void> {
    if ("connEpoch" in frame && frame.connEpoch !== this.#laneEpoch) {
      this.fail("stale_epoch");
      return;
    }
    if (frame.type === "lane.tt") {
      const registration = actor.registration;
      const error =
        frame.taskId !== registration.taskId || frame.attemptId !== registration.attemptId
          ? "lane_mismatch"
          : frame.generation !== registration.generation
            ? "stale_generation"
            : undefined;
      const decoded = decodeTtCall(frame.op, frame.args);
      if (error || !decoded.ok) {
        const code = error ?? (!decoded.ok ? decoded.error.code : "not_permitted");
        this.#reject(code);
        this.send({ type: "lane.ttReply", callId: frame.callId, ok: false, error: errorFrom(code, code) });
        return;
      }
      this.#calls.start(actor, { ...frame, args: decoded.call.args });
      return;
    }
    await this.#options.auth.helperConnections.ordered(
      actor.registration.laneId,
      async () => {
        if (!actor.connection.current()) return;
        const response = await this.#options.hooks.lane(actor, frame, this.#abort.signal);
        if (response && (await this.#session?.valid())) this.send(response);
      },
      this.#abort.signal,
    );
  }
}
