import { expect, test } from "bun:test";

import { daemonMessage } from "../src/transport/daemon-banner.ts";

test("uninstall banner identifies every survivor", () => {
  const note = daemonMessage({
    kind: "incomplete",
    incomplete: [
      { laneId: "lane_a", survivors: [101, 202] },
      { laneId: "lane_b", survivors: [303] },
    ],
  });
  expect(note).toContain("lane_a (PID 101, 202)");
  expect(note).toContain("lane_b (PID 303)");
});

test("a late webview shows first-launch failure and clears it after successful repair", () => {
  expect(daemonMessage({ code: "launchctl_failed" })).toContain("launchctl_failed");
  expect(daemonMessage(null)).toBeNull();
});

test("incompatible handshake requires manual update", () => {
  expect(daemonMessage({ code: "protocol_mismatch" })).toContain("手动更新");
});

test("the startup banner names the failure, stopped retries and manual action", () => {
  const message = daemonMessage({ code: "store_integrity_failed", count: 3 });
  expect(message).toContain("store_integrity_failed");
  expect(message).toContain("不会再自动重启");
  expect(message).toContain("手动启动");
});
