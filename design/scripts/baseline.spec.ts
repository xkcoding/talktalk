/**
 * Captures screens in light and dark (WebKit, 2x):
 *   screens/approval-card/baseline/<direction>/<state>-<scheme>.png   every state, full directions
 *   screens/conversation/baseline/<direction>/<state>-<scheme>.png    every state, full directions;
 *                                                                     streaming only for palette variants
 *   screens/palette-board/baseline/board.png                          blend and its palette variants, light | dark
 * Run: bun run screens:baseline   (one group: --grep "palette" or --grep "conversation · blend-")
 */
import { test, expect } from "@playwright/test";
import { join } from "node:path";
import { readdirSync, existsSync } from "node:fs";

const DIRS = join(import.meta.dirname, "..", "directions");
const ALL = readdirSync(DIRS).filter((d) => existsSync(join(DIRS, d, "tokens.css")));
/** Full directions; palette variants (<base>-<palette>, colour layer only) are covered by PALETTES. */
const DIRECTIONS = ["precise", "editorial", "tactile", "blend"].filter((d) => ALL.includes(d));
const PALETTES = ALL.filter((d) => existsSync(join(DIRS, d, "palette.css"))).sort();
const STATES = ["pending", "pending-expanded", "approving", "approved", "denied", "expired", "failed", "queued"];
const SCHEMES = ["light", "dark"] as const;
const OUT = join(import.meta.dirname, "..", "screens", "approval-card", "baseline");

for (const direction of DIRECTIONS) {
  for (const state of STATES) {
    for (const scheme of SCHEMES) {
      test(`${direction} · ${state} · ${scheme}`, async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(String(e)));
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
        await page.goto(`/screens/approval-card/?direction=${direction}&state=${state}`);
        await page.waitForSelector('html[data-ready="true"]');
        await expect(page.locator("html")).toHaveAttribute("data-direction", direction);
        await expect(page.locator("#slot [data-key]").first()).toBeVisible();
        await page.locator("#stage").screenshot({ path: join(OUT, direction, `${state}-${scheme}.png`), animations: "disabled" });
        expect(errors).toEqual([]);
      });
    }
  }
}

// Conversation: a larger window (960 × 860) on a 32 px stage.
const CONV_STATES = ["streaming", "idle", "trace-expanded", "empty"];
const CONV_OUT = join(import.meta.dirname, "..", "screens", "conversation", "baseline");

test.describe("conversation", () => {
  test.use({ viewport: { width: 1040, height: 940 } });
  for (const direction of [...DIRECTIONS, ...PALETTES]) {
    for (const state of PALETTES.includes(direction) ? ["streaming"] : CONV_STATES) {
      for (const scheme of SCHEMES) {
        test(`conversation · ${direction} · ${state} · ${scheme}`, async ({ page }) => {
          const errors: string[] = [];
          page.on("pageerror", (e) => errors.push(String(e)));
          await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
          await page.goto(`/screens/conversation/?direction=${direction}&state=${state}`);
          await page.waitForSelector('html[data-ready="true"]');
          await expect(page.locator("html")).toHaveAttribute("data-direction", direction);
          await expect(page.locator("html")).toHaveAttribute("data-state", state);
          await expect(page.locator("#thread [data-key]").first()).toBeVisible();
          await page.locator("#stage").screenshot({ path: join(CONV_OUT, direction, `${state}-${scheme}.png`), animations: "disabled" });
          expect(errors).toEqual([]);
        });
      }
    }
  }
});

// Palette board: one tile per palette (blend first), the conversation's key area in light | dark.
test.describe("palette board", () => {
  test.use({ viewport: { width: 1480, height: 1000 } });
  test("palette board", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.goto("/screens/palette-board/");
    await page.waitForSelector('html[data-ready="true"]', { timeout: 60_000 });
    await expect(page.locator(".tile")).toHaveCount(1 + PALETTES.length);
    await page.locator("#board").screenshot({ path: join(import.meta.dirname, "..", "screens", "palette-board", "baseline", "board.png"), animations: "disabled" });
    expect(errors).toEqual([]);
  });
});
