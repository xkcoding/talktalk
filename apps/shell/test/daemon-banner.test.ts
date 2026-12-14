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

import { createTauriCoreControl } from "../src/transport/core-control.ts";

test("a moved app offers owner repair and a timeout can be retried", async () => {
  const calls: string[] = [];
  const control = createTauriCoreControl(async (cmd) => {
    calls.push(cmd);
    if (calls.length === 1) throw { code: "repair_required" };
    if (calls.length === 2) throw { code: "bootout_timeout" };
    return null;
  });
  expect(await control.kickstart()).toMatchObject({ ok: false, kind: "repair" });
  expect(calls).toEqual(["core_kickstart"]);
  expect(await control.repair()).toMatchObject({ ok: false, kind: "repair" });
  expect(calls).toEqual(["core_kickstart", "install_or_repair"]);
  expect(await control.repair()).toEqual({ ok: true });
  expect(calls.slice(2)).toEqual(["install_or_repair", "core_kickstart"]);
});

test("owner actions pass only the expressly confirmed lane list", async () => {
  const calls: unknown[] = [];
  const control = createTauriCoreControl(async (cmd, args) => {
    calls.push([cmd, args]);
    return { kind: "confirm", lanes: ["lane_a"] };
  });
  await control.stop();
  await control.update();
  expect(await control.uninstall()).toEqual({ kind: "confirm", lanes: ["lane_a"] });
  await control.uninstall(["lane_a"]);
  expect(calls).toEqual([
    ["stop", undefined],
    ["update", { staged: true }],
    ["uninstall", { confirmed: null }],
    ["uninstall", { confirmed: ["lane_a"] }],
  ]);
});
