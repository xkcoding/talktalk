import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PORTS } from "./playwright.config";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = [
  { name: "streaming", query: "state=streaming" },
  { name: "trace-expanded", query: "state=trace-expanded" },
  { name: "empty", query: "state=empty" },
  { name: "pending-expanded", query: "state=streaming&approval=pending-expanded" },
];

for (const lib of Object.keys(PORTS) as (keyof typeof PORTS)[]) {
  for (const theme of ["light", "dark"] as const) {
    for (const shot of SHOTS) {
      test(`${lib} · ${shot.name} · ${theme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        await page.goto(`http://127.0.0.1:${PORTS[lib]}/?${shot.query}&theme=${theme}`);
        await page.waitForLoadState("networkidle");
        await expect(page.locator("[data-ready]")).toHaveCount(1);
        await page.waitForTimeout(600); // let enter transitions and lazy highlighters settle
        await page.screenshot({ path: join(HERE, lib, "baseline", `${shot.name}-${theme}.png`) });
      });
    }
  }
}
