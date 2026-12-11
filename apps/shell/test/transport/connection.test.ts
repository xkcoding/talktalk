import { describe, expect, test } from "bun:test";

import { PROTOCOL_VERSION } from "@talktalk/protocol";

import {
  initialConnectionState,
  isConnectionStale,
  reduceConnection,
  shouldSendTraffic,
  visibleCoreBanner,
} from "../../src/transport/connection.ts";

class FakeClock {
  ms: number;
  constructor(startMs = 1_765_368_000_000) {
    this.ms = startMs;
  }
  advance(deltaMs: number): void {
    this.ms += deltaMs;
  }
  iso(): string {
    return new Date(this.ms).toISOString();
  }
}

describe("core.* connection reducer", () => {
  test("hides reconnecting banner when restored under 1 s on injected clock", () => {
    const clock = new FakeClock();
    let state = initialConnectionState(clock.ms, clock.iso());
    state = reduceConnection(state, {
      type: "welcome",
      protocolVersion: PROTOCOL_VERSION,
      nowMs: clock.ms,
      nowIso: clock.iso(),
    });
    expect(state.status).toBe("core.connected");
    expect(isConnectionStale(state)).toBe(false);
    expect(visibleCoreBanner(state, clock.ms)).toBeNull();

    clock.advance(5_000);
    state = reduceConnection(state, { type: "dropped", nowMs: clock.ms, nowIso: clock.iso() });
    expect(state.status).toBe("core.reconnecting");
    expect(isConnectionStale(state)).toBe(true);

    // At 999 ms: still no banner.
    clock.advance(999);
    expect(visibleCoreBanner(state, clock.ms)).toBeNull();

    // Restored before 1 s.
    state = reduceConnection(state, {
      type: "welcome",
      protocolVersion: PROTOCOL_VERSION,
      nowMs: clock.ms,
      nowIso: clock.iso(),
    });
    expect(state.status).toBe("core.connected");
    expect(isConnectionStale(state)).toBe(false);
    expect(visibleCoreBanner(state, clock.ms)).toBeNull();
  });

  test("shows reconnecting banner at 1 s and transitions to disconnected immediately on failure", () => {
    const clock = new FakeClock();
    let state = initialConnectionState(clock.ms, clock.iso());
    state = reduceConnection(state, {
      type: "welcome",
      protocolVersion: PROTOCOL_VERSION,
      nowMs: clock.ms,
      nowIso: clock.iso(),
    });

    clock.advance(2_000);
    state = reduceConnection(state, { type: "dropped", nowMs: clock.ms, nowIso: clock.iso() });
    expect(visibleCoreBanner(state, clock.ms)).toBeNull();

    clock.advance(1_000);
    const reconnectingBanner = visibleCoreBanner(state, clock.ms);
    expect(reconnectingBanner).not.toBeNull();
    expect(reconnectingBanner?.status).toBe("core.reconnecting");
    expect(reconnectingBanner?.canStart).toBe(false);

    clock.advance(500);
    state = reduceConnection(state, {
      type: "reconnect_failed",
      cause: "no_listener",
      nowMs: clock.ms,
      nowIso: clock.iso(),
    });
    expect(state.status).toBe("core.disconnected");
    expect(isConnectionStale(state)).toBe(true);
    expect(shouldSendTraffic(state)).toBe(false);

    const disconnectedBanner = visibleCoreBanner(state, clock.ms);
    expect(disconnectedBanner?.status).toBe("core.disconnected");
    expect(disconnectedBanner?.canStart).toBe(true);
    expect(disconnectedBanner?.reason).toBeUndefined();
  });

  test("handles protocol major mismatch with version_mismatch reason and blocks all traffic", () => {
    const clock = new FakeClock();
    let state = initialConnectionState(clock.ms, clock.iso());

    state = reduceConnection(state, {
      type: "welcome",
      protocolVersion: { major: PROTOCOL_VERSION.major + 1, minor: 0 },
      nowMs: clock.ms,
      nowIso: clock.iso(),
    });

    expect(state.status).toBe("core.disconnected");
    expect(state.reason).toBe("core.disconnected.version_mismatch");
    expect(shouldSendTraffic(state)).toBe(false);
    expect(isConnectionStale(state)).toBe(true);

    const banner = visibleCoreBanner(state, clock.ms);
    expect(banner?.status).toBe("core.disconnected");
    expect(banner?.reason).toBe("core.disconnected.version_mismatch");
    expect(banner?.canStart).toBe(false);
  });

  test("marks socket_path_too_long disconnected without offering start", () => {
    const clock = new FakeClock();
    let state = initialConnectionState(clock.ms, clock.iso());
    state = reduceConnection(state, {
      type: "bridge_state",
      state: "disconnected",
      cause: "socket_path_too_long",
      nowMs: clock.ms,
      nowIso: clock.iso(),
    });
    const banner = visibleCoreBanner(state, clock.ms);
    expect(banner?.status).toBe("core.disconnected");
    expect(banner?.canStart).toBe(false);
  });

  test("stays stale with reconnecting banner after welcome until snapshots_applied", () => {
    const clock = new FakeClock();
    let state = initialConnectionState(clock.ms, clock.iso());
    state = reduceConnection(state, {
      type: "welcome",
      protocolVersion: PROTOCOL_VERSION,
      nowMs: clock.ms,
      nowIso: clock.iso(),
    });
    clock.advance(2_000);
    state = reduceConnection(state, { type: "dropped", nowMs: clock.ms, nowIso: clock.iso() });
    clock.advance(1_200);
    expect(visibleCoreBanner(state, clock.ms)?.status).toBe("core.reconnecting");

    state = reduceConnection(state, {
      type: "welcome",
      protocolVersion: PROTOCOL_VERSION,
      pendingSnapshots: true,
      nowMs: clock.ms,
      nowIso: clock.iso(),
    });
    expect(state.status).toBe("core.connected");
    expect(state.awaitingSnapshots).toBe(true);
    expect(shouldSendTraffic(state)).toBe(true);
    expect(isConnectionStale(state)).toBe(true);
    expect(visibleCoreBanner(state, clock.ms)?.status).toBe("core.reconnecting");

    clock.advance(500);
    state = reduceConnection(state, { type: "snapshots_applied", nowMs: clock.ms, nowIso: clock.iso() });
    expect(state.awaitingSnapshots).toBe(false);
    expect(isConnectionStale(state)).toBe(false);
    expect(state.staleSince).toBeNull();
    expect(visibleCoreBanner(state, clock.ms)).toBeNull();
  });
});
