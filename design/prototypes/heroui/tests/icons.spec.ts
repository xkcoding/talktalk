/**
 * Icon catalogue captures and morph wiring (system/icons.json, ADR 0002 §2.4). WebKit, 2x, product theme (warm-coral).
 * Run from design/: bunx playwright test -c prototypes/heroui/playwright.config.ts icons
 *   baseline/icons/icons-light.png   icons.html, full page, light
 *   baseline/icons/icons-dark.png    icons.html, full page, dark
 * Also asserts: every icons.json icon renders at every size token; a declared pair morphs on one <path> and rests
 * within the 400 ms budget; an undeclared change (a "->" pair's way back) and reduced motion swap at once; and the
 * conversation screen wires send ↔ stop, the approval and trace chevrons, copy → check (reverting) and sun ↔ moon.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ICONS, ICON_SIZES, MORPHS } from "../../../system/icons.ts";

const OUT = join(import.meta.dirname, "..", "baseline", "icons");
const BUDGET_MS = 400;

/** The at-rest `d` of an icon, read from a static cell in the catalogue (React renders canonicalD there). */
const restD = (page: Page, name: string) => page.locator(`[data-icon-cell="${name}"] svg[data-icon="${name}"] path`).first().getAttribute("d");
const pathOf = (l: Locator) => l.locator("svg.icon path");

for (const scheme of ["light", "dark"] as const) {
  test(`icons · catalogue · ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
    await page.goto(`/icons.html?theme=${scheme}`);
    await page.waitForSelector("html[data-ready]");
    await expect(page.locator("html")).toHaveAttribute("data-palette", "warm-coral");
    for (const name of Object.keys(ICONS)) {
      const cell = page.locator(`[data-icon-cell="${name}"]`);
      await expect(cell.locator(`svg[data-icon="${name}"]`)).toHaveCount(ICON_SIZES.length);
      for (const s of ICON_SIZES) await expect(cell.locator(`svg[data-icon="${name}"][width="${s}"]`)).toHaveCount(1);
    }
    await expect(page.locator("[data-morph]")).toHaveCount(MORPHS.length);
    mkdirSync(OUT, { recursive: true });
    await page.screenshot({ path: join(OUT, `icons-${scheme}.png`), fullPage: true, animations: "disabled" });
  });
}

test("icons · declared pair morphs one path within the budget; the way back of a one-way pair swaps", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.goto("/icons.html?theme=light");
  await page.waitForSelector("html[data-ready]");
  for (const m of MORPHS) {
    const row = page.locator(`[data-morph="${m.a}:${m.b}"]`);
    const path = pathOf(row);
    const handle = await path.elementHandle();
    const [dA, dB] = [await restD(page, m.a), await restD(page, m.b)];
    expect(await path.getAttribute("d")).toBe(dA);
    // a → b: declared, so it morphs: mid-flight the path is neither endpoint, at rest it is b.
    await row.getByRole("button").click();
    await page.waitForTimeout(40);
    const mid = await path.getAttribute("d");
    expect(mid, `${m.a} → ${m.b} should be in flight`).not.toBe(dA);
    expect(mid, `${m.a} → ${m.b} should be in flight`).not.toBe(dB);
    await page.waitForTimeout(BUDGET_MS);
    expect(await path.getAttribute("d")).toBe(dB);
    // b → a: morphs back for "<->", swaps at once for "->".
    await row.getByRole("button").click();
    await page.waitForTimeout(40);
    if (m.direction === "->") expect(await path.getAttribute("d"), `${m.b} → ${m.a} is not declared: swap`).toBe(dA);
    else expect(await path.getAttribute("d"), `${m.b} → ${m.a} should be in flight`).not.toBe(dA);
    await page.waitForTimeout(BUDGET_MS);
    expect(await path.getAttribute("d")).toBe(dA);
    expect(await handle!.evaluate((n) => n.isConnected)).toBe(true); // the same <path> throughout
  }
});

test("icons · reduced motion swaps declared pairs at once", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/icons.html?theme=light");
  await page.waitForSelector("html[data-ready]");
  const m = MORPHS[0];
  const row = page.locator(`[data-morph="${m.a}:${m.b}"]`);
  await row.getByRole("button").click();
  await page.waitForTimeout(40);
  expect(await pathOf(row).getAttribute("d")).toBe(await restD(page, m.b));
});

test("icons · conversation screen wires the morphs", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.goto("/?state=streaming&approval=pending&theme=light&controls=1");
  await page.waitForSelector("html[data-ready]");

  // Composer: one button, square while streaming, arrow-up after stop (same path node).
  const stop = page.getByRole("button", { name: "停止" });
  await expect(stop.locator("svg.icon")).toHaveAttribute("data-icon", "square");
  const sendPath = await stop.locator("svg.icon path").elementHandle();
  await stop.click();
  const send = page.getByRole("button", { name: "发送" });
  await expect(send.locator("svg.icon")).toHaveAttribute("data-icon", "arrow-up");
  expect(await sendPath!.evaluate((n) => n.isConnected)).toBe(true);

  // Approval details: chevron-down ↔ chevron-up.
  const details = page.getByRole("button", { name: "详情" });
  await expect(details.locator("svg.icon")).toHaveAttribute("data-icon", "chevron-down");
  await details.click();
  await expect(details.locator("svg.icon")).toHaveAttribute("data-icon", "chevron-up");

  // Trace disclosure (the first trigger with aria-expanded inside the message).
  const trace = page.locator("[data-slot=disclosure-trigger], .disclosure__trigger").first();
  const traceIcon = trace.locator("svg.icon").last();
  await expect(traceIcon).toHaveAttribute("data-icon", "chevron-down");
  await trace.click();
  await expect(traceIcon).toHaveAttribute("data-icon", "chevron-up");

  // Copy → check, back to copy after revertMs.
  const copyPair = MORPHS.find((m) => m.a === "copy")!;
  const copy = page.getByRole("button", { name: "复制", exact: true });
  await copy.click();
  const copied = page.getByRole("button", { name: "已复制", exact: true });
  await expect(copied.locator("svg.icon")).toHaveAttribute("data-icon", "check");
  await expect(page.getByRole("button", { name: "复制", exact: true }).locator("svg.icon")).toHaveAttribute("data-icon", "copy", {
    timeout: ("revertMs" in copyPair ? copyPair.revertMs : 0) + 1000,
  });

  // Theme toggle (dev controls): moon ↔ sun.
  const toggle = page.getByRole("button", { name: /^切换到/ });
  await expect(toggle.locator("svg.icon")).toHaveAttribute("data-icon", "moon");
  await toggle.click();
  await expect(toggle.locator("svg.icon")).toHaveAttribute("data-icon", "sun");
});
