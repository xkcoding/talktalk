// The lane's `tt.sock` server (design D6, spec "Lane tt socket", "tt carries no owner capability",
// INV-DISPATCH-009). The socket path is the capability: only this lane's profile may connect.
// One `tt.call` per connection (a second line closes it). Host memory is bounded: at most 128
// connections are open, at most 32 of them yet to send their call (a new connection closes the
// oldest such one, so idle connections can never keep a report from connecting; each still has
// its 10 s deadline), one call id holds at most 8
// waiting connections, at most 64 connections in all wait on asks (half the connection cap, so
// asks never hold the connections reports, artifacts and repeats need), at most 64 calls wait
// unanswered and at most 48 of them asks, so asks never starve reports (a new call evicts the oldest of its kind nobody waits for, else `unavailable`),
// an unanswered call expires after its bound, and a connection that sends no call within 10 s is
// closed. The lane host rejects locally, and journals the refusal for the
// core's audit, every op outside report/ask/artifact.add (owner commands included), a call for
// another attempt or generation, and an artifact outside the worktree; it forwards the rest to
// the core once per client call id and answers every waiting caller with the same reply.
import fs from "node:fs";
import path from "node:path";

import {
  type Cancel,
  decodeTtCall,
  ErrorSchema,
  errorFrom,
  FRAME_LIMITS,
  isPlainObject,
  parseFrame,
  TtCall,
  ttOpAllowed,
  type AttemptId,
  type CallId,
  type Infer,
  type ProtocolError,
  type TaskId,
} from "@talktalk/protocol";

import { frameHandlers, type SocketFrames } from "../frames.ts";
import type { LaneHost } from "../host/lane-host.ts";
import { snapshotArtifact, type Snapshot } from "./artifact.ts";

export interface TtServerOptions {
  /** `<laneRuntime>/<laneId>/tt.sock`. */
  readonly socketPath: string;
  readonly taskId: TaskId;
  readonly attemptId: AttemptId;
  readonly generation: number;
  /** The lane's worktree (a real path): artifacts must resolve inside it. */
  readonly worktree: string;
  /**
   * Where artifact snapshots are written (`<control dir>/lanes/<laneId>/artifacts`, denied to the
   * lane): the core reads an artifact from here by its sha256, never from the worktree.
   */
  readonly artifactDir: string;
  /** Largest artifact snapshotted (default 16 MiB); a larger one is refused. */
  readonly maxArtifactBytes?: number;
  /** Tests: see SnapshotOptions.onComponent. */
  readonly onArtifactComponent?: (depth: number) => void;
  /** Diagnostics: a waiting caller hung up before its reply (e.g. `tt ask` timed out). */
  readonly onHangUp?: (callId: CallId) => void;
}

type WireError = Infer<typeof ErrorSchema>;
type Reply = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: WireError };
type Call = Infer<typeof TtCall>;
type Refusal = { readonly ok: false; readonly reason: string; readonly error: ProtocolError };
const refuse = (reason: string, error: ProtocolError): Refusal => ({ ok: false, reason, error });
const busy = (): Reply => ({
  ok: false,
  error: errorFrom("unavailable", "too many tt calls are waiting; retry later"),
});

const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;

const outsideWorktree = (): Refusal =>
  refuse(
    "path_outside_worktree",
    errorFrom("invalid_args", "artifact.add: path resolves outside the worktree", {
      details: { field: "path", reason: "path_outside_worktree" },
    }),
  );
const artifactRefusal = (reason: string, what: string): Refusal =>
  refuse(reason, errorFrom("invalid_args", `artifact.add: the path ${what}`, { details: { field: "path" } }));

interface Pending {
  readonly call: Call;
  readonly waiters: Set<SocketFrames>;
  reply?: Reply;
  expire?: Cancel;
}

/** Replies kept for repeated calls with the same client call id. */
const REMEMBERED = 256;
/** Calls waiting for the core's reply at once; the next is answered `unavailable`. */
const MAX_PENDING_CALLS = 64;
/** Of those, asks (which may wait for the owner for hours); the rest stay free for reports. */
const MAX_PENDING_ASKS = 48;
/** Open tt.sock connections, including those that have not sent their call yet. */
const MAX_CONNECTIONS = 128;
/** Connections that have not sent their call line yet. */
const MAX_PRE_CALL = 32;
/** Connections waiting on one call id (repeats of a call share its reply). */
const MAX_WAITERS_PER_CALL = 8;
/** Connections waiting on asks, all call ids together: the other half stays free for the rest. */
const MAX_ASK_WAITERS = MAX_CONNECTIONS / 2;
/** A connection must send its one call within this bound. */
const CALL_LINE_MS = 10_000;
/** An unanswered report or artifact call is answered `unavailable` after this bound. */
const REPLY_BOUND_MS = 15 * 60_000;
/** An ask waits at most its own timeout, or this bound without one (the protocol maximum). */
const ASK_BOUND_MS = 86_400_000;

const expiryOf = (call: Call): number => {
  if (call.op !== "ask" || typeof call.args !== "object" || call.args === null) return REPLY_BOUND_MS;
  const timeout: unknown = Reflect.get(call.args, "timeoutMs");
  return Number.isSafeInteger(timeout) ? Math.min(Number(timeout), ASK_BOUND_MS) : ASK_BOUND_MS;
};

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
      socket: frameHandlers(FRAME_LIMITS.tt, (frames) => this.#accept(frames)),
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

  /** One call per connection, within CALL_LINE_MS; anything more closes the connection. */
  #connections = 0;

  /** Connections that have not sent their call yet, oldest first. */
  readonly #preCall = new Set<SocketFrames>();

  #accept(frames: SocketFrames): void {
    if (this.#preCall.size >= MAX_PRE_CALL) {
      const oldest = this.#preCall.values().next().value;
      if (oldest !== undefined) {
        this.#preCall.delete(oldest);
        oldest.close();
      }
    }
    if (this.#connections >= MAX_CONNECTIONS) return frames.close();
    this.#connections += 1;
    this.#preCall.add(frames);
    let used = false;
    const called = () => {
      if (used) return false;
      used = true;
      this.#preCall.delete(frames);
      return true;
    };
    frames.onClose(() => {
      this.#connections -= 1;
      called();
    });
    const deadline = this.#host.options.scheduler.after(CALL_LINE_MS, () => frames.close());
    frames.onClose(deadline);
    frames.onLine((line) => {
      if (!called()) return frames.close();
      deadline();
      void this.#call(frames, line);
    });
  }

  #unanswered(op?: string): number {
    let count = 0;
    for (const pending of this.#calls.values())
      if (pending.reply === undefined && (op === undefined || pending.call.op === op)) count += 1;
    return count;
  }

  /** Connections now waiting on unanswered asks. */
  #askWaiters(): number {
    let count = 0;
    for (const pending of this.#calls.values())
      if (pending.reply === undefined && pending.call.op === "ask") count += pending.waiters.size;
    return count;
  }

  async #call(frames: SocketFrames, line: string): Promise<void> {
    const parsed = parseFrame(TtCall, line);
    if (!parsed.ok) return frames.close();
    const received = parsed.frame;
    const checked = this.#check(received);
    const redacted = checked.ok ? this.#redactArgs(received) : checked;
    if (!redacted.ok) return this.#refuse(frames, received, redacted);
    // Admission (repeats, caps) comes before any side effect: only an admitted new call is
    // snapshotted, so a refused or repeated artifact call copies nothing.
    const known = this.#calls.get(received.callId);
    // A call id names one call: a repeat with another op is refused, and every cap is applied to
    // the stored call the repeat would join, never to what the repeat claims to be.
    if (known !== undefined && known.call.op !== received.op)
      return this.#refuse(
        frames,
        received,
        refuse("call_id_reused", errorFrom("conflict", "this call id was already used for another op")),
      );
    if (known?.reply !== undefined) return answer(frames, received.callId, known.reply);
    const op = known?.call.op ?? received.op;
    if (op === "ask" && this.#askWaiters() >= MAX_ASK_WAITERS) return answer(frames, received.callId, busy());
    if (known !== undefined) {
      if (known.waiters.size >= MAX_WAITERS_PER_CALL) return answer(frames, received.callId, busy());
      known.waiters.add(frames);
      frames.onClose(() => this.#hangUp(known, frames));
      return;
    }
    if (!this.#makeRoom(op)) return answer(frames, received.callId, busy());
    const ready = this.#attachSnapshot(received, redacted.call);
    if (!ready.ok) return this.#refuse(frames, received, ready);
    const call = ready.call;
    const pending: Pending = { call, waiters: new Set([frames]) };
    frames.onClose(() => this.#hangUp(pending, frames));
    this.#calls.set(call.callId, pending);
    pending.expire = this.#host.options.scheduler.after(expiryOf(call), () => this.#expire(pending));
    this.#forget();
    this.#forward(call);
  }

  /** Answers a refused call and journals the refusal for the core's audit (INV-DISPATCH-009). */
  async #refuse(frames: SocketFrames, received: Call, refusal: Refusal): Promise<void> {
    answer(frames, received.callId, { ok: false, error: refusal.error });
    // An op outside the allowlist is never echoed: it is lane-supplied text (it may be a secret).
    const op = ttOpAllowed(received.op) ? received.op : "(not permitted)";
    await this.#host.record({
      dir: "meta",
      event: "tt.refused",
      detail: { callId: received.callId, op, generation: received.generation, reason: refusal.reason },
    });
  }

  /** A caller hung up; the call stays (a late reply is kept for a repeat) until evicted or expired. */
  #hangUp(pending: Pending, frames: SocketFrames): void {
    if (pending.waiters.delete(frames) && pending.reply === undefined) this.#options.onHangUp?.(pending.call.callId);
  }

  /** Room for one more unanswered call: evicts the oldest one nobody waits for; false when none. */
  #makeRoom(op: string): boolean {
    if (op === "ask" && this.#unanswered("ask") >= MAX_PENDING_ASKS && !this.#evict("ask")) return false;
    return this.#unanswered() < MAX_PENDING_CALLS || this.#evict();
  }

  /** Forgets the oldest unanswered call (of `op`, if given) that nobody waits for any more. */
  #evict(op?: string): boolean {
    for (const [callId, pending] of this.#calls)
      if (pending.reply === undefined && pending.waiters.size === 0 && (op === undefined || pending.call.op === op)) {
        pending.expire?.();
        this.#calls.delete(callId);
        return true;
      }
    return false;
  }

  #expire(pending: Pending): void {
    if (pending.reply !== undefined || this.#calls.get(pending.call.callId) !== pending) return;
    this.#calls.delete(pending.call.callId);
    const error = errorFrom("unavailable", "no reply from the core in time; retry later");
    for (const waiter of pending.waiters) answer(waiter, pending.call.callId, { ok: false, error });
    pending.waiters.clear();
  }

  #check(call: Call): { readonly ok: true } | Refusal {
    if (this.#closed) return refuse("lane_closed", errorFrom("lane_closed", "the attempt ended"));
    if (!ttOpAllowed(call.op)) return refuse("not_permitted", errorFrom("not_permitted", "this op is not permitted"));
    const decoded = decodeTtCall(call.op, call.args);
    if (!decoded.ok) return refuse(decoded.error.code, decoded.error);
    if (call.taskId !== this.#options.taskId || call.attemptId !== this.#options.attemptId)
      return refuse("foreign_attempt", errorFrom("lane_mismatch", "the call names another task or attempt"));
    if (call.generation !== this.#options.generation)
      return refuse("stale_generation", errorFrom("stale_generation", `generation ${call.generation} is not current`));
    return { ok: true };
  }

  /** artifact.add: the call with a snapshot of the validated file attached (see #snapshot). */
  #attachSnapshot(received: Call, call: Call): { readonly ok: true; readonly call: Call } | Refusal {
    if (call.op !== "artifact.add" || !isPlainObject(received.args) || !isPlainObject(call.args))
      return { ok: true, call };
    const relative = received.args["path"];
    const snapshot = typeof relative === "string" ? this.#snapshot(relative) : outsideWorktree();
    return snapshot.ok
      ? { ok: true, call: { ...call, args: { ...call.args, snapshot: snapshot.snapshot } } }
      : snapshot;
  }

  /** artifact.add: a snapshot of the file the path names inside the worktree (tt-server/artifact.ts). */
  #snapshot(relative: string): { readonly ok: true; readonly snapshot: Snapshot } | Refusal {
    const result = snapshotArtifact(relative, {
      worktree: this.#options.worktree,
      artifactDir: this.#options.artifactDir,
      maxBytes: this.#options.maxArtifactBytes ?? MAX_ARTIFACT_BYTES,
      ...(this.#options.onArtifactComponent === undefined ? {} : { onComponent: this.#options.onArtifactComponent }),
    });
    if (result.ok) return result;
    if (result.reason === "path_outside_worktree") return outsideWorktree();
    const what = {
      not_regular_file: "is not a regular file",
      not_single_link: "has more than one hard link",
      too_large: "is larger than the artifact size cap",
    }[result.reason];
    return artifactRefusal(result.reason, what);
  }

  /** The call with every argument string redacted; refused when the redacted form no longer decodes. */
  #redactArgs(call: Call): { readonly ok: true; readonly call: Call } | Refusal {
    const args = this.#host.redactObject(isPlainObject(call.args) ? call.args : {});
    if (args !== undefined && decodeTtCall(call.op, args).ok) return { ok: true, call: { ...call, args } };
    return {
      ok: false,
      reason: "redaction_invalid",
      error: errorFrom("invalid_args", `${call.op}: arguments are not valid once credentials are redacted`),
    };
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
      pending.expire?.();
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
