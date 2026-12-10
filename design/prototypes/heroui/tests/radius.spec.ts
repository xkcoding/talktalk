/**
 * Radius scale captures (WebKit, 2x), product palette. Run from design/:
 *   bunx playwright test -c prototypes/heroui/playwright.config.ts radius
 *   baseline/radius/<scale>-{light,dark}.png   streaming + approval details open
 */
import { test, expect } from "@playwright/test";
import { join } from "node:path";

const BASE = join(import.meta.dirname, "..", "baseline", "radius");

for (const scale of ["heroui", "gentle", "balanced", "crisp"]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`radius · ${scale} · ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto(`/?state=streaming&approval=pending-expanded&radius=${scale}&theme=${scheme}`);
      await page.waitForSelector("html[data-ready]");
      await expect(page.locator("html")).toHaveAttribute("data-radius", scale);
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASE, `${scale}-${scheme}.png`) });
    });
  }
}
