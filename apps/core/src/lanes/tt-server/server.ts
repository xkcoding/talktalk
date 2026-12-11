// The lane's `tt.sock` server (design D6, spec "Lane tt socket", "tt carries no owner capability",
// INV-DISPATCH-009). The socket path is the capability: only this lane's profile may connect.
// One `tt.call` per connection. The lane host rejects locally, and journals the refusal for the
// core's audit, every op outside report/ask/artifact.add (owner commands included), a call for
// another attempt or generation, and an artifact outside the worktree; it forwards the rest to
// the core once per client call id and answers every waiting caller with the same reply.
import fs from "node:fs";
import path from "node:path";

import {
  decodeTtCall,
  ErrorSchema,
  errorFrom,
  FRAME_LIMITS,
  parseFrame,
  TtCall,
  type AttemptId,
  type CallId,
  type Infer,
  type ProtocolError,
  type TaskId,
} from "@talktalk/protocol";

import { frameHandlers, type SocketFrames } from "../frames.ts";
import type { LaneHost } from "../host/lane-host.ts";

export interface TtServerOptions {
  /** `<laneRuntime>/<laneId>/tt.sock`. */
  readonly socketPath: string;
  readonly taskId: TaskId;
  readonly attemptId: AttemptId;
  readonly generation: number;
  /** The lane's worktree (a real path): artifacts must resolve inside it. */
  readonly worktree: string;
  /** Diagnostics: a waiting caller hung up before its reply (e.g. `tt ask` timed out). */
  readonly onHangUp?: (callId: CallId) => void;
}

type WireError = Infer<typeof ErrorSchema>;
type Reply = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: WireError };
type Call = Infer<typeof TtCall>;

interface Pending {
  readonly call: Call;
  readonly waiters: Set<SocketFrames>;
  reply?: Reply;
}

/** Replies kept for repeated calls with the same client call id. */
const REMEMBERED = 256;

export class TtServer {
  readonly #host: LaneHost;
  readonly #options: TtServerOptions;
  readonly #calls = new Map<CallId, Pending>();
  readonly #listener: ReturnType<typeof Bun.listen<SocketFrames>>;
  #closed = false;

  /**
   * Socket files are removed with Bun's file API: node's realpath fails on sockets (EOPNOTSUPP),
   * which the test isolation's fs guard would hit. The 0700 runtime dir protects the socket.
   */
  static async start(host: LaneHost, options: TtServerOptions): Promise<TtServer> {
    fs.mkdirSync(path.dirname(options.socketPath), { recursive: true, mode: 0o700 });
    await Bun.file(options.socketPath)
      .delete()
      .catch(() => undefined);
    return new TtServer(host, options);
  }

  private constructor(host: LaneHost, options: TtServerOptions) {
    this.#host = host;
    this.#options = options;
    this.#listener = Bun.listen<SocketFrames>({
      unix: options.socketPath,
      socket: frameHandlers(FRAME_LIMITS.tt, (frames) => frames.onLine((line) => void this.#call(frames, line))),
    });
    host.on("lane.ttReply", (frame) =>
      this.#reply(
        frame.callId,
        frame.ok
          ? { ok: true, value: frame.value }
          : { ok: false, error: frame.error ?? errorFrom("internal", "no error") },
      ),
    );
    host.on("lane.closeTt", () => void this.close());
    host.onWelcome(() => {
      for (const pending of this.#calls.values()) if (pending.reply === undefined) this.#forward(pending.call);
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Resolves once the socket file is gone after `close()`. */
  closing: Promise<void> = Promise.resolve();

  /** The attempt is terminal: remove the socket and answer every waiting call `lane_closed`. */
  close(): Promise<void> {
    if (this.#closed) return this.closing;
    this.#closed = true;
    this.#listener.stop(true);
    this.closing = Bun.file(this.#options.socketPath)
      .delete()
      .catch(() => undefined);
    for (const pending of this.#calls.values())
      for (const waiter of pending.waiters)
        answer(waiter, pending.call.callId, { ok: false, error: errorFrom("lane_closed", "the attempt ended") });
    return this.closing;
  }

  async #call(frames: SocketFrames, line: string): Promise<void> {
    const parsed = parseFrame(TtCall, line);
    if (!parsed.ok) return frames.close();
    const call = parsed.frame;
    const refusal = this.#check(call);
    if (refusal !== undefined) {
      answer(frames, call.callId, { ok: false, error: refusal.error });
      await this.#host.record({
        dir: "meta",
        event: "tt.refused",
        detail: { callId: call.callId, op: call.op.slice(0, 64), generation: call.generation, reason: refusal.reason },
      });
      return;
    }
    const known = this.#calls.get(call.callId);
    if (known?.reply !== undefined) return answer(frames, call.callId, known.reply);
    if (known !== undefined) {
      known.waiters.add(frames);
      frames.onClose(() => this.#hangUp(known, frames));
      return;
    }
    const pending: Pending = { call, waiters: new Set([frames]) };
    frames.onClose(() => this.#hangUp(pending, frames));
    this.#calls.set(call.callId, pending);
    this.#forget();
    this.#forward(call);
  }

  #hangUp(pending: Pending, frames: SocketFrames): void {
    if (pending.waiters.delete(frames) && pending.reply === undefined) this.#options.onHangUp?.(pending.call.callId);
  }

  #check(call: Call): { readonly reason: string; readonly error: ProtocolError } | undefined {
    if (this.#closed) return { reason: "lane_closed", error: errorFrom("lane_closed", "the attempt ended") };
    const decoded = decodeTtCall(call.op, call.args);
    if (!decoded.ok) return { reason: decoded.error.code, error: decoded.error };
    if (call.taskId !== this.#options.taskId || call.attemptId !== this.#options.attemptId)
      return { reason: "foreign_attempt", error: errorFrom("lane_mismatch", "the call names another task or attempt") };
    if (call.generation !== this.#options.generation)
      return {
        reason: "stale_generation",
        error: errorFrom("stale_generation", `generation ${call.generation} is not current`),
      };
    if (decoded.call.op === "artifact.add" && !this.#insideWorktree(decoded.call.args.path))
      return {
        reason: "path_outside_worktree",
        error: errorFrom("invalid_args", "artifact.add: path resolves outside the worktree", {
          details: { field: "path", reason: "path_outside_worktree" },
        }),
      };
    return undefined;
  }

  #insideWorktree(relative: string): boolean {
    let real: string;
    try {
      real = fs.realpathSync(path.join(this.#options.worktree, relative));
    } catch {
      return false;
    }
    return real.startsWith(`${this.#options.worktree}/`);
  }

  #forward(call: Call): void {
    const { callId, taskId, attemptId, generation, op, args } = call;
    this.#host.sendToCore({ type: "lane.tt", callId, taskId, attemptId, generation, op, args });
  }

  #reply(callId: CallId, reply: Reply): void {
    const pending = this.#calls.get(callId);
    const waiters = pending === undefined ? [] : [...pending.waiters];
    if (pending !== undefined) {
      pending.reply = reply;
      pending.waiters.clear();
    }
    for (const waiter of waiters) answer(waiter, callId, reply);
    if (pending?.call.op === "ask")
      this.#host.sendToCore({ type: "lane.ttDelivery", callId, delivered: waiters.length > 0 });
    else if (pending === undefined) this.#host.sendToCore({ type: "lane.ttDelivery", callId, delivered: false });
  }

  #forget(): void {
    for (const [callId, pending] of this.#calls) {
      if (this.#calls.size <= REMEMBERED) return;
      if (pending.reply !== undefined) this.#calls.delete(callId);
    }
  }
}

function answer(frames: SocketFrames, callId: CallId, reply: Reply): void {
  frames.send({ type: "tt.reply", callId, ...reply });
  frames.close();
}
