/**
 * WCAG 2.2 AA contrast gate for every direction × scheme. Run: bun run contrast
 *
 * Each pair is resolved in WebKit from the direction's real tokens: the
 * colour expressions are computed by the engine (light-dark(), color-mix(),
 * var() chains), then composited bottom-up on a canvas — so translucent
 * labels, fills and frosted surfaces are measured as they render.
 * Text ≥ 4.5:1; non-text (focus ring, glyphs on tint) ≥ 3:1.
 * Pairs cover the approval card and the conversation screen (Markdown, code
 * and trace output sit on the canvas, the composer on a card, the rail on the
 * canvas).
 *
 * Distinctness: colours that carry different meanings — the action, the
 * external and irreversible tiers, success, and the two syntax hues — must be
 * told apart by colour too (OKLab ΔE, composited on the card), so a palette
 * can never paint the action and the destructive tier the same.
 *
 * Every direction on disk is covered, palette variants (directions/<base>-<palette>) included.
 */
import { test, expect } from "@playwright/test";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const DIRS = join(import.meta.dirname, "..", "directions");
const DIRECTIONS = readdirSync(DIRS).filter((d) => existsSync(join(DIRS, d, "tokens.css"))).sort((a, b) => Number(a.includes("-")) - Number(b.includes("-")) || a.localeCompare(b));
const SCHEMES = ["light", "dark"] as const;

type Pair = [label: string, fg: string, bg: string[], min: number];
const CARD = ["var(--bg-window)", "var(--bg)", "var(--surface)"];
const CANVAS = ["var(--bg-window)", "var(--bg)"];
const kbd = (c: string) => `color-mix(in oklab, ${c}, transparent var(--kbd-fade))`;

const PAIRS: Pair[] = [
  ["text · card", "var(--fg)", CARD, 4.5],
  ["secondary · card", "var(--muted)", CARD, 4.5],
  ["text · canvas", "var(--fg)", CANVAS, 4.5],
  ["secondary · canvas", "var(--muted)", CANVAS, 4.5],
  ["secondary · title bar", "var(--muted)", [...CANVAS, "var(--titlebar-bg)"], 4.5],
  ["code · inset", "var(--fg)", [...CARD, "var(--inset-bg)"], 4.5],
  ["secondary · inset", "var(--muted)", [...CARD, "var(--inset-bg)"], 4.5],
  ["primary label · accent", "var(--accent-on)", [...CARD, "var(--accent)"], 4.5],
  ["primary hint · accent", kbd("var(--accent-on)"), [...CARD, "var(--accent)"], 4.5],
  ["button label · control", "var(--control-fg)", [...CARD, "var(--control-bg)"], 4.5],
  ["button hint · control", kbd("var(--control-fg)"), [...CARD, "var(--control-bg)"], 4.5],
  ["destructive label · control", "var(--danger-text)", [...CARD, "var(--control-bg)"], 4.5],
  ["destructive hint · control (neutral)", kbd("var(--control-fg)"), [...CARD, "var(--control-bg)"], 4.5],
  ["tier 1 word · card", "var(--risk-1)", CARD, 4.5],
  ["tier 2 word · card", "var(--risk-2)", CARD, 4.5],
  ["tier 3 word · card", "var(--risk-3)", CARD, 4.5],
  ["tier 1 chip", "var(--risk-1)", [...CARD, "var(--risk-1-fill)"], 4.5],
  ["tier 2 chip", "var(--risk-2)", [...CARD, "var(--risk-2-fill)"], 4.5],
  ["tier 3 chip", "var(--risk-3)", [...CARD, "var(--risk-3-fill)"], 4.5],
  ["success · card", "var(--success-text)", CARD, 4.5],
  ["danger · card", "var(--danger-text)", CARD, 4.5],
  ["approved glyph · tint", "var(--success-text)", [...CARD, "color-mix(in oklab, var(--success), transparent 86%)"], 3],
  ["diff added · inset", "var(--success-text)", [...CARD, "var(--inset-bg)", "color-mix(in oklab, var(--success), transparent 90%)"], 4.5],
  ["diff removed · inset", "var(--danger-text)", [...CARD, "var(--inset-bg)", "color-mix(in oklab, var(--danger), transparent 90%)"], 4.5],
  ["tinted text · card", "var(--accent-text)", CARD, 4.5],
  ["bubble", "var(--bubble-fg)", [...CANVAS, "var(--bubble-bg)"], 4.5],
  ["avatar monogram", "var(--avatar-fg)", [...CANVAS, "var(--avatar-bg)"], 4.5],
  ["focus ring · card (non-text)", "var(--accent-text)", CARD, 3],
  ["focus ring · canvas (non-text)", "var(--accent-text)", CANVAS, 3],
  // Conversation screen
  ["inline code · canvas", "var(--fg)", [...CANVAS, "var(--inset-bg)"], 4.5],
  ["code comment · canvas inset", "var(--muted)", [...CANVAS, "var(--inset-bg)"], 4.5],
  ["syntax function · canvas inset", "var(--accent-text)", [...CANVAS, "var(--inset-bg)"], 4.5],
  ["syntax type · canvas inset", "var(--warn-text)", [...CANVAS, "var(--inset-bg)"], 4.5],
  ["output pass · canvas inset", "var(--success-text)", [...CANVAS, "var(--inset-bg)"], 4.5],
  ["output fail · canvas inset", "var(--danger-text)", [...CANVAS, "var(--inset-bg)"], 4.5],
  ["table header · canvas", "var(--muted)", [...CANVAS, "var(--fill-quaternary)"], 4.5],
  ["trace fixed · canvas", "var(--success-text)", CANVAS, 4.5],
  ["trace failed / unread divider · canvas", "var(--danger-text)", CANVAS, 4.5],
  ["suggestion · control on canvas", "var(--control-fg)", [...CANVAS, "var(--control-bg)"], 4.5],
  ["pill / model label · composer", "var(--fg)", [...CARD, "var(--fill-tertiary)"], 4.5],
  ["permission icon · pill (non-text)", "var(--success-text)", [...CARD, "var(--fill-tertiary)"], 3],
  ["unread badge", "var(--bg)", [...CANVAS, "var(--fg)"], 4.5],
  ["group avatar glyph · rail (non-text)", "var(--fg)", [...CANVAS, "var(--fill-tertiary)"], 3],
  ["rail glyph · canvas (non-text)", "var(--muted)", CANVAS, 3],
];

/** Meaning pairs that must differ in colour: [label, a, b, minimum OKLab ΔE].
 *  Floors are set so the owner-approved directions pass (blend's external vs
 *  irreversible is 0.094 light; editorial's 0.070); tier chips are not compared
 *  (18 % tints are close by design; the chip's word and glyph carry the tier). */
type Distinct = [label: string, a: string, b: string, min: number];
const DISTINCT: Distinct[] = [
  ["action fill ≠ irreversible tier", "var(--accent)", "var(--risk-3)", 0.12],
  ["action fill ≠ external tier", "var(--accent)", "var(--risk-2)", 0.12],
  ["action text ≠ irreversible tier", "var(--accent-text)", "var(--risk-3)", 0.1],
  ["action text ≠ external tier", "var(--accent-text)", "var(--risk-2)", 0.1],
  ["external ≠ irreversible tier", "var(--risk-2)", "var(--risk-3)", 0.07],
  ["action text ≠ success", "var(--accent-text)", "var(--success-text)", 0.05],
  ["syntax function ≠ syntax type", "var(--accent-text)", "var(--warn-text)", 0.1],
];

for (const direction of DIRECTIONS) {
  for (const scheme of SCHEMES) {
    test(`contrast · ${direction} · ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/screens/approval-card/?direction=${direction}&state=pending`);
      await page.waitForSelector('html[data-ready="true"]');
      await expect(page.locator("html")).toHaveAttribute("data-direction", direction);
      const rows = await page.evaluate((pairs: Pair[]) => {
        const probe = document.createElement("div");
        document.body.append(probe);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const resolve = (expr: string) => {
          probe.style.color = "";
          probe.style.color = expr;
          if (!probe.style.color) throw new Error(`invalid colour expression: ${expr}`);
          return getComputedStyle(probe).color;
        };
        const paint = (css: string) => {
          ctx.fillStyle = "#010203";
          ctx.fillStyle = css;
          if (ctx.fillStyle === "#010203" && !/^#010203|rgb\(1, 2, 3\)/.test(css)) throw new Error(`canvas cannot parse ${css}`);
          ctx.fillRect(0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2]];
        };
        const lum = ([r, g, b]: number[]) => {
          const c = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
          return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
        };
        return pairs.map(([label, fg, stack, min]) => {
          ctx.clearRect(0, 0, 1, 1);
          let bg: number[] = [0, 0, 0];
          for (const layer of stack) bg = paint(resolve(layer));
          const fgPx = paint(resolve(fg));
          const [hi, lo] = [lum(fgPx), lum(bg)].sort((a, b) => b - a);
          const ratio = (hi + 0.05) / (lo + 0.05);
          return { label, ratio: Math.floor(ratio * 100) / 100, min };
        });
      }, PAIRS);
      const failing = rows.filter((r) => r.ratio < r.min);
      const worstText = Math.min(...rows.filter((r) => r.min === 4.5).map((r) => r.ratio));
      const worstNonText = Math.min(...rows.filter((r) => r.min === 3).map((r) => r.ratio));
      console.log(`\n${direction} · ${scheme}: worst text ${worstText}:1, worst non-text ${worstNonText}:1, ${rows.length - failing.length}/${rows.length} pass`);
      for (const r of rows) console.log(`  ${r.ratio >= r.min ? "ok  " : "FAIL"} ${r.ratio.toFixed(2).padStart(6)}  ≥${r.min}  ${r.label}`);
      expect(failing, failing.map((f) => `${f.label} ${f.ratio}:1 < ${f.min}:1`).join("; ")).toEqual([]);

      const distinct = await page.evaluate(([pairs, card]: [Distinct[], string[]]) => {
        const probe = document.createElement("div");
        document.body.append(probe);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const at = (stack: string[]) => {
          ctx.clearRect(0, 0, 1, 1);
          for (const layer of stack) {
            probe.style.color = "";
            probe.style.color = layer;
            ctx.fillStyle = getComputedStyle(probe).color;
            ctx.fillRect(0, 0, 1, 1);
          }
          const d = ctx.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2]];
        };
        const oklab = ([r, g, b]: number[]) => {
          const lin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
          const [R, G, B] = [lin(r), lin(g), lin(b)];
          const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
          const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
          const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
          return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
        };
        return pairs.map(([label, a, b, min]) => {
          const [A, B] = [oklab(at([...card, a])), oklab(at([...card, b]))];
          const de = Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
          return { label, de: Math.floor(de * 1000) / 1000, min };
        });
      }, [DISTINCT, CARD] as [Distinct[], string[]]);
      const apart = distinct.filter((d) => d.de < d.min);
      console.log(`  distinct (OKLab ΔE on card): worst ${Math.min(...distinct.map((d) => d.de))}`);
      for (const d of distinct) console.log(`  ${d.de >= d.min ? "ok  " : "FAIL"} ${d.de.toFixed(3).padStart(6)}  ≥${d.min}  ${d.label}`);
      expect(apart, apart.map((d) => `${d.label} ΔE ${d.de} < ${d.min}`).join("; ")).toEqual([]);
    });
  }
}
