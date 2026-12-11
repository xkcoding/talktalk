import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { formatStaleClock, selectTopBanner, type BannerItem } from "../../src/app/BannerHost.tsx";
import { initialConnectionState, isConnectionStale, reduceConnection } from "../../src/transport/connection.ts";

// The stamp is local wall-clock time; pin the zone so results do not depend on the machine.
// bun test resolves UTC without setting TZ, so restore the resolved zone instead of deleting TZ
// (deleting it would drop later files in this process back to the machine zone).
const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeEach(() => {
  process.env["TZ"] = "UTC";
});
afterEach(() => {
  process.env["TZ"] = originalTz;
});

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

  test("stale stamp shows the asOf instant in the local time zone (24 h HH:mm)", () => {
    process.env["TZ"] = "America/Denver";
    // 2026-12-11T03:48Z is 20:48 on 2026-12-10 in Denver (MST, UTC-7).
    expect(formatStaleClock("2026-12-11T03:48:00.000Z")).toBe("更新于 20:48");
    expect(formatStaleClock("2026-12-10T14:02:00+00:00")).toBe("更新于 07:02");
    process.env["TZ"] = "Asia/Shanghai";
    expect(formatStaleClock("2026-12-11T03:48:00.000Z")).toBe("更新于 11:48");
    // A bare HH:MM is already local wall-clock time and is shown as is.
    expect(formatStaleClock("09:30")).toBe("更新于 09:30");
    expect(formatStaleClock("not a time")).toBeNull();
  });
});
