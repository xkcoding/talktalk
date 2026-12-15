import { expect, test } from "@playwright/test";

declare global {
  interface Window {
    __TALKTALK_FRAME_NAV__: { navigate(id: string): void; rerender(): void };
  }
}

test("navigation selects once per signal without reload, frame remount or IPC", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    Reflect.set(window, "ipcCalls", calls);
    Reflect.set(window, "__TAURI_INTERNALS__", {
      invoke: async (command: string) => {
        calls.push(command);
      },
    });
  });
  await page.goto("/?demo=frame-navigate");
  await page.waitForFunction(() => Reflect.has(window, "__TALKTALK_FRAME_NAV__"));
  const frame = page.getByTestId("app-frame");
  await frame.evaluate((el) => {
    Reflect.set(window, "pageMarker", true);
    el.dataset["frameMarker"] = "original";
  });
  const tasks = page.locator('button[data-module-id="demo-tasks"]');
  const settings = page.locator('button[data-module-id="demo-settings"]');
  const paneButton = page.getByRole("button", { name: "查看任务" });
  const drive = async (id: string | null, stamp: string) => {
    await page.evaluate((target) => {
      const demo = Reflect.get(window, "__TALKTALK_FRAME_NAV__");
      if (target === null) demo.rerender();
      else demo.navigate(target);
    }, id);
    // Wait for the parent commit even when the expected tile stays the same.
    await expect(page.locator("[data-navigation]")).toHaveAttribute("data-navigation", stamp);
  };

  await paneButton.focus();
  await expect(paneButton).toBeFocused();
  await drive("demo-settings", "1:0");
  await expect(settings).toHaveAttribute("aria-current", "page");
  await expect(settings).toHaveAttribute("data-selected", "true");
  await expect(settings).toBeFocused();
  await expect(tasks).not.toHaveAttribute("aria-current", "page");
  await expect(tasks).toHaveAttribute("data-selected", "false");
  await expect(page.getByTestId("shell-titlebar")).toHaveText("设置");
  await expect(page.getByTestId("pane-demo-settings")).toBeVisible();

  await tasks.click();
  await expect(tasks).toHaveAttribute("aria-current", "page");
  await tasks.focus();
  await expect(tasks).toBeFocused();
  await drive(null, "1:1");
  await expect(tasks).toHaveAttribute("aria-current", "page");
  await expect(tasks).toBeFocused();
  await drive("demo-settings", "2:1");
  await expect(settings).toHaveAttribute("aria-current", "page");
  await drive("unknown", "3:1");
  await expect(settings).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("pane-demo-settings")).toBeVisible();
  await drive("demo-tasks", "4:1");
  await expect(paneButton).toBeFocused();

  await expect(frame).toHaveAttribute("data-frame-marker", "original");
  expect(await page.evaluate(() => Reflect.get(window, "pageMarker"))).toBe(true);
  expect(await page.evaluate(() => Reflect.get(window, "ipcCalls"))).toEqual([]);
});
