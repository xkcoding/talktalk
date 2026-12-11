import { expect, test } from "@playwright/test";

for (const reduced of [false, true]) {
  test(`lanes-detail transitions step failed -> fixed and freezes long-running step (reduced=${String(reduced)})`, async ({
    page,
  }) => {
    await page.emulateMedia({
      colorScheme: "light",
      reducedMotion: reduced ? "reduce" : "no-preference",
    });
    await page.goto("/?demo=lanes-detail");
    await page.waitForSelector('[data-testid="lane-detail"]');

    // Step 2 starts as failed; step 3 has been running for 3 minutes (> 60 s) so its glyph is upright and Stop is visible.
    const step2 = page.locator('[data-testid="lane-step-row"]').nth(1);
    await expect(step2).toHaveAttribute("data-step-state", "failed");
    await expect(step2).toContainText("失败");

    const step3 = page.locator('[data-testid="lane-step-row"]').nth(2);
    await expect(step3).toContainText("3 分");
    await expect(step3.getByTestId("step-long-wait-stop")).toBeVisible();
    const step3Motion = await step3.locator("svg.status__glyph").getAttribute("data-motion");
    expect(step3Motion).toBe("still");

    // Flip step 2 from failed -> fixed: morphs cleanly and renders failed -> fixed indicator.
    await page.getByTestId("demo-mark-step-fixed").click();
    await expect(step2).toHaveAttribute("data-step-state", "fixed");
    await expect(step2.getByTestId("step-fixed-transition")).toBeVisible();
    await expect(step2).toContainText("已修复");
  });
}
