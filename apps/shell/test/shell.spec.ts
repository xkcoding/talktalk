import { expect, test } from "@playwright/test";

test("production build mounts with zh-CN and warm-coral theme", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("html[data-ready]");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "warm-coral");
});
