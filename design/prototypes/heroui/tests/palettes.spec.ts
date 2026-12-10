/**
 * Palette captures (WebKit, 2x). Run from design/: bunx playwright test -c prototypes/heroui/playwright.config.ts palettes
 *   baseline/palettes/<id>/streaming-{light,dark}.png   conversation screen, streaming + pending approval, 1280×900
 *   baseline/palette-board.png                          all palettes, key area light | dark (full page)
 *   baseline/palette-board-{1,2}.png                    the board split at a tile row when taller than ~8000 px
 *   warm-* only:
 *   baseline/palettes/<id>/streaming-pending-expanded-{light,dark}.png   streaming + approval details open
 *   baseline/palettes/warm-board.png                    board.html?set=warm (warm-ink + its orange-red variants)
 */
import { test, expect } from "@playwright/test";
import { join } from "node:path";
import { PALETTE_IDS } from "../src/palettes";

const BASE = join(import.meta.dirname, "..", "baseline");

for (const id of PALETTE_IDS) {
  for (const scheme of ["light", "dark"] as const) {
    test(`streaming · ${id} · ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto(`/?state=streaming&approval=pending&palette=${id}&theme=${scheme}`);
      await page.waitForSelector("html[data-ready]");
      await expect(page.locator("html")).toHaveAttribute("data-palette", id);
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASE, "palettes", id, `streaming-${scheme}.png`) });
    });
  }
}

const WARM = PALETTE_IDS.filter((id) => id.startsWith("warm-"));

for (const id of WARM) {
  for (const scheme of ["light", "dark"] as const) {
    test(`streaming pending-expanded · ${id} · ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto(`/?state=streaming&approval=pending-expanded&palette=${id}&theme=${scheme}`);
      await page.waitForSelector("html[data-ready]");
      await expect(page.locator("html")).toHaveAttribute("data-palette", id);
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASE, "palettes", id, `streaming-pending-expanded-${scheme}.png`) });
    });
  }
}

test("warm board", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 2492, height: 1200 });
  await page.goto("/board.html?set=warm");
  await page.waitForSelector("html[data-ready]");
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(BASE, "palettes", "warm-board.png"), fullPage: true });
});

test("palette board", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 2492, height: 1200 });
  await page.goto("/board.html");
  await page.waitForSelector("html[data-ready]");
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(BASE, "palette-board.png"), fullPage: true });

  const { height, split } = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll("[data-palette-tile]")];
    const rows = [...new Set(tiles.map((t) => Math.round(t.getBoundingClientRect().top + scrollY)))].sort((a, b) => a - b);
    const mid = rows[Math.ceil(rows.length / 2)]; // first tile row of the second half
    return { height: document.documentElement.scrollHeight, split: mid - 12 };
  });
  if (height * 2 > 8000) {
    await page.screenshot({ path: join(BASE, "palette-board-1.png"), fullPage: true, clip: { x: 0, y: 0, width: 2492, height: split } });
    await page.screenshot({ path: join(BASE, "palette-board-2.png"), fullPage: true, clip: { x: 0, y: split, width: 2492, height: height - split } });
  }
});
