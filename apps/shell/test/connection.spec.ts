import { expect, test } from "@playwright/test";

type DemoAction = "drop" | "advance_500" | "advance_1000" | "disconnect" | "recover" | "add_warning";

async function drive(page: import("@playwright/test").Page, action: DemoAction): Promise<void> {
  await page.evaluate((act) => {
    const api = Reflect.get(window, "__TALKTALK_CONN__");
    if (typeof api === "object" && api !== null) {
      const fn = Reflect.get(api, "drive");
      if (typeof fn === "function") Reflect.apply(fn, api, [act]);
    }
  }, action);
}

test("connection lifecycle: connect, flap (<1s no banner, >=1s banner), disconnect, recover, no toast", async ({
  page,
}) => {
  await page.goto("/?demo=connection");
  await page.waitForSelector('[data-testid="connection-rows"]');

  // Connected: no banner, no stale stamp, capsule visible, fresh action enabled.
  await expect(page.getByTestId("pane-banner")).toHaveCount(0);
  await expect(page.getByTestId("stale-stamp")).toHaveCount(0);
  await expect(page.locator(".status-capsule")).toBeVisible();
  await expect(page.getByTestId("fresh-action-accept")).not.toHaveAttribute("aria-disabled", "true");

  // Drop connection -> < 1 s: no banner yet, but content stays visible and actions become stale/aria-disabled.
  await drive(page, "drop");
  await drive(page, "advance_500");
  await expect(page.getByTestId("pane-banner")).toHaveCount(0);
  await expect(page.getByTestId("connection-rows")).toBeVisible();
  await expect(page.getByTestId("empty-poem")).toHaveCount(0);
  await expect(page.locator(".status-capsule")).toHaveCount(0);

  const acceptBtn = page.getByTestId("fresh-action-accept");
  await expect(acceptBtn).toHaveAttribute("aria-disabled", "true");
  await acceptBtn.focus();
  await expect(acceptBtn).toBeFocused();
  await expect(acceptBtn).toHaveAttribute("aria-label", /核心未运行/);
  await acceptBtn.blur();

  // Advance past 1 s -> reconnecting banner appears with stale stamp.
  await drive(page, "advance_1000");
  await expect(page.getByTestId("pane-banner")).toHaveCount(1);
  await expect(page.getByTestId("pane-banner")).toContainText("正在重新连接");
  await expect(page.getByTestId("stale-stamp")).toHaveText("更新于 14:02");

  // Reconnect fails -> disconnected banner with 启动 button and polite live-region announcement.
  await drive(page, "disconnect");
  await expect(page.getByTestId("pane-banner")).toHaveCount(1);
  await expect(page.getByTestId("pane-banner")).toContainText("核心未运行");
  await expect(page.getByTestId("stale-stamp")).toHaveText("更新于 14:02");
  await expect(page.getByTestId("banner-action")).toHaveText("启动");
  await expect(page.getByTestId("live-region")).toContainText("核心未运行");

  // Adding a second degradation still renders only ONE banner (highest priority wins).
  await drive(page, "add_warning");
  await expect(page.getByTestId("pane-banner")).toHaveCount(1);
  await expect(page.getByTestId("pane-banner")).toHaveAttribute("data-banner-status", "core.disconnected");

  // Clicking 启动 invokes the start handler.
  await page.getByTestId("banner-action").click();
  await expect(page.locator("[data-start-calls]")).toHaveAttribute("data-start-calls", "1");

  // Recover -> banner & stale stamp disappear, capsule returns, action active, and NO toast exists.
  await drive(page, "recover");
  await expect(page.getByTestId("pane-banner")).toHaveCount(0);
  await expect(page.getByTestId("stale-stamp")).toHaveCount(0);
  await expect(page.locator(".status-capsule")).toBeVisible();
  await expect(acceptBtn).not.toHaveAttribute("aria-disabled", "true");
  await expect(page.locator("[data-sonner-toast], .toast, [role='alertdialog']")).toHaveCount(0);
});

test("LiveTauriShell wiring: invokes channel_connect, shows busy/inactive/error states on 启动, and recovers on welcome", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (msg: unknown) => void>();
    let nextCbId = 1;
    let activeChannelId: number | null = null;
    let channelMsgIndex = 0;
    const invoked: string[] = [];
    let pendingKickstart: { resolve: (v: unknown) => void; reject: (e: unknown) => void } | null = null;
    let kickstartMode: "pending" | "unknown" | "error" = "pending";

    Reflect.set(window, "isTauri", true);
    Reflect.set(window, "__TAURI_INTERNALS__", {
      transformCallback(cb: (msg: unknown) => void) {
        const id = nextCbId++;
        callbacks.set(id, cb);
        return id;
      },
      unregisterCallback(id: number) {
        callbacks.delete(id);
      },
      invoke(cmd: string, args?: Record<string, unknown>) {
        invoked.push(cmd);
        if (cmd === "channel_connect") {
          const onEvent = args?.["onEvent"];
          if (typeof onEvent === "object" && onEvent !== null && "id" in onEvent) {
            const id = Reflect.get(onEvent, "id");
            if (typeof id === "number") {
              activeChannelId = id;
              channelMsgIndex = 0;
            }
          }
          return Promise.resolve(null);
        }
        if (cmd === "channel_close") {
          activeChannelId = null;
          return Promise.resolve(null);
        }
        if (cmd === "core_kickstart") {
          if (kickstartMode === "pending") {
            return new Promise((resolve, reject) => {
              pendingKickstart = { resolve, reject };
            });
          }
          if (kickstartMode === "unknown") {
            return Promise.reject({ code: "unknown_command", message: "command core_kickstart not found" });
          }
          return Promise.reject(new Error("launchctl failed"));
        }
        return Promise.resolve(null);
      },
    });

    Reflect.set(window, "__LIVE_TEST__", {
      getInvoked: () => [...invoked],
      emit: (message: unknown) => {
        if (activeChannelId === null) throw new Error("channel_connect was not called");
        const cb = callbacks.get(activeChannelId);
        if (cb === undefined) throw new Error("channel callback missing");
        cb({ index: channelMsgIndex++, message });
      },
      setKickstartMode: (mode: "pending" | "unknown" | "error") => {
        kickstartMode = mode;
      },
      rejectPendingKickstart: (err: unknown) => {
        if (pendingKickstart === null) throw new Error("no pending kickstart");
        const p = pendingKickstart;
        pendingKickstart = null;
        p.reject(err);
      },
    });
  });

  await page.goto("/");
  await page.waitForSelector('html[data-ready="true"]');

  // Real LiveTauriShell MUST invoke channel_connect on mount.
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const api = Reflect.get(window, "__LIVE_TEST__");
        const fn = typeof api === "object" && api !== null ? Reflect.get(api, "getInvoked") : null;
        return typeof fn === "function" ? Reflect.apply(fn, api, []) : [];
      }),
    )
    .toContain("channel_connect");

  // Emit disconnected -> banner shows 核心未运行 + 启动.
  await page.evaluate(() => {
    const api = Reflect.get(window, "__LIVE_TEST__");
    const fn = typeof api === "object" && api !== null ? Reflect.get(api, "emit") : null;
    if (typeof fn === "function") {
      Reflect.apply(fn, api, [{ kind: "state", state: "disconnected", cause: "no_listener" }]);
    }
  });
  await expect(page.getByTestId("pane-banner")).toContainText("核心未运行");
  const startBtn = page.getByTestId("banner-action");
  await expect(startBtn).toHaveText("启动");

  // Click 启动 while core_kickstart is pending -> button stays visible, keeps label, and enters busy/pending state.
  await startBtn.click();
  await expect(startBtn).toBeVisible();
  await expect(startBtn).toContainText("启动");
  await expect(startBtn).toHaveAttribute("data-busy", "true");
  await expect(startBtn).toHaveAttribute("data-pending", "true");
  await expect(startBtn).toHaveAttribute("aria-disabled", "true");

  // Fail kickstart with generic error -> inline error note appears and button is no longer busy.
  await page.evaluate(() => {
    const api = Reflect.get(window, "__LIVE_TEST__");
    const fn = typeof api === "object" && api !== null ? Reflect.get(api, "rejectPendingKickstart") : null;
    if (typeof fn === "function") Reflect.apply(fn, api, [new Error("launchctl failed")]);
  });
  await expect(page.getByTestId("banner-error-note")).toContainText("启动躬行服务未成功");
  await expect(startBtn).toHaveAttribute("data-busy", "false");

  // Click 启动 when core_kickstart is absent (unknown_command) -> button STAYS visible,
  // becomes inactive (aria-disabled="true"), focusable, with reason in aria-label.
  await page.evaluate(() => {
    const api = Reflect.get(window, "__LIVE_TEST__");
    const fn = typeof api === "object" && api !== null ? Reflect.get(api, "setKickstartMode") : null;
    if (typeof fn === "function") Reflect.apply(fn, api, ["unknown"]);
  });
  await startBtn.click();
  await expect(startBtn).toBeVisible();
  await expect(startBtn).toHaveAttribute("aria-disabled", "true");
  await expect(startBtn).toHaveAttribute("aria-label", /当前版本尚未接入启动命令/);
  await startBtn.focus();
  await expect(startBtn).toBeFocused();

  // Welcome recovers connection and clears the banner.
  await page.evaluate(() => {
    const api = Reflect.get(window, "__LIVE_TEST__");
    const fn = typeof api === "object" && api !== null ? Reflect.get(api, "emit") : null;
    if (typeof fn === "function") {
      Reflect.apply(fn, api, [{ kind: "state", state: "connected" }]);
      Reflect.apply(fn, api, [
        {
          kind: "frame",
          frame: {
            type: "welcome",
            coreVersion: "0.1.0",
            protocolVersion: { major: 1, minor: 0 },
            bootId: "boot_01J00000000000000000000001",
            serverTime: "2026-12-10T12:00:00.000Z",
          },
        },
      ]);
    }
  });
  await expect(page.getByTestId("pane-banner")).toHaveCount(0);
});
