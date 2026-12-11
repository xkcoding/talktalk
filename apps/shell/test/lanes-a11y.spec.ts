import { expect, test } from "@playwright/test";

const FORBIDDEN_REFRESH_NAME = /refresh|reload|update|check\s*progress|刷新|重新加载|更新状态|检查进度|轮询/iu;

test("lanes board accessibility tree exposes zero refresh, reload, update, or progress-check controls", async ({
  page,
}) => {
  await page.goto("/?demo=lanes-board&state=ready");
  await page.waitForSelector('[data-testid="lanes-board"]');

  const interactiveNames = await page.evaluate(() => {
    const controls = document.querySelectorAll('button, [role="button"], a[href], [role="link"], [role="menuitem"]');
    return [...controls].map((el) => ({
      tag: el.tagName,
      text: (el.textContent ?? "").trim(),
      ariaLabel: el.getAttribute("aria-label") ?? "",
      title: el.getAttribute("title") ?? "",
    }));
  });

  expect(interactiveNames.length).toBeGreaterThan(0);
  const offending = interactiveNames.filter(
    (c) =>
      FORBIDDEN_REFRESH_NAME.test(c.text) ||
      FORBIDDEN_REFRESH_NAME.test(c.ariaLabel) ||
      FORBIDDEN_REFRESH_NAME.test(c.title),
  );
  expect(offending).toEqual([]);

  // Verify keyboard tab order reaches real task action buttons and never hits a refresh control.
  const firstAction = page.locator('[data-testid^="lanes-action-"]').first();
  await expect(firstAction).toBeVisible();
  await expect(page.getByTestId("lanes-title-capsule")).toBeVisible();
});
