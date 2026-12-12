import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { WORK_SURFACES } from "../src/review/work-surface-states.ts";

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

interface ColorSample {
  readonly kind: "text" | "non-text";
  readonly min: number;
  readonly label: string;
  readonly state: string;
  readonly fg: Rgb;
  readonly bg: Rgb;
}

function linearize(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return Math.floor(((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)) * 100) / 100;
}

function collectDomSamples(stateLabel: string): ColorSample[] {
  // The whole body, not just the stage: dialogs and sheets render in portals outside it.
  const root = document.body;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (ctx === null) throw new Error("2d canvas context unavailable");

  const rgba = (css: string): Rgba => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, (d[3] ?? 0) / 255];
  };

  const backdrop = (el: Element): Rgb => {
    const stack: Element[] = [];
    for (let cur: Element | null = el; cur !== null; cur = cur.parentElement) stack.push(cur);
    stack.reverse();
    let r = 255;
    let g = 255;
    let b = 255;
    const layer = (bg: Rgba, opacity: number): void => {
      const a = bg[3] * opacity;
      if (a <= 0) return;
      r = bg[0] * a + r * (1 - a);
      g = bg[1] * a + g * (1 - a);
      b = bg[2] * a + b * (1 - a);
    };
    for (const node of stack) {
      layer(rgba(getComputedStyle(node).backgroundColor), 1);
      // Fills painted by an absolutely positioned ::before (HeroUI's checked checkbox) sit under the content.
      const before = getComputedStyle(node, "::before");
      if (before.content !== "none" && before.position === "absolute") {
        layer(rgba(before.backgroundColor), Number(before.opacity));
      }
    }
    return [r, g, b];
  };

  const pushSample = (out: ColorSample[], el: Element, kind: "text" | "non-text", min: number, label: string): void => {
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") return;
    let opacity = 1;
    for (let cur: Element | null = el; cur !== null; cur = cur.parentElement) {
      opacity *= Number(getComputedStyle(cur).opacity);
      // WCAG 1.4.3 / 1.4.11 exempt inactive components; HeroUI marks them with data-disabled.
      // `inert` content is not exempt: terminal cards (expired, superseded) must stay readable.
      if (
        cur.getAttribute("aria-disabled") === "true" ||
        cur.hasAttribute("disabled") ||
        cur.getAttribute("data-disabled") === "true"
      ) {
        return;
      }
    }
    if (opacity < 0.05) return;
    const fgRaw = rgba(cs.color);
    const alpha = fgRaw[3] * opacity;
    const bg = backdrop(el);
    const fg: Rgb = [
      fgRaw[0] * alpha + bg[0] * (1 - alpha),
      fgRaw[1] * alpha + bg[1] * (1 - alpha),
      fgRaw[2] * alpha + bg[2] * (1 - alpha),
    ];
    out.push({ kind, min, label, state: stateLabel, fg, bg });
  };

  const samples: ColorSample[] = [];
  const seen = new Set<Element>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const el = node.parentElement;
    const text = node.textContent?.trim() ?? "";
    if (el === null || seen.has(el) || text.length === 0) continue;
    if (el.closest(".sr-only") !== null) continue;
    seen.add(el);
    const cs = getComputedStyle(el);
    const size = Number.parseFloat(cs.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
    pushSample(samples, el, "text", large ? 3 : 4.5, `"${text.slice(0, 28)}" <${el.tagName.toLowerCase()}>`);
  }
  for (const svg of root.querySelectorAll("svg")) {
    if (svg.closest(".spinner") !== null || svg.closest(".sr-only") !== null) continue;
    const slot =
      svg.closest("[data-slot]")?.getAttribute("data-slot") ?? svg.parentElement?.tagName.toLowerCase() ?? "svg";
    pushSample(samples, svg, "non-text", 3, `icon in ${slot}`);
  }
  return samples;
}

/** The catalogue page and container of one declared state (approval-card uses its own harness). */
function pageOf(entry: (typeof WORK_SURFACES)[number], state: string, scheme: string) {
  if (entry.harness === "approval") {
    return state === "queued"
      ? { url: `/?demo=approval-queue&theme=${scheme}`, container: "approval-demo-queue" }
      : { url: `/?demo=approval-states&state=${state}&theme=${scheme}`, container: "approval-demo-state" };
  }
  return {
    url: `/?demo=surface&surface=${entry.surface}&state=${state}&theme=${scheme}&motion=reduced`,
    container: "work-surface-stage",
  };
}

/** What this gate walks. Narrowing it (e.g. to DEMO_SURFACES) must fail the completeness test. */
const CONTRAST_INVENTORY: readonly (typeof WORK_SURFACES)[number][] = WORK_SURFACES;

// Independent of the inventory above: every design/screens surface with a States table, and every
// state the shared table declares for it (review round 2, contrast inventory completeness).
test("work-surfaces contrast · inventory covers every screen and every declared state", () => {
  const screensDir = path.resolve(import.meta.dirname, "../../../design/screens");
  // Screens of other changes (the conversation surface ships with the conversation change, not C14).
  const notC14 = new Set(["conversation"]);
  const screens = readdirSync(screensDir).filter((dir) => {
    if (notC14.has(dir)) return false;
    const spec = path.join(screensDir, dir, "spec.md");
    return existsSync(spec) && /^## States$/m.test(readFileSync(spec, "utf8"));
  });
  expect(CONTRAST_INVENTORY.map((e) => e.surface).toSorted()).toEqual(screens.toSorted());
  for (const entry of WORK_SURFACES) {
    const walked = CONTRAST_INVENTORY.find((e) => e.surface === entry.surface);
    expect(walked?.states.map((s) => s.id)).toEqual(entry.states.map((s) => s.id));
  }
});

// Every declared state of every surface in the shared table, approval-card included (task 7.3,
// review finding 12), light and dark, one test per surface.
for (const entry of CONTRAST_INVENTORY) {
  for (const scheme of ["light", "dark"] as const) {
    test(`work-surfaces contrast · ${entry.surface} · ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      const allSamples: ColorSample[] = [];

      for (const { id: state } of entry.states) {
        const { url, container } = pageOf(entry, state, scheme);
        await page.goto(url);
        await page.waitForSelector('html[data-ready="true"]');
        // The demo is a lazy chunk: data-ready can precede its first render.
        await expect(page.getByTestId(container)).not.toBeEmpty();
        const samples = await page.evaluate(collectDomSamples, `${entry.surface}:${state}`);
        expect(samples.length, `${entry.surface}:${state} has no text to sample`).toBeGreaterThan(0);
        allSamples.push(...samples);
      }

      const failing = allSamples
        .map((s) => ({ state: s.state, label: s.label, min: s.min, ratio: contrastRatio(s.fg, s.bg) }))
        .filter((r) => r.ratio < r.min);

      expect(failing.map((f) => `[${f.state}] ${f.label} ${f.ratio}:1 < ${f.min}:1`)).toEqual([]);
    });
  }
}
