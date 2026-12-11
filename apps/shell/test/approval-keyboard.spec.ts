import { expect, test } from "@playwright/test";

test("approval keyboard set handles Space, Esc, arrows, ⌥⌘↩ (ignored on tier 3), ⌘⌫ (ignored while typing), ↩ in note, and ⌘↩", async ({
  page,
}) => {
  await page.goto("/?demo=approval-queue");
  await page.waitForSelector('[data-testid="approval-queue"]');

  // Space opens details when card or nothing is focused.
  await page.keyboard.press("Space");
  await expect(page.getByTestId("approval-details")).toBeVisible();

  // Typing in note: ⌘⌫ must be ignored (does not deny the card).
  const noteInput = page.getByTestId("approval-note-input");
  await noteInput.focus();
  await noteInput.fill("需要补充测试");
  await page.keyboard.press("Meta+Backspace");
  await expect(page.getByTestId("approval-card")).toHaveCount(1);
  await expect(page.getByTestId("approval-receipt")).toHaveCount(0);

  // First Esc leaves the note field without collapsing details; second Esc collapses details.
  await page.keyboard.press("Escape");
  await expect(noteInput).not.toBeFocused();
  await expect(page.getByTestId("approval-details")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("approval-details")).toHaveCount(0);

  // ArrowDown moves to tier 3 card (cleanup-legacy); ⌥⌘↩ is ignored on tier 3.
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("approval-card")).toContainText("Codex › cleanup-legacy");
  await expect(page.getByTestId("approval-card")).toHaveAttribute("data-tier", "3");
  await page.keyboard.press("Alt+Meta+Enter");
  await expect(page.getByTestId("approval-receipt")).toHaveCount(0);

  // ArrowUp returns to tier 2 card; ⌥⌘↩ allows for task.
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("approval-card")).toContainText("Codex › approval-relay");
  await page.keyboard.press("Alt+Meta+Enter");
  await expect(page.getByTestId("approval-receipt")).toHaveCount(1);
  await expect(page.getByTestId("approval-receipt").first()).toContainText("本任务已允许");

  // Active card is now tier 3 cleanup-legacy; open details, type note, press Enter to deny with note.
  await page.getByTestId("approval-toggle-details").click();
  const tier3Note = page.getByTestId("approval-note-input");
  await tier3Note.fill("保留旧目录");
  await tier3Note.press("Enter");
  await expect(page.getByTestId("approval-receipt")).toHaveCount(2);
  await expect(page.getByTestId("approval-receipt-note")).toContainText("“保留旧目录”");

  // Final card notify-helper: ⌘↩ allows once.
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByTestId("approval-card")).toHaveCount(0);
  await expect(page.getByTestId("approval-receipt")).toHaveCount(3);
  await expect(page.getByTestId("approval-receipt").last()).toContainText("已允许一次");
});

test("⌘⌫ denies when not typing and ⌘↩ retries when delivery_failed", async ({ page }) => {
  await page.goto("/?demo=approval-queue");
  await page.waitForSelector('[data-testid="approval-queue"]');

  await page.keyboard.press("Meta+Backspace");
  await expect(page.getByTestId("approval-receipt")).toHaveCount(1);
  await expect(page.getByTestId("approval-receipt").first()).toContainText("已拒绝");

  await page.goto("/?demo=approval-queue&variant=delivery_failed");
  await page.waitForSelector('[data-testid="approval-retry"]');
  await page.keyboard.press("Meta+Enter");
  const logText = await page.getByTestId("approval-command-log").textContent();
  expect(logText).toContain('"kind":"resend"');
});
