import { describe, expect, test } from "bun:test";

import { formatStaleClock, selectTopBanner, type BannerItem } from "../../src/app/BannerHost.tsx";
import { initialConnectionState, isConnectionStale, reduceConnection } from "../../src/transport/connection.ts";

describe("INV-SHELL-004 banner priority and stale stamp formatting", () => {
  test("selects highest-priority banner per pane and prefers core.* on ties", () => {
    const items: BannerItem[] = [
      { id: "bot", status: "bot.model_unavailable", reason: "bot.model_unavailable.quota" },
      { id: "core", status: "core.disconnected" },
    ];
    expect(selectTopBanner(items)?.id).toBe("core");

    const errorAndWarn: BannerItem[] = [
      { id: "core", status: "core.disconnected" },
      { id: "err", status: "task.failed" },
    ];
    expect(selectTopBanner(errorAndWarn)?.id).toBe("err");
    expect(selectTopBanner([])).toBeNull();
  });

  test("INV-SHELL-004: formats stale asOf time as 更新于 hh:mm and marks reconnecting/disconnected stale", () => {
    expect(formatStaleClock("2026-12-10T14:02:00.000Z")).toBe("更新于 14:02");
    expect(formatStaleClock("09:30")).toBe("更新于 09:30");
    expect(formatStaleClock(null)).toBeNull();

    let state = initialConnectionState(1_000, "2026-12-10T14:02:00.000Z");
    expect(isConnectionStale(state)).toBe(true);
    state = reduceConnection(state, {
      type: "welcome",
      protocolVersion: { major: 1, minor: 0 },
      nowMs: 1_100,
      nowIso: "2026-12-10T14:02:00.000Z",
    });
    expect(isConnectionStale(state)).toBe(false);
    state = reduceConnection(state, { type: "dropped", nowMs: 2_000, nowIso: "2026-12-10T14:02:00.000Z" });
    expect(isConnectionStale(state)).toBe(true);
    state = reduceConnection(state, {
      type: "reconnect_failed",
      cause: "no_listener",
      nowMs: 3_000,
      nowIso: "2026-12-10T14:02:00.000Z",
    });
    expect(isConnectionStale(state)).toBe(true);
  });
});
