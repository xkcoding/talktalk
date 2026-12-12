import { expect, test } from "@playwright/test";

import { DEMO_SURFACES, WORK_SURFACE_VARIANTS, baselineFileName } from "../src/review/work-surface-states.ts";

// Every state of every C14 work surface (task 7.3), from the shared table; approval-card states
// live in baseline-approval.spec.ts.
const WORK_SURFACE_MAX_DIFF_RATIO = 0.01;

for (const entry of DEMO_SURFACES) {
  for (const { id: state } of entry.states) {
    for (const variant of WORK_SURFACE_VARIANTS) {
      test(`baseline-work-surface · ${entry.surface} · ${state} · ${variant.suffix}`, async ({ page }) => {
        await page.emulateMedia({
          colorScheme: variant.scheme,
          reducedMotion: variant.reduced ? "reduce" : "no-preference",
        });
        const motionQuery = variant.reduced ? "&motion=reduced" : "";
        await page.goto(`/?demo=surface&surface=${entry.surface}&state=${state}&theme=${variant.scheme}${motionQuery}`);
        await page.waitForSelector('html[data-ready="true"]');
        await page.evaluate(async () => {
          await document.fonts.ready;
        });

        const stage = page.getByTestId("work-surface-stage");
        await expect(stage).toBeVisible();
        await expect(stage).not.toBeEmpty();
        await expect(stage).toHaveScreenshot(baselineFileName(entry.baselinePrefix, state, variant.suffix), {
          animations: "disabled",
          maxDiffPixelRatio: WORK_SURFACE_MAX_DIFF_RATIO,
        });
      });
    }
  }
}
