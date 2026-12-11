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
