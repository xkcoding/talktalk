// The lane's `tt.sock` server (design D6, spec "Lane tt socket", "tt carries no owner capability",
// INV-DISPATCH-009). The socket path is the capability: only this lane's profile may connect.
// One `tt.call` per connection (a second line closes it). Host memory is bounded: at most 64 calls
// wait unanswered (a new one evicts the oldest nobody waits for, else it is answered `unavailable`),
// an unanswered call expires after its bound, and a connection that sends no call within 10 s is
// closed. The lane host rejects locally, and journals the refusal for the
// core's audit, every op outside report/ask/artifact.add (owner commands included), a call for
// another attempt or generation, and an artifact outside the worktree; it forwards the rest to
// the core once per client call id and answers every waiting caller with the same reply.
import { createHash } from "node:crypto";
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
  /** Diagnostics: a waiting caller hung up before its reply (e.g. `tt ask` timed out). */
  readonly onHangUp?: (callId: CallId) => void;
}

type WireError = Infer<typeof ErrorSchema>;
type Reply = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: WireError };
type Call = Infer<typeof TtCall>;
type Refusal = { readonly ok: false; readonly reason: string; readonly error: ProtocolError };
const refuse = (reason: string, error: ProtocolError): Refusal => ({ ok: false, reason, error });

interface Snapshot {
  /** `<artifactDir>/<sha256>`: written by the lane host, unreachable from the lane. */
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
}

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
export const MAX_PENDING_CALLS = 64;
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
  #accept(frames: SocketFrames): void {
    let used = false;
    const deadline = this.#host.options.scheduler.after(CALL_LINE_MS, () => frames.close());
    frames.onClose(deadline);
    frames.onLine((line) => {
      if (used) return frames.close();
      used = true;
      deadline();
      void this.#call(frames, line);
    });
  }

  get #unanswered(): number {
    let count = 0;
    for (const pending of this.#calls.values()) if (pending.reply === undefined) count += 1;
    return count;
  }

  async #call(frames: SocketFrames, line: string): Promise<void> {
    const parsed = parseFrame(TtCall, line);
    if (!parsed.ok) return frames.close();
    const received = parsed.frame;
    const checked = this.#check(received);
    const redacted = checked.ok ? this.#redactArgs(received) : checked;
    const refusal = redacted.ok ? this.#attachSnapshot(received, redacted.call) : redacted;
    if (!refusal.ok) {
      answer(frames, received.callId, { ok: false, error: refusal.error });
      // An op outside the allowlist is never echoed: it is lane-supplied text (it may be a secret).
      const op = ttOpAllowed(received.op) ? received.op : "(not permitted)";
      await this.#host.record({
        dir: "meta",
        event: "tt.refused",
        detail: { callId: received.callId, op, generation: received.generation, reason: refusal.reason },
      });
      return;
    }
    const call = refusal.call;
    const known = this.#calls.get(call.callId);
    if (known?.reply !== undefined) return answer(frames, call.callId, known.reply);
    if (known !== undefined) {
      known.waiters.add(frames);
      frames.onClose(() => this.#hangUp(known, frames));
      return;
    }
    if (!this.#makeRoom())
      return answer(frames, call.callId, {
        ok: false,
        error: errorFrom("unavailable", "too many tt calls are waiting; retry later"),
      });
    const pending: Pending = { call, waiters: new Set([frames]) };
    frames.onClose(() => this.#hangUp(pending, frames));
    this.#calls.set(call.callId, pending);
    pending.expire = this.#host.options.scheduler.after(expiryOf(call), () => this.#expire(pending));
    this.#forget();
    this.#forward(call);
  }

  /** A caller hung up; the call stays (a late reply is kept for a repeat) until evicted or expired. */
  #hangUp(pending: Pending, frames: SocketFrames): void {
    if (pending.waiters.delete(frames) && pending.reply === undefined) this.#options.onHangUp?.(pending.call.callId);
  }

  /** Room for one more unanswered call: evicts the oldest one nobody waits for; false when none. */
  #makeRoom(): boolean {
    if (this.#unanswered < MAX_PENDING_CALLS) return true;
    for (const [callId, pending] of this.#calls)
      if (pending.reply === undefined && pending.waiters.size === 0) {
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

  /**
   * An immutable identity for the artifact (consumer contract, design D6): open the worktree path
   * without following a final symlink, require a regular file with one link within the size cap,
   * require that the opened file is the one the path resolves to inside the worktree (same dev and
   * inode), and copy its bytes, read through the open descriptor, to `<artifactDir>/<sha256>`. A
   * swap of the path after this point changes nothing the core will read.
   */
  #snapshot(relative: string): { readonly ok: true; readonly snapshot: Snapshot } | Refusal {
    const candidate = path.join(this.#options.worktree, relative);
    const max = this.#options.maxArtifactBytes ?? MAX_ARTIFACT_BYTES;
    let fd: number;
    try {
      fd = fs.openSync(candidate, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    } catch {
      return outsideWorktree(); // missing, or a symlink (never followed)
    }
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile()) return artifactRefusal("not_regular_file", "is not a regular file");
      if (opened.nlink !== 1) return artifactRefusal("not_single_link", "has more than one hard link");
      if (opened.size > max) return artifactRefusal("too_large", `is larger than ${max} bytes`);
      let real: string;
      try {
        real = fs.realpathSync(candidate);
      } catch {
        return outsideWorktree();
      }
      const resolved = fs.statSync(real);
      if (!real.startsWith(`${this.#options.worktree}/`) || resolved.dev !== opened.dev || resolved.ino !== opened.ino)
        return outsideWorktree();
      const bytes = Buffer.alloc(max + 1);
      let length = 0;
      for (let read = -1; read !== 0 && length <= max; length += read)
        read = fs.readSync(fd, bytes, length, max + 1 - length, length);
      if (length > max) return artifactRefusal("too_large", `is larger than ${max} bytes`);
      const content = bytes.subarray(0, length);
      const sha256 = createHash("sha256").update(content).digest("hex");
      const file = path.join(this.#options.artifactDir, sha256);
      fs.mkdirSync(this.#options.artifactDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${file}.tmp`, content, { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      return { ok: true, snapshot: { file, sha256, bytes: length } };
    } finally {
      fs.closeSync(fd);
    }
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
