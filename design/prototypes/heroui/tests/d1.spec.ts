/**
 * D1 screens: baselines and contrast (ADR 0002 G3, G4, G5). WebKit, 2x, product theme (warm-coral), reduced motion.
 * Run from design/: bunx playwright test -c prototypes/heroui/playwright.config.ts d1
 *
 *   screens/<screen>/baseline/<state>-<scheme>.png   every state, light and dark. The window is 1280 wide; its height
 *                                                    grows past 900 so the whole scrolling pane is in the image (the
 *                                                    action bar stays at the bottom). Open dialogs keep 1280×900.
 *   prototypes/heroui/baseline/palettes/warm-coral/d1-contrast-<scheme>.json   the as-rendered WCAG walk over every state
 *
 * Also asserts: no page errors; every state indicator is a registry state or a D1 proposal (data-proposed = gap id).
 */
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { measure, type Row } from "./measure";
import { STATUS } from "../../../system/status.ts";
import { PROPOSED } from "../src/status/proposed";

const SCREENS = join(import.meta.dirname, "..", "..", "..", "screens");
const OUT = join(import.meta.dirname, "..", "baseline", "palettes", "warm-coral");

const PAGES: { screen: string; page: string; states: string[]; dialogs?: string[] }[] = [
  { screen: "lanes-board", page: "lanes.html", states: ["ready", "first-use", "empty", "loading", "offline", "error"] },
  { screen: "needs-you", page: "needs.html", states: ["ready", "answered", "empty", "offline"] },
  { screen: "lane-detail", page: "lane.html", states: ["question", "answered", "approval", "running"] },
  {
    screen: "review",
    page: "review.html",
    states: ["verifying", "review", "send-back", "discard", "finalizing", "awaiting-merge", "ci-failed", "failed", "stale"],
    dialogs: ["discard"],
  },
  { screen: "outcome-unknown", page: "unknown.html", states: ["unknown", "mark", "redispatch", "archive", "marked"], dialogs: ["redispatch"] },
  {
    screen: "settings",
    page: "settings.html",
    states: ["agents", "agent-untested", "agent-not-installed", "templates", "templates-empty", "credentials", "credentials-denied", "credential-enter", "credential-remove", "credentials-empty"],
    dialogs: ["credential-enter", "credential-remove"],
  },
];

async function open(page: Page, url: string, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${url}&theme=${scheme}`);
  await page.waitForSelector("html[data-ready]");
  await expect(page.locator("html")).toHaveAttribute("data-palette", "warm-coral");
  await page.waitForTimeout(350); // dialog enter, RAC second pass
}

/** Grow the window so the scrolling pane's whole content is visible. */
async function fit(page: Page) {
  const extra = await page.evaluate(() => {
    const s = document.querySelector<HTMLElement>("[data-scroll]");
    return s ? Math.max(0, s.scrollHeight - s.clientHeight) : 0;
  });
  if (extra > 0) {
    await page.setViewportSize({ width: 1280, height: 900 + extra });
    await page.waitForTimeout(150);
  }
}

const known = new Set([...Object.keys(STATUS), ...Object.keys(PROPOSED)]);

for (const p of PAGES) {
  for (const state of p.states) {
    for (const scheme of ["light", "dark"] as const) {
      test(`d1 · ${p.screen} · ${state} · ${scheme}`, async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(String(e)));
        await open(page, `/${p.page}?state=${state}`, scheme);
        const keys = await page.locator(".status[data-status]").evaluateAll((els) => els.map((e) => e.getAttribute("data-status")!));
        for (const k of keys) expect(known.has(k), `unknown status key ${k}`).toBe(true);
        if (!p.dialogs?.includes(state)) await fit(page);
        mkdirSync(join(SCREENS, p.screen, "baseline"), { recursive: true });
        await page.screenshot({ path: join(SCREENS, p.screen, "baseline", `${state}-${scheme}.png`), animations: "disabled" });
        expect(errors).toEqual([]);
      });
    }
  }
}

for (const scheme of ["light", "dark"] as const) {
  test(`d1 · contrast · warm-coral · ${scheme}`, async ({ page }) => {
    test.setTimeout(300_000);
    const rows: Row[] = [];
    for (const p of PAGES)
      for (const state of p.states) {
        if (p.dialogs?.includes(state)) continue; // the walk starts at #root; dialogs render in a portal
        await open(page, `/${p.page}?state=${state}`, scheme);
        for (const r of await page.evaluate(measure)) rows.push({ ...r, state: `${p.screen}/${state}` });
      }
    const failing = rows.filter((r) => r.ratio < r.min);
    const worst = (kind: Row["kind"]) => rows.filter((r) => r.kind === kind).reduce((a, b) => (b.ratio / b.min < a.ratio / a.min ? b : a));
    const result = { palette: "warm-coral", scheme, checked: rows.length, worstText: worst("text"), worstNonText: worst("non-text"), failing };
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `d1-contrast-${scheme}.json`), JSON.stringify(result, null, 2) + "\n");
    console.log(`\nd1 · warm-coral · ${scheme}: ${rows.length} checks, worst text ${result.worstText.ratio}:1 (${result.worstText.label}), worst non-text ${result.worstNonText.ratio}:1`);
    for (const f of failing) console.log(`  FAIL ${f.ratio.toFixed(2)} < ${f.min}  [${f.state}] ${f.label}`);
    expect(failing.map((f) => `[${f.state}] ${f.label} ${f.ratio}:1 < ${f.min}:1`)).toEqual([]);
  });
}
