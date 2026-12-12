import { expect, test, type Page } from "@playwright/test";

// Review findings 11 and round 3 gap (c): every confirmation is a real modal. It sits in the top
// layer (`:modal`), Tab and Shift+Tab keep focus inside it, Esc closes it, and closing returns focus
// to the control that opened it.
interface ModalCase {
  readonly surface: string;
  readonly state: string;
  /** The control that opens the dialog again once it is closed. */
  readonly opener: string;
  readonly beforeOpen?: (page: Page) => Promise<void>;
}

const MODAL_CASES: readonly ModalCase[] = [
  { surface: "review", state: "discard", opener: "review-discard-btn" },
  { surface: "settings", state: "credential-enter", opener: "cred-enter-cred_01ARZ3NDEKTSV4RRFFQ69G9C02" },
  { surface: "settings", state: "credential-remove", opener: "cred-remove-cred_01ARZ3NDEKTSV4RRFFQ69G9C01" },
  { surface: "settings", state: "agent-untested", opener: "agent-open-opt-in" },
  {
    surface: "settings",
    state: "template-inject",
    opener: "add-credential-injection",
    beforeOpen: async (page) => {
      await page.getByLabel("环境变量名", { exact: true }).fill("SENTRY_TOKEN");
    },
  },
  { surface: "outcome-unknown", state: "mark", opener: "unknown-mark-result" },
  { surface: "outcome-unknown", state: "redispatch", opener: "unknown-redispatch" },
];

async function focusStaysInside(page: Page, key: "Tab" | "Shift+Tab"): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement?.closest(":modal") != null), `${key} #${i + 1}`).toBe(true);
  }
}

for (const { surface, state, opener, beforeOpen } of MODAL_CASES) {
  test(`modal dialog · ${surface} · ${state}`, async ({ page }) => {
    await page.goto(`/?demo=surface&surface=${surface}&state=${state}`);
    await page.waitForSelector('html[data-ready="true"]');
    await expect(page.getByTestId("work-surface-stage")).not.toBeEmpty();
    await expect(page.locator(":modal")).toHaveCount(1);
    await focusStaysInside(page, "Tab");
    await focusStaysInside(page, "Shift+Tab");

    await page.keyboard.press("Escape");
    await expect(page.locator(":modal")).toHaveCount(0);

    await beforeOpen?.(page);
    await page.getByTestId(opener).click();
    await expect(page.locator(":modal")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(":modal")).toHaveCount(0);
    await expect(page.getByTestId(opener)).toBeFocused();
  });
}
