import { expect, test } from "@playwright/test";

test("approval queue renders one full card plus stacked peeks and announces 3 个待审批", async ({ page }) => {
  await page.goto("/?demo=approval-queue");
  await page.waitForSelector('[data-testid="approval-queue"]');

  await expect(page.getByTestId("approval-queue-count")).toHaveText("3 个待审批");
  await expect(page.getByTestId("approval-live-region")).toHaveAttribute("aria-live", "polite");
  await expect(page.getByTestId("approval-live-region")).toContainText("3 个待审批");

  await expect(page.getByTestId("approval-card")).toHaveCount(1);
  const peeks = page.getByTestId("approval-peek");
  await expect(peeks).toHaveCount(2);
  await expect(peeks.nth(0)).toContainText("Codex › cleanup-legacy");
  await expect(peeks.nth(0)).toContainText("rm -rf apps/core/src/legacy");
  await expect(peeks.nth(0)).toContainText("不可逆");
  await expect(peeks.nth(1)).toContainText("Codex › notify-helper");
  await expect(peeks.nth(1)).toContainText("超出范围");

  // Clicking a peek promotes it to the active card.
  await peeks.nth(0).click();
  await expect(page.getByTestId("approval-card")).toContainText("Codex › cleanup-legacy");
  await expect(page.getByTestId("approval-card")).toHaveAttribute("data-tier", "3");
});

test("resolving cards moves focus to the next active card, then to the receipt, never to body", async ({ page }) => {
  await page.goto("/?demo=approval-queue");
  await page.waitForSelector('[data-testid="approval-queue"]');

  // Resolve card 1 -> focus moves to card 2 (not body), live region announces outcome.
  await page.getByTestId("approval-allow-once").click();
  await expect(page.getByTestId("approval-receipt")).toHaveCount(1);
  await expect(page.getByTestId("approval-live-region")).toContainText("已允许一次");
  await expect(page.getByTestId("approval-card")).toContainText("Codex › cleanup-legacy");
  const activeTagAfterFirst = await page.evaluate(() => document.activeElement?.tagName ?? "");
  expect(activeTagAfterFirst).not.toBe("BODY");

  // Resolve card 2 -> focus moves to card 3.
  await page.getByTestId("approval-deny").click();
  await expect(page.getByTestId("approval-receipt")).toHaveCount(2);
  await expect(page.getByTestId("approval-live-region")).toContainText("已拒绝");
  await expect(page.getByTestId("approval-card")).toContainText("Codex › notify-helper");
  const activeTagAfterSecond = await page.evaluate(() => document.activeElement?.tagName ?? "");
  expect(activeTagAfterSecond).not.toBe("BODY");

  // Resolve final card -> no active card left, focus lands on the receipt (never body).
  await page.getByTestId("approval-allow-for-task").click();
  await expect(page.getByTestId("approval-card")).toHaveCount(0);
  await expect(page.getByTestId("approval-receipt")).toHaveCount(3);
  await expect(page.getByTestId("approval-live-region")).toContainText("本任务已允许");
  const finalFocus = await page.evaluate(() => ({
    tag: document.activeElement?.tagName ?? "",
    testId: document.activeElement?.getAttribute("data-testid") ?? "",
  }));
  expect(finalFocus.tag).not.toBe("BODY");
  expect(finalFocus.testId).toBe("approval-receipt");
});
