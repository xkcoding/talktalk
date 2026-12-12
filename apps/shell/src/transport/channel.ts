import {
  CoreFrame,
  ERROR_CODES,
  errorFrom,
  newId,
  type CommandArgs,
  type CommandName,
  type ErrorCode,
  type IdSource,
  type ProtocolError,
  type SubscriptionId,
  type Topic,
} from "@talktalk/protocol";
import { Channel, invoke } from "@tauri-apps/api/core";

import { createCommandClient, type CommandOutcome } from "./command-client.ts";
import {
  initialConnectionState,
  isConnectionStale,
  reduceConnection,
  shouldSendTraffic,
  type CoreConnectionState,
} from "./connection.ts";
import { initialTopicState, markReconnectPending, reduceTopicFrame, type TopicState } from "./reducer.ts";

type DownstreamBridgeEvent =
  | {
      readonly kind: "state";
      readonly state: "connected" | "reconnecting" | "disconnected";
      readonly reason?: string;
      readonly cause?: string;
    }
  | {
      readonly kind: "frame";
      readonly frame: unknown;
    };

interface ShellClock {
  nowMs(): number;
  now(): string;
}

const KNOWN_ERROR_CODES = new Set<string>(ERROR_CODES);

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && KNOWN_ERROR_CODES.has(value);
}

function decodeBridgeError(raw: unknown): { readonly error: ProtocolError; readonly retryable: boolean } {
  if (typeof raw === "object" && raw !== null) {
    const code = Reflect.get(raw, "code");
    const msg = Reflect.get(raw, "message");
    const retryable = Reflect.get(raw, "retryable") === true;
    const message = typeof msg === "string" && msg.length > 0 ? msg : "IPC command rejected";
    const resolvedCode: ErrorCode = isErrorCode(code) ? code : "internal";
    return { error: errorFrom(resolvedCode, message), retryable };
  }
  const message = typeof raw === "string" && raw.length > 0 ? raw : "IPC command rejected";
  return { error: errorFrom("internal", message), retryable: false };
}

interface ShellSubscription {
  readonly id: SubscriptionId;
  readonly topics: readonly Topic[];
  getState(): TopicState;
  getError(): ProtocolError | null;
  subscribe(listener: () => void): () => void;
  unsubscribe(): void;
}

export interface ShellChannelClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  getConnection(): CoreConnectionState;
  isStale(): boolean;
  onConnection(listener: (state: CoreConnectionState) => void): () => void;
  subscribeTopics(topics: readonly Topic[]): ShellSubscription;
  sendCommand<N extends CommandName>(
    name: N,
    args: CommandArgs<N>,
    options?: { readonly controlKey?: string },
  ): Promise<CommandOutcome>;
  /** One-shot send for secrets (`CommandClient.issueOnce`). */
  sendCommandOnce<N extends CommandName>(
    name: N,
    args: CommandArgs<N>,
    options?: { readonly controlKey?: string },
  ): Promise<CommandOutcome>;
  isControlBusy(controlKey: string): boolean;
}

interface SubRecord {
  readonly id: SubscriptionId;
  readonly topics: readonly Topic[];
  state: TopicState;
  rejected: boolean;
  error: ProtocolError | null;
  readonly listeners: Set<() => void>;
}

export interface ShellChannelOptions {
  readonly clock: ShellClock;
  readonly ids: IdSource;
  readonly onTransportError?: (error: ProtocolError) => void;
}

export function createShellChannelClient(options: ShellChannelOptions): ShellChannelClient {
  const { clock, ids, onTransportError } = options;
  let connection = initialConnectionState(clock.nowMs(), clock.now());
  const connectionListeners = new Set<(state: CoreConnectionState) => void>();
  const subscriptions = new Map<SubscriptionId, SubRecord>();

  const commandClient = createCommandClient({
    ids,
    clock,
    sender: {
      sendCommand(frame) {
        if (!shouldSendTraffic(connection)) return;
        // The failure path keeps only the id, not the frame (its args may carry a secret).
        const { commandId } = frame;
        void invoke("channel_command", { frame }).catch((rawErr: unknown) => {
          const { error, retryable } = decodeBridgeError(rawErr);
          if (!retryable) {
            commandClient.rejectCommand(commandId, error);
          }
        });
      },
    },
  });

  function setConnection(next: CoreConnectionState): void {
    if (next === connection) return;
    const wasConnected = connection.status === "core.connected";
    connection = next;
    if (wasConnected && next.status !== "core.connected") {
      commandClient.onDisconnected();
      for (const sub of subscriptions.values()) {
        sub.state = markReconnectPending(sub.state);
        for (const listener of sub.listeners) listener();
      }
    }
    for (const listener of connectionListeners) listener(connection);
  }

  function sendSubscribeFrame(sub: SubRecord): void {
    if (sub.rejected || !shouldSendTraffic(connection)) return;
    void invoke("channel_subscribe", {
      frame: {
        type: "subscribe",
        subscriptionId: sub.id,
        topics: [...sub.topics],
      },
    }).catch((rawErr: unknown) => {
      const { error, retryable } = decodeBridgeError(rawErr);
      if (!retryable) {
        sub.rejected = true;
        sub.error = error;
        onTransportError?.(error);
        for (const listener of sub.listeners) listener();
        maybeMarkSnapshotsApplied();
      }
    });
  }

  // A subscription waits for a replacement snapshot until one lands. A rejected subscription gets
  // none; if it still holds rows from an earlier snapshot (asOf set) they stay stale until it is
  // released, so its subject never reads as fresh. A rejection with nothing cached shows no rows.
  function awaitsSnapshot(sub: SubRecord): boolean {
    if (sub.state.hasSnapshot) return false;
    return !sub.rejected || sub.state.asOf !== null;
  }

  function hasPendingSnapshots(): boolean {
    for (const sub of subscriptions.values()) {
      if (awaitsSnapshot(sub)) return true;
    }
    return false;
  }

  function maybeMarkSnapshotsApplied(): void {
    if (!connection.awaitingSnapshots || hasPendingSnapshots()) return;
    setConnection(
      reduceConnection(connection, {
        type: "snapshots_applied",
        nowMs: clock.nowMs(),
        nowIso: clock.now(),
      }),
    );
  }

  function handleDownstream(event: DownstreamBridgeEvent): void {
    if (event.kind === "state") {
      setConnection(
        reduceConnection(connection, {
          type: "bridge_state",
          state: event.state,
          ...(event.state === "connected" ? { pendingSnapshots: hasPendingSnapshots() } : {}),
          ...(event.reason !== undefined ? { reason: event.reason } : {}),
          ...(event.cause !== undefined ? { cause: event.cause } : {}),
          nowMs: clock.nowMs(),
          nowIso: clock.now(),
        }),
      );
      return;
    }

    const decoded = CoreFrame.decode(event.frame);
    if (!decoded.ok) return;
    const frame = decoded.value;

    if (frame.type === "welcome") {
      for (const sub of subscriptions.values()) {
        sub.state = markReconnectPending(sub.state);
      }
      const next = reduceConnection(connection, {
        type: "welcome",
        protocolVersion: frame.protocolVersion,
        pendingSnapshots: hasPendingSnapshots(),
        nowMs: clock.nowMs(),
        nowIso: clock.now(),
      });
      setConnection(next);
      if (shouldSendTraffic(next)) {
        for (const sub of subscriptions.values()) {
          sendSubscribeFrame(sub);
        }
        commandClient.onConnected(frame.protocolVersion.major);
      } else {
        commandClient.onConnected(frame.protocolVersion.major);
      }
      return;
    }

    if (frame.type === "snapshot" || frame.type === "changed") {
      const sub = subscriptions.get(frame.subscriptionId);
      if (sub === undefined) return;
      const result = reduceTopicFrame(sub.state, frame);
      sub.state = result.state;
      if (result.action === "resubscribe") {
        sendSubscribeFrame(sub);
      }
      if (result.action !== "ignored") {
        for (const listener of sub.listeners) listener();
      }
      if (frame.type === "snapshot" && result.action === "applied") {
        maybeMarkSnapshotsApplied();
      }
      return;
    }

    if (frame.type === "result") {
      commandClient.handleResult(frame);
      return;
    }

    if (frame.type === "error" && frame.error.code === "protocol_mismatch") {
      setConnection(
        reduceConnection(connection, {
          type: "bridge_state",
          state: "disconnected",
          reason: "version_mismatch",
          cause: "protocol_mismatch",
          nowMs: clock.nowMs(),
          nowIso: clock.now(),
        }),
      );
    }
  }

  return {
    async connect() {
      const channel = new Channel<DownstreamBridgeEvent>(handleDownstream);
      await invoke("channel_connect", { onEvent: channel });
    },
    async close() {
      await invoke("channel_close");
    },
    getConnection() {
      return connection;
    },
    isStale() {
      return isConnectionStale(connection);
    },
    onConnection(listener) {
      connectionListeners.add(listener);
      return () => {
        connectionListeners.delete(listener);
      };
    },
    subscribeTopics(topics) {
      const id = newId("sub", ids);
      const sub: SubRecord = {
        id,
        topics: [...topics],
        state: initialTopicState(),
        rejected: false,
        error: null,
        listeners: new Set(),
      };
      subscriptions.set(id, sub);
      if (shouldSendTraffic(connection)) sendSubscribeFrame(sub);
      return {
        id,
        topics: sub.topics,
        getState() {
          return sub.state;
        },
        getError() {
          return sub.error;
        },
        subscribe(listener) {
          sub.listeners.add(listener);
          return () => {
            sub.listeners.delete(listener);
          };
        },
        unsubscribe() {
          if (!subscriptions.delete(id)) return;
          if (shouldSendTraffic(connection)) {
            void invoke("channel_subscribe", {
              frame: { type: "unsubscribe", subscriptionId: id },
            }).catch(() => undefined);
          }
          maybeMarkSnapshotsApplied();
        },
      };
    },
    sendCommand(name, args, cmdOptions) {
      return commandClient.issue(name, args, cmdOptions);
    },
    sendCommandOnce(name, args, cmdOptions) {
      return commandClient.issueOnce(name, args, cmdOptions);
    },
    isControlBusy(controlKey) {
      return commandClient.isControlBusy(controlKey);
    },
  };
}
