import { isCompatible, transition, type ProtocolVersion } from "@talktalk/protocol";

import { STATUS, type ReasonOf } from "../status/registry.ts";

export type CoreStatusKey = "core.connected" | "core.reconnecting" | "core.disconnected";

export interface CoreConnectionState {
  readonly status: CoreStatusKey;
  readonly sinceMs: number;
  readonly reason: ReasonOf<"core.disconnected"> | undefined;
  readonly cause: string | undefined;
  readonly protocolMajor: number | null;
  readonly canSendTraffic: boolean;
  readonly staleSince: string | null;
}

export type ConnectionEvent =
  | {
      readonly type: "welcome";
      readonly protocolVersion: ProtocolVersion;
      readonly nowMs: number;
      readonly nowIso: string;
    }
  | {
      readonly type: "bridge_state";
      readonly state: "connected" | "reconnecting" | "disconnected";
      readonly reason?: string;
      readonly cause?: string;
      readonly nowMs: number;
      readonly nowIso: string;
    }
  | { readonly type: "dropped"; readonly nowMs: number; readonly nowIso: string }
  | { readonly type: "reconnect_failed"; readonly cause?: string; readonly nowMs: number; readonly nowIso: string };

export interface VisibleCoreBanner {
  readonly status: "core.reconnecting" | "core.disconnected";
  readonly sinceMs: number;
  readonly reason: ReasonOf<"core.disconnected"> | undefined;
  readonly canStart: boolean;
}

export function initialConnectionState(nowMs: number, nowIso: string): CoreConnectionState {
  return {
    status: "core.reconnecting",
    sinceMs: nowMs,
    reason: undefined,
    cause: undefined,
    protocolMajor: null,
    canSendTraffic: false,
    staleSince: nowIso,
  };
}

function stateName(key: CoreStatusKey): "connected" | "reconnecting" | "disconnected" {
  if (key === "core.connected") return "connected";
  if (key === "core.reconnecting") return "reconnecting";
  return "disconnected";
}

function toCoreKey(name: "connected" | "reconnecting" | "disconnected"): CoreStatusKey {
  return `core.${name}`;
}

function mapReason(reason: string | undefined): ReasonOf<"core.disconnected"> | undefined {
  return reason === "version_mismatch" || reason === "core.disconnected.version_mismatch"
    ? "core.disconnected.version_mismatch"
    : undefined;
}

function enterState(
  prev: CoreConnectionState,
  nextName: "connected" | "reconnecting" | "disconnected",
  nowMs: number,
  nowIso: string,
  extra: {
    readonly reason?: ReasonOf<"core.disconnected">;
    readonly cause?: string;
    readonly protocolMajor?: number | null;
  } = {},
): CoreConnectionState {
  const prevName = stateName(prev.status);
  if (prevName !== nextName && !transition("core", "shell", prevName, nextName).ok) {
    return prev;
  }
  const nextStatus = toCoreKey(nextName);
  const changed = prev.status !== nextStatus;
  const reason = nextName === "disconnected" ? extra.reason : undefined;
  const cause = nextName === "connected" ? undefined : extra.cause;
  const protocolMajor = extra.protocolMajor !== undefined ? extra.protocolMajor : prev.protocolMajor;
  const staleSince = nextName === "connected" ? null : (prev.staleSince ?? nowIso);
  const canSendTraffic = nextName === "connected" && reason === undefined;

  return {
    status: nextStatus,
    sinceMs: changed ? nowMs : prev.sinceMs,
    reason,
    cause,
    protocolMajor,
    canSendTraffic,
    staleSince,
  };
}

export function reduceConnection(state: CoreConnectionState, event: ConnectionEvent): CoreConnectionState {
  if (event.type === "welcome") {
    if (!isCompatible(event.protocolVersion)) {
      return enterState(state, "disconnected", event.nowMs, event.nowIso, {
        reason: "core.disconnected.version_mismatch",
        cause: "protocol_mismatch",
        protocolMajor: event.protocolVersion.major,
      });
    }
    return enterState(state, "connected", event.nowMs, event.nowIso, {
      protocolMajor: event.protocolVersion.major,
    });
  }
  if (event.type === "dropped") {
    return enterState(state, "reconnecting", event.nowMs, event.nowIso, { cause: "closed" });
  }
  if (event.type === "reconnect_failed") {
    return enterState(
      state,
      "disconnected",
      event.nowMs,
      event.nowIso,
      event.cause !== undefined ? { cause: event.cause } : {},
    );
  }
  const reason = mapReason(event.reason);
  const extra: { reason?: ReasonOf<"core.disconnected">; cause?: string } = {};
  if (reason !== undefined) extra.reason = reason;
  if (event.cause !== undefined) extra.cause = event.cause;
  return enterState(state, event.state, event.nowMs, event.nowIso, extra);
}

export function isConnectionStale(state: CoreConnectionState): boolean {
  return state.status !== "core.connected";
}

export function shouldSendTraffic(state: CoreConnectionState): boolean {
  return state.canSendTraffic;
}

export function visibleCoreBanner(state: CoreConnectionState, nowMs: number): VisibleCoreBanner | null {
  if (state.status === "core.connected") return null;
  if (state.status === "core.reconnecting") {
    const delay = STATUS["core.reconnecting"].showAfterMs;
    if (nowMs - state.sinceMs < delay) return null;
    return {
      status: "core.reconnecting",
      sinceMs: state.sinceMs,
      reason: undefined,
      canStart: false,
    };
  }
  const canStart = state.reason !== "core.disconnected.version_mismatch" && state.cause !== "socket_path_too_long";
  return {
    status: "core.disconnected",
    sinceMs: state.sinceMs,
    reason: state.reason,
    canStart,
  };
}
