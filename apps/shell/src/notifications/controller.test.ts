/// <reference types="bun" />
import { expect, test } from "bun:test";

import type { Row } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { createVisibleSubjectsRegistry } from "../app/visible-subjects.ts";
import { initialConnectionState } from "../transport/connection.ts";
import { initialTopicState } from "../transport/reducer.ts";
import { createNotifications, type NotificationBridge, type NotifierRequestPort } from "./controller.ts";
import { NotificationOnboarding, NotificationPermissionBanner } from "./Notifications.tsx";

const noop = () => {};
function fixture() {
  let rejectPresence = false;
  const scheduled = new Map<number, () => void>();
  const schedule = (ms: number, run: () => void) => {
    scheduled.set(ms, run);
    return () => {
      scheduled.delete(ms);
    };
  };
  let stale = false,
    topic = initialTopicState(),
    notify = noop,
    connection = noop;
  let focus: (value: boolean) => void = noop;
  const frames: unknown[] = [],
    badges: (string | undefined)[] = [];
  let settings = 0,
    requests = 0;
  let resolve: ((value: "authorized") => void) | undefined;
  const bridge: NotificationBridge = {
    isFocused: async () => true,
    onFocusChanged: async (listener) => {
      focus = listener;
      return () => {};
    },
    sendPresence: async (frame) => {
      if (rejectPresence) {
        rejectPresence = false;
        throw new Error("offline");
      }
      frames.push(frame);
    },
    setBadgeLabel: async (badge) => {
      badges.push(badge);
    },
    openNotificationSettings: async () => {
      settings += 1;
    },
  };
  const notifier: NotifierRequestPort = {
    request: () => {
      requests += 1;
      return new Promise((done) => {
        resolve = done;
      });
    },
  };
  const visible = createVisibleSubjectsRegistry();
  const controller = createNotifications(
    {
      isStale: () => stale,
      onConnection(listener) {
        connection = () => listener(initialConnectionState(0, "2026-12-11T00:00:00Z"));
        return () => {};
      },
      subscribeTopics: () => ({
        id: "sub_test",
        topics: ["attention", "settings"],
        getState: () => topic,
        getError: () => null,
        subscribe(listener) {
          notify = listener;
          return () => {};
        },
        unsubscribe() {},
      }),
    },
    visible,
    bridge,
    notifier,
    schedule,
  );
  return {
    controller,
    failPresence: () => {
      rejectPresence = true;
    },
    tick: (ms: number) => {
      const run = scheduled.get(ms);
      scheduled.delete(ms);
      run?.();
    },
    visible,
    frames,
    badges,
    focus: (value: boolean) => focus(value),
    disconnect() {
      stale = true;
      connection();
    },
    reconnect() {
      stale = false;
      connection();
    },
    rows(rows: readonly Row[]) {
      topic = { ...topic, hasSnapshot: true, rows: new Map(rows.map((row) => [row.id, row])) };
      notify();
    },
    grant: () => resolve?.("authorized"),
    calls: () => ({ settings, requests }),
  };
}
function settingsRow(permission: "denied" | "not_determined" | "authorized"): Row {
  return {
    entity: "settings",
    id: "settings",
    version: 1,
    asOf: "2026-12-11T00:00:00Z",
    path: [],
    proxy: {},
    worktreeRoot: "/work",
    laneRuntime: "/runtime",
    terminalApp: "terminal",
    notificationPermission: permission,
  };
}

test("presence follows C4 focus and visibility, reconnect resends, and the dock badge survives disconnect", async () => {
  const f = fixture();
  await f.controller.ready;
  const release = f.visible.registerVisibleItems([{ entity: "task", id: "task_visible" }]);
  f.focus(false);
  await f.controller.idle();
  expect(f.frames.at(-1)).toEqual({
    type: "presence",
    focused: false,
    visible: [{ entity: "task", id: "task_visible" }],
  });
  f.rows([{ entity: "counter", id: "needs_you", version: 1, asOf: "2026-12-11T00:00:00Z", value: 120 }]);
  await f.controller.idle();
  expect(f.badges).toEqual(["99+"]);
  f.disconnect();
  release();
  await f.controller.idle();
  expect(f.controller.getSnapshot()).toMatchObject({ badge: "99+", stale: true });
  expect(f.badges).toEqual(["99+"]);
  f.reconnect();
  await f.controller.idle();
  expect(f.frames.at(-1)).toEqual({ type: "presence", focused: false, visible: [] });
  f.controller.dispose();
});

test.each(["denied", "not_determined"] as const)(
  "%s displays the settings banner; onboarding makes one port call per pending action",
  async (permission) => {
    const f = fixture();
    await f.controller.ready;
    f.rows([settingsRow(permission)]);
    expect(renderToStaticMarkup(createElement(NotificationPermissionBanner, { controller: f.controller }))).toContain(
      "打开通知设置",
    );
    expect(renderToStaticMarkup(createElement(NotificationOnboarding, { controller: f.controller }))).toContain(
      "开启通知",
    );
    f.controller.openSettings();
    await f.controller.idle();
    expect(f.calls().settings).toBe(1);
    const first = f.controller.requestPermission(),
      second = f.controller.requestPermission();
    expect(first).toBe(second);
    expect(f.calls().requests).toBe(1);
    f.grant();
    await first;
    expect(renderToStaticMarkup(createElement(NotificationPermissionBanner, { controller: f.controller }))).toBe("");
    f.controller.dispose();
  },
);

test("Tauri bridge routes presence through existing channel_command and uses native badge label", async () => {
  const { createTauriNotificationBridge } = await import("./tauri.ts");
  const calls: unknown[] = [];
  const bridge = createTauriNotificationBridge(
    async (url) => {
      calls.push(url);
    },
    {
      window: {
        isFocused: async () => true,
        onFocusChanged: async (listener) => {
          listener({ payload: false });
          return () => {};
        },
        setBadgeLabel: async (value) => {
          calls.push(value);
        },
      },
      send: async (command, args) => {
        calls.push({ command, args });
      },
    },
  );
  expect(await bridge.isFocused()).toBe(true);
  await bridge.onFocusChanged((value) => calls.push(value));
  await bridge.sendPresence({ type: "presence", focused: false, visible: [] });
  await bridge.setBadgeLabel("99+");
  await bridge.openNotificationSettings();
  expect(calls).toEqual([
    false,
    { command: "channel_command", args: { frame: { type: "presence", focused: false, visible: [] } } },
    "99+",
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  ]);
});

test("failed presence send retries latest state and successful presence refreshes before expiry", async () => {
  const f = fixture();
  await f.controller.idle();
  f.failPresence();
  f.focus(false);
  await f.controller.idle();
  f.tick(1000);
  await f.controller.idle();
  expect(f.frames.at(-1)).toMatchObject({ focused: false });
  const sent = f.frames.length;
  f.tick(10_000);
  await f.controller.idle();
  expect(f.frames.length).toBe(sent + 1);
  f.controller.dispose();
  f.tick(10_000);
  await f.controller.idle();
  expect(f.frames.length).toBe(sent + 1);
});

test("approval cards report both subject ids through the existing visibility registry", async () => {
  const f = fixture();
  await f.controller.ready;
  const releaseTask = f.visible.registerVisibleItems([{ entity: "task", id: "task_shared" }]);
  await f.controller.idle();
  expect(f.frames.at(-1)).toMatchObject({ visible: [{ entity: "task", id: "task_shared" }] });
  const releaseApproval = f.visible.registerVisibleItems([
    { entity: "task", id: "task_shared" },
    { entity: "approval", id: "approval_shared" },
  ]);
  releaseTask();
  await f.controller.idle();
  expect(f.frames.at(-1)).toMatchObject({
    visible: [
      { entity: "approval", id: "approval_shared" },
      { entity: "task", id: "task_shared" },
    ],
  });
  releaseApproval();
  await f.controller.idle();
  expect(f.frames.at(-1)).toMatchObject({ visible: [] });
  f.controller.dispose();
});
