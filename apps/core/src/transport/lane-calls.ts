import { errorFrom, type CoreToLaneFrame, type ErrorCode, type LaneHostFrame } from "@talktalk/protocol";

import type { Ports } from "../kernel/ports.ts";
import type { HelperConnections } from "./helper-fences.ts";
import type { HelperPrincipal, LaneHooks } from "./lane-port.ts";

type Call = Extract<LaneHostFrame, { type: "lane.tt" }>;
type Actor = HelperPrincipal;

interface PendingCall {
  active: boolean;
  finished: boolean;
  cancel(): void;
  release(): void;
  readonly controller: AbortController;
}

/** Long owner decisions run independently of ordered journal/write/exit delivery. */
export class LaneCalls {
  readonly #pending = new Map<string, PendingCall>();
  #closed = false;
  readonly #ports: Ports;
  readonly #connections: HelperConnections;
  readonly #hook: LaneHooks["lane"];
  readonly #send: (frame: CoreToLaneFrame) => void;
  readonly #valid: () => Promise<boolean>;
  constructor(
    ports: Ports,
    connections: HelperConnections,
    hook: LaneHooks["lane"],
    send: (frame: CoreToLaneFrame) => void,
    valid: () => Promise<boolean>,
  ) {
    this.#ports = ports;
    this.#connections = connections;
    this.#hook = hook;
    this.#send = send;
    this.#valid = valid;
  }

  start(actor: Actor, frame: Call): void {
    const refuse = (code: ErrorCode, message: string = code) =>
      this.#send({ type: "lane.ttReply", callId: frame.callId, ok: false, error: errorFrom(code, message) });
    const reservation = this.#connections.reserve(actor.registration.laneId, frame.callId);
    if (typeof reservation === "string") {
      refuse(reservation, reservation === "unavailable" ? "tt_inflight_limit" : reservation);
      return;
    }
    const args = frame.args;
    const timeout =
      args && typeof args === "object" && "timeoutMs" in args && typeof args.timeoutMs === "number"
        ? args.timeoutMs
        : 86_400_000;
    const pending: PendingCall = {
      active: true,
      finished: false,
      cancel: () => {},
      release: () => reservation.release(),
      controller: new AbortController(),
    };
    this.#pending.set(frame.callId, pending);
    pending.cancel = this.#ports.scheduler.after(timeout, () => {
      pending.active = false;
      pending.controller.abort();
      refuse("timeout");
      // Keep the slot until the hook settles: timing out must not permit unbounded dangling work.
    });
    const connection = { ...actor.connection, current: () => pending.active && actor.connection.current() };
    const run = () => this.#run({ ...actor, connection }, frame, pending);
    if (frame.op === "ask") void run();
    else
      void this.#connections.ordered(actor.registration.laneId, run, pending.controller.signal).then(
        () => this.#finish(frame.callId, pending),
        () => this.#finish(frame.callId, pending),
      );
  }

  async #run(actor: Actor, frame: Call, pending: PendingCall): Promise<void> {
    try {
      if (!actor.connection.current()) return;
      const reply = await this.#hook(actor, frame, pending.controller.signal);
      if (
        reply &&
        reply.type === "lane.ttReply" &&
        reply.callId === frame.callId &&
        (await this.#valid()) &&
        !this.#closed &&
        actor.connection.current()
      )
        this.#send(reply);
    } catch {
      if (!this.#closed && actor.connection.current())
        this.#send({ type: "lane.ttReply", callId: frame.callId, ok: false, error: errorFrom("internal", "internal") });
    } finally {
      this.#finish(frame.callId, pending);
    }
  }

  #finish(callId: string, pending: PendingCall): void {
    if (pending.finished) return;
    pending.finished = true;
    pending.active = false;
    pending.cancel();
    pending.release();
    this.#pending.delete(callId);
  }

  close(): void {
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      pending.active = false;
      pending.cancel();
      pending.controller.abort();
    }
  }
}
