import { expect, test } from "@playwright/test";

// Review finding 11: every confirmation is a real modal. It sits in the top layer (`:modal`), the
// rest of the page is inert, and Tab keeps focus inside it.
const MODAL_STATES = [
  ["review", "discard"],
  ["settings", "credential-enter"],
  ["settings", "credential-remove"],
  ["settings", "agent-untested"],
  ["settings", "template-inject"],
  ["outcome-unknown", "mark"],
  ["outcome-unknown", "redispatch"],
] as const;

for (const [surface, state] of MODAL_STATES) {
  test(`modal dialog · ${surface} · ${state}`, async ({ page }) => {
    await page.goto(`/?demo=surface&surface=${surface}&state=${state}`);
    await page.waitForSelector('html[data-ready="true"]');
    await expect(page.getByTestId("work-surface-stage")).not.toBeEmpty();
    await expect(page.locator(":modal")).toHaveCount(1);
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.closest(":modal") != null)).toBe(true);
    }
  });
}
