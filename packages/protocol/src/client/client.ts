// The client transport library (design.md D10, spec "Client transport library"): connection,
// reconnect with backoff, resubscribe with a fresh snapshot, same-commandId resend, duplicate-change
// drop and the `core.*` connection state. Platform-free: every effect goes through the ports.
import { errorFrom, normalizeError, type ProtocolError } from "../errors.ts";
import { encodeFrame, parseFrame } from "../framing.ts";
import { transition } from "../guard.ts";
import { newId, type CommandId, type IdSource, type SubscriptionId } from "../ids.ts";
import { COMMANDS, type CommandArgs, type CommandName } from "../owner/commands.ts";
import { CoreFrame, type CLIENT_KINDS } from "../owner/messages.ts";
import type { Row } from "../owner/rows.ts";
import type { Topic } from "../owner/topics.ts";
import { PROTOCOL_VERSION, isCompatible } from "../version.ts";
import { HEARTBEAT, RECONNECT, backoffDelay } from "./backoff.ts";
import type { Auth, Cancel, Clock, CloseReason, FramePort, Scheduler } from "./ports.ts";
import { SubscriptionStore } from "./store.ts";

export type ConnectionStateId = "connected" | "reconnecting" | "disconnected";
export interface ConnectionState {
  readonly state: ConnectionStateId;
  /** `version_mismatch` when the core speaks another protocol major; no automatic attempts follow. */
  readonly reason?: "version_mismatch";
  /** When data last stopped being live (null while connected). */
  readonly staleSince: string | null;
}

export type CommandResult =
  | { readonly ok: true; readonly value: unknown; readonly duplicate: boolean }
  | { readonly ok: false; readonly error: ProtocolError };

export interface Subscription {
  readonly id: SubscriptionId;
  readonly topics: readonly Topic[];
  readonly rows: ReadonlyMap<string, Row>;
  readonly asOf: string | null;
  readonly seq: number;
  /** A non-fatal error the core reported for this subscription (e.g. an unknown topic). */
  readonly error: ProtocolError | null;
  onChange(callback: () => void): Cancel;
  unsubscribe(): void;
}

export interface CoreClient {
  readonly connection: ConnectionState;
  onConnection(callback: (state: ConnectionState) => void): Cancel;
  subscribe(topics: readonly Topic[]): Subscription;
  send<N extends CommandName>(name: N, args: CommandArgs<N>): Promise<CommandResult>;
  close(): void;
}

export interface CoreClientOptions {
  readonly port: FramePort;
  readonly auth: Auth;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly ids: IdSource;
  readonly client: { readonly kind: (typeof CLIENT_KINDS)[number]; readonly version: string };
  readonly mode?: "full" | "notify-only";
}

type Phase = "idle" | "opening" | "handshaking" | "open" | "stopped";
interface SubState {
  readonly id: SubscriptionId;
  readonly topics: readonly Topic[];
  readonly store: SubscriptionStore;
  error: ProtocolError | null;
  readonly listeners: Set<() => void>;
}
interface Pending {
  readonly commandId: CommandId;
  readonly name: CommandName;
  readonly args: unknown;
  readonly resolve: (result: CommandResult) => void;
}

export function createCoreClient(options: CoreClientOptions): CoreClient {
  const { port, auth, clock, scheduler, ids } = options;
  let phase: Phase = "idle";
  let connection: ConnectionState = { state: "reconnecting", staleSince: clock.now() };
  let failures = 0;
  let nonce = 0;
  let timers: Cancel[] = [];
  const connectionListeners = new Set<(state: ConnectionState) => void>();
  const subscriptions = new Map<SubscriptionId, SubState>();
  const pending = new Map<CommandId, Pending>();

  const write = (frame: unknown) => port.send(encodeFrame(frame));
  const clearTimers = () => {
    for (const cancel of timers) cancel();
    timers = [];
  };
  const later = (ms: number, callback: () => void) => timers.push(scheduler.after(ms, callback));

  function setConnection(state: ConnectionStateId, reason?: "version_mismatch"): void {
    if (state === connection.state && reason === connection.reason) return;
    if (state !== connection.state && !transition("core", "client", connection.state, state).ok) return;
    const staleSince = state === "connected" ? null : (connection.staleSince ?? clock.now());
    connection = reason === undefined ? { state, staleSince } : { state, reason, staleSince };
    for (const listener of connectionListeners) listener(connection);
  }

  function attempt(): void {
    if (phase === "stopped") return;
    phase = "opening";
    port.open().then(onConnected, () => undefined /* the reason arrives through onClose */);
  }

  function onConnected(): void {
    if (phase !== "opening") return;
    phase = "handshaking";
    const token = auth.kind === "token" ? auth.token() : null;
    write({
      type: "hello",
      client: options.client,
      mode: options.mode ?? "full",
      protocolVersion: PROTOCOL_VERSION,
      token,
    });
    armHeartbeat();
  }

  function armHeartbeat(): void {
    clearTimers();
    later(HEARTBEAT.idleMs, () => {
      nonce += 1;
      // Arm the timeout first: a port may deliver the pong while `send` is still running.
      later(HEARTBEAT.pongTimeoutMs, () => drop("error"));
      write({ type: "ping", nonce });
    });
  }

  /** The connection is gone (closed by the port, or by the client after a protocol violation). */
  function lost(reason: CloseReason, wasOpen = phase === "open"): void {
    clearTimers();
    phase = "idle";
    if (wasOpen) {
      failures = 0;
      setConnection("reconnecting");
    } else {
      failures += 1;
      if (reason === "no_listener" || failures >= RECONNECT.failuresUntilDisconnected) setConnection("disconnected");
    }
    const delay = connection.state === "disconnected" ? RECONNECT.capMs : backoffDelay(wasOpen ? 0 : failures);
    later(delay, attempt);
  }

  /** Close the port ourselves (protocol violation, heartbeat timeout) and reconnect. */
  function drop(reason: CloseReason): void {
    const wasOpen = phase === "open";
    phase = "idle"; // a close event the port might still emit is ignored
    port.close();
    lost(reason, wasOpen);
  }

  function onOpen(): void {
    phase = "open";
    failures = 0;
    setConnection("connected");
    for (const sub of subscriptions.values()) {
      sub.store.reset();
      write({ type: "subscribe", subscriptionId: sub.id, topics: sub.topics });
    }
    for (const command of pending.values()) {
      write({ type: "command", commandId: command.commandId, name: command.name, args: command.args });
    }
  }

  function notify(sub: SubState): void {
    for (const listener of sub.listeners) listener();
  }

  function onFrame(line: string): void {
    if (phase !== "handshaking" && phase !== "open") return;
    const parsed = parseFrame(CoreFrame, line);
    if (!parsed.ok) {
      if (parsed.error.code !== "unknown_message_type") drop("error");
      return;
    }
    armHeartbeat();
    const frame = parsed.frame;
    switch (frame.type) {
      case "welcome":
        if (!isCompatible(frame.protocolVersion)) stop("version_mismatch");
        else if (phase === "handshaking") onOpen();
        return;
      case "error":
        if (frame.error.code === "protocol_mismatch") return stop("version_mismatch");
        if (frame.fatal) return drop("closed");
        if (frame.ref?.subscriptionId !== undefined) {
          const sub = subscriptions.get(frame.ref.subscriptionId);
          if (sub !== undefined) {
            sub.error = normalizeError(frame.error);
            notify(sub);
          }
        }
        return;
      case "snapshot":
      case "changed": {
        const sub = subscriptions.get(frame.subscriptionId);
        if (sub === undefined) return;
        const outcome = frame.type === "snapshot" ? sub.store.applySnapshot(frame) : sub.store.applyChanged(frame);
        if (outcome === "violation") return drop("error");
        if (outcome === "applied") notify(sub);
        return;
      }
      case "result":
        return settle(frame.commandId, frame);
      case "pong":
        return;
    }
  }

  function settle(commandId: CommandId, frame: Extract<CoreFrameValue, { type: "result" }>): void {
    const command = pending.get(commandId);
    if (command === undefined) return;
    if (!frame.ok || frame.receipt === undefined) {
      pending.delete(commandId);
      command.resolve({
        ok: false,
        error: frame.error === undefined ? errorFrom("internal", "result without error") : normalizeError(frame.error),
      });
      return;
    }
    const value = COMMANDS[command.name].value.decode(frame.value ?? {});
    if (!value.ok) return drop("error");
    pending.delete(commandId);
    command.resolve({ ok: true, value: value.value, duplicate: frame.receipt.duplicate });
  }

  function stop(reason: "version_mismatch"): void {
    clearTimers();
    phase = "stopped";
    port.close();
    setConnection("disconnected", reason);
  }

  port.onFrame(onFrame);
  port.onClose((reason) => {
    if (phase === "opening" || phase === "handshaking" || phase === "open") lost(reason);
  });
  attempt();

  return {
    get connection() {
      return connection;
    },
    onConnection(callback) {
      connectionListeners.add(callback);
      return () => connectionListeners.delete(callback);
    },
    subscribe(topics) {
      const sub: SubState = {
        id: newId("sub", ids),
        topics: [...topics],
        store: new SubscriptionStore(),
        error: null,
        listeners: new Set(),
      };
      subscriptions.set(sub.id, sub);
      if (phase === "open") write({ type: "subscribe", subscriptionId: sub.id, topics: sub.topics });
      return {
        id: sub.id,
        topics: sub.topics,
        get rows() {
          return sub.store.rows;
        },
        get asOf() {
          return sub.store.asOf;
        },
        get seq() {
          return sub.store.seq;
        },
        get error() {
          return sub.error;
        },
        onChange(callback) {
          sub.listeners.add(callback);
          return () => sub.listeners.delete(callback);
        },
        unsubscribe() {
          if (!subscriptions.delete(sub.id)) return;
          if (phase === "open") write({ type: "unsubscribe", subscriptionId: sub.id });
        },
      };
    },
    send(name, args) {
      return new Promise<CommandResult>((resolve) => {
        if (phase === "stopped") return resolve({ ok: false, error: errorFrom("unavailable", "client closed") });
        const commandId = newId("cmd", ids);
        pending.set(commandId, { commandId, name, args, resolve });
        if (phase === "open") write({ type: "command", commandId, name, args });
      });
    },
    close() {
      clearTimers();
      phase = "stopped";
      port.close();
      for (const command of pending.values())
        command.resolve({ ok: false, error: errorFrom("unavailable", "client closed") });
      pending.clear();
    },
  };
}

type CoreFrameValue = Extract<ReturnType<typeof CoreFrame.decode>, { ok: true }>["value"];
