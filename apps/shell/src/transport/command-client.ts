import {
  COMMANDS,
  PROTOCOL_VERSION,
  errorFrom,
  newId,
  normalizeError,
  type Clock,
  type CommandArgs,
  type CommandId,
  type CommandName,
  type IdSource,
  type Infer,
  type ProtocolError,
  type Result,
} from "@talktalk/protocol";

import { formatCommandError, type FormattedCommandError } from "./errors.ts";

type ResultMessage = Infer<typeof Result>;

export interface OutboundCommandFrame {
  readonly type: "command";
  readonly commandId: CommandId;
  readonly name: CommandName;
  readonly args: unknown;
}

interface CommandSender {
  sendCommand(frame: OutboundCommandFrame): void;
}

export type CommandOutcome<V = unknown> =
  | { readonly ok: true; readonly commandId: CommandId; readonly value: V; readonly duplicate: boolean }
  | {
      readonly ok: false;
      readonly commandId: CommandId;
      readonly error: ProtocolError;
      readonly display: FormattedCommandError;
      /** Set when a one-shot command lost its connection before the result: it may have landed. */
      readonly deliveryUnknown?: true;
    };

interface PendingCommand {
  readonly commandId: CommandId;
  readonly name: CommandName;
  /** `null` for a one-shot command: its args were sent once and not kept. */
  readonly args: unknown;
  readonly oneShot: boolean;
  readonly createdAt: string;
  readonly controlKey: string | undefined;
  readonly promise: Promise<CommandOutcome>;
  readonly resolve: (outcome: CommandOutcome) => void;
}

export interface CommandClientOptions {
  readonly sender: CommandSender;
  readonly ids: IdSource;
  readonly clock: Clock;
}

export interface CommandClient {
  issue<N extends CommandName>(
    name: N,
    args: CommandArgs<N>,
    options?: { readonly controlKey?: string },
  ): Promise<CommandOutcome>;
  /**
   * Send a command carrying a secret exactly once. The args are handed to the sender and not
   * kept: no resend on reconnect, and a drop before the result settles it as failed
   * (`unavailable`). Refused at once when not connected.
   */
  issueOnce<N extends CommandName>(
    name: N,
    args: CommandArgs<N>,
    options?: { readonly controlKey?: string },
  ): Promise<CommandOutcome>;
  isControlBusy(controlKey: string): boolean;
  pendingCount(): number;
  pendingIds(): readonly CommandId[];
  onConnected(protocolMajor: number): void;
  onDisconnected(): void;
  handleResult(frame: ResultMessage): void;
  rejectCommand(commandId: CommandId, error: ProtocolError): void;
  subscribe(listener: () => void): () => void;
}

export function createCommandClient(options: CommandClientOptions): CommandClient {
  const { sender, ids, clock } = options;
  const pending = new Map<CommandId, PendingCommand>();
  const busyControls = new Map<string, CommandId>();
  const listeners = new Set<() => void>();
  let connected = false;
  let incompatibleMajor = false;

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  function transmit(entry: PendingCommand): void {
    sender.sendCommand({
      type: "command",
      commandId: entry.commandId,
      name: entry.name,
      args: entry.args,
    });
  }

  function settle(commandId: CommandId, outcome: CommandOutcome): void {
    const entry = pending.get(commandId);
    if (entry === undefined) return;
    pending.delete(commandId);
    if (entry.controlKey !== undefined && busyControls.get(entry.controlKey) === commandId) {
      busyControls.delete(entry.controlKey);
    }
    notify();
    entry.resolve(outcome);
  }

  return {
    issue(name, args, issueOptions) {
      const controlKey = issueOptions?.controlKey;
      if (controlKey !== undefined) {
        const existingId = busyControls.get(controlKey);
        if (existingId !== undefined) {
          const existing = pending.get(existingId);
          if (existing !== undefined) return existing.promise;
        }
      }

      const commandId = newId("cmd", ids);
      if (incompatibleMajor) {
        const error = errorFrom("protocol_mismatch", "protocol major mismatch");
        return Promise.resolve({
          ok: false,
          commandId,
          error,
          display: formatCommandError(error),
        });
      }

      const { promise, resolve } = Promise.withResolvers<CommandOutcome>();
      const entry: PendingCommand = {
        commandId,
        name,
        args,
        createdAt: clock.now(),
        oneShot: false,
        controlKey,
        promise,
        resolve,
      };
      pending.set(commandId, entry);
      if (controlKey !== undefined) busyControls.set(controlKey, commandId);
      notify();

      if (connected) transmit(entry);
      return promise;
    },

    issueOnce(name, args, issueOptions) {
      const controlKey = issueOptions?.controlKey;
      if (controlKey !== undefined) {
        const existingId = busyControls.get(controlKey);
        const existing = existingId === undefined ? undefined : pending.get(existingId);
        if (existing !== undefined) return existing.promise;
      }
      const commandId = newId("cmd", ids);
      if (!connected || incompatibleMajor) {
        const error = errorFrom("unavailable", "core not connected; the value was not sent");
        return Promise.resolve({ ok: false, commandId, error, display: formatCommandError(error) });
      }
      sender.sendCommand({ type: "command", commandId, name, args });
      const { promise, resolve } = Promise.withResolvers<CommandOutcome>();
      pending.set(commandId, {
        commandId,
        name,
        args: null,
        oneShot: true,
        createdAt: clock.now(),
        controlKey,
        promise,
        resolve,
      });
      if (controlKey !== undefined) busyControls.set(controlKey, commandId);
      notify();
      return promise;
    },

    isControlBusy(controlKey) {
      return busyControls.has(controlKey);
    },

    pendingCount() {
      return pending.size;
    },

    pendingIds() {
      return [...pending.keys()];
    },

    onConnected(protocolMajor) {
      if (protocolMajor !== PROTOCOL_VERSION.major) {
        connected = false;
        incompatibleMajor = true;
        return;
      }
      incompatibleMajor = false;
      connected = true;
      // Resend every pending command once in createdAt (insertion) order with its original commandId.
      for (const entry of pending.values()) {
        if (!entry.oneShot) transmit(entry);
      }
    },

    onDisconnected() {
      connected = false;
      // A one-shot write cut off before its result may or may not have landed; it is never resent.
      for (const entry of pending.values()) {
        if (!entry.oneShot) continue;
        const error = errorFrom("unavailable", "connection lost before the result; the value was not resent");
        settle(entry.commandId, {
          ok: false,
          commandId: entry.commandId,
          error,
          display: formatCommandError(error),
          deliveryUnknown: true,
        });
      }
    },

    handleResult(frame) {
      const entry = pending.get(frame.commandId);
      if (entry === undefined) return;
      if (!frame.ok || frame.receipt === undefined) {
        const error =
          frame.error === undefined ? errorFrom("internal", "result missing error") : normalizeError(frame.error);
        settle(frame.commandId, {
          ok: false,
          commandId: frame.commandId,
          error,
          display: formatCommandError(error),
        });
        return;
      }
      const decoded = COMMANDS[entry.name].value.decode(frame.value ?? {});
      if (!decoded.ok) {
        const error = errorFrom("malformed_frame", `invalid result value: ${decoded.reason}`);
        settle(frame.commandId, {
          ok: false,
          commandId: frame.commandId,
          error,
          display: formatCommandError(error),
        });
        return;
      }
      settle(frame.commandId, {
        ok: true,
        commandId: frame.commandId,
        value: decoded.value,
        duplicate: frame.receipt.duplicate,
      });
    },

    rejectCommand(commandId, error) {
      settle(commandId, {
        ok: false,
        commandId,
        error,
        display: formatCommandError(error),
      });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
