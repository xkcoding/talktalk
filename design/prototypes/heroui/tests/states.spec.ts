/**
 * State catalogue captures (states.md §8, gate G5). WebKit, 2x, product theme (warm-coral).
 * Run from design/: bunx playwright test -c prototypes/heroui/playwright.config.ts states
 *   baseline/states/catalogue-light.png          full page, light
 *   baseline/states/catalogue-dark.png           full page, dark
 *   baseline/states/catalogue-reduced-light.png  full page, light, prefers-reduced-motion: reduce
 *   baseline/states/catalogue-<variant>-<n>.png  the same page split at section boundaries when the full
 *                                                capture is taller than 8000 px (device pixels)
 * Infinite CSS loops (rotation, breathing, typing dots) are reset by `animations: "disabled"`, so spinners are
 * captured upright and the images are stable. Also asserts the catalogue covers every registry state.
 */
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { STATUS } from "../../../system/status.ts";

const OUT = join(import.meta.dirname, "..", "baseline", "states");
const MAX_PX = 8000;

async function capture(page: Page, name: string) {
  mkdirSync(OUT, { recursive: true });
  for (const f of readdirSync(OUT)) if (f.startsWith(`${name}-`) && /-\d+\.png$/.test(f)) rmSync(join(OUT, f));
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true, animations: "disabled" });
  const { height, dpr, cuts } = await page.evaluate(() => ({
    height: document.documentElement.scrollHeight,
    dpr: devicePixelRatio,
    cuts: [...document.querySelectorAll("[data-section]")].map((s) => Math.floor(s.getBoundingClientRect().top + scrollY - 16)),
  }));
  if (height * dpr <= MAX_PX) return;
  // Greedy split at section tops, each part ≤ MAX_PX device pixels.
  const limit = MAX_PX / dpr;
  const parts: [number, number][] = [];
  let start = 0;
  let last = 0;
  for (const c of [...cuts, height]) {
    if (c - start > limit && last > start) {
      parts.push([start, last]);
      start = last;
    }
    last = c;
  }
  parts.push([start, height]);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  for (const [i, [y, end]] of parts.entries()) {
    await page.screenshot({ path: join(OUT, `${name}-${i + 1}.png`), fullPage: true, animations: "disabled", clip: { x: 0, y, width, height: end - y } });
  }
}

const VARIANTS = [
  { name: "catalogue-light", scheme: "light", reduced: false },
  { name: "catalogue-dark", scheme: "dark", reduced: false },
  { name: "catalogue-reduced-light", scheme: "light", reduced: true },
] as const;

for (const v of VARIANTS) {
  test(`states · ${v.name}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: v.scheme, reducedMotion: v.reduced ? "reduce" : "no-preference" });
    await page.goto(`/states.html?theme=${v.scheme}`);
    await page.waitForSelector("html[data-ready]");
    await expect(page.locator("html")).toHaveAttribute("data-palette", "warm-coral");
    // Coverage: one grid row per registry state; every labelled state renders all four placements
    // (dot/icon are omitted only for states without a glyph).
    const keys = Object.keys(STATUS);
    await expect(page.locator("[data-status-row]")).toHaveCount(keys.length);
    for (const k of keys) {
      const s = STATUS[k as keyof typeof STATUS];
      const row = page.locator(`[data-status-row="${k}"]`);
      if (s.label === null) await expect(row.locator(".status")).toHaveCount(0);
      else await expect(row.locator(".status")).toHaveCount(s.glyph === null ? 2 : 4);
    }
    // Reduced motion: the active glyph breathes instead of rotating.
    const motion = await page.locator('[data-status-row="task.running"] .status--icon .status__glyph').getAttribute("data-motion");
    expect(motion).toBe(v.reduced ? "breathe" : "spin");
    await page.waitForTimeout(1200); // the reconnecting banner example appears after 1 s
    await capture(page, v.name);
  });
}

test("states · transition player morphs one glyph element", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.goto("/states.html?theme=light");
  await page.waitForSelector("html[data-ready]");
  const current = page.locator("[data-player-current]");
  const glyph = current.locator(".status--icon path");
  await expect(current).toHaveAttribute("data-player-current", "task.queued");
  const handle = await glyph.elementHandle();
  await page.getByRole("button", { name: `→ ${STATUS["task.running"].label}` }).click();
  await expect(current).toHaveAttribute("data-player-current", "task.running");
  await page.getByRole("button", { name: `→ ${STATUS["task.verifying"].label}` }).click();
  await page.getByRole("button", { name: `→ ${STATUS["task.done"].label}` }).click();
  await expect(current).toHaveAttribute("data-player-current", "task.done");
  // Same <path> node throughout (morphed, not replaced), at rest within the 400 ms morph budget, upright.
  expect(await handle!.evaluate((n) => n.isConnected)).toBe(true);
  await page.waitForTimeout(450);
  const svg = current.locator(".status--icon .status__glyph");
  await expect(svg).toHaveAttribute("data-motion", "still");
  expect(await svg.evaluate((n) => getComputedStyle(n).transform)).toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
});
