/**
 * WCAG 2.2 AA contrast gate for every palette × scheme of the HeroUI prototype.
 * Run from design/: bunx playwright test -c prototypes/heroui/playwright.config.ts contrast
 *
 * 1. As rendered (DOM walk): on three screen states (streaming + pending approval, trace expanded +
 *    approval details, idle + New divider + suggestions), every visible text node and every icon is
 *    measured against the backgrounds actually painted under it. The text colour is resolved by
 *    WebKit (var(), color-mix(), oklch), translucent layers are composited bottom-up through the
 *    ancestor chain, ancestor opacity fades the foreground. Disabled controls and screen-reader-only
 *    text are exempt (WCAG 1.4.3). Text ≥ 4.5:1 (≥ 3:1 at 24 px, or 18.66 px bold); icons ≥ 3:1.
 * 2. Tokens: focus ring vs background / surface / surface-secondary ≥ 3:1; the placeholder ≥ 4.5:1.
 * 3. Distinctness (OKLab ΔE, composited on the card surface): primary vs the external and
 *    irreversible tiers, the two tiers (text and fill), primary vs success, syntax function vs syntax type.
 *
 * 4. Status colours (states.md §8), product theme only (warm-coral, light and dark): every `--status-<kind>-fg`
 *    alias from the registry (system/status.json `kinds`) against every surface a status can sit on, text ≥ 4.5:1
 *    and glyph ≥ 3:1; plus the as-rendered walk (1.) over the state catalogue (states.html), which draws every
 *    state in every placement, the kinds legend and the risk chips.
 *
 * Results: baseline/palettes/<id>/contrast-<scheme>.json and, for warm-coral, status-contrast-<scheme>.json;
 * `bun scripts/contrast-table.ts` prints the table.
 */
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PALETTE_IDS, PRODUCT_PALETTE } from "../src/palettes";
import { KINDS } from "../../../system/status.ts";

const OUT = join(import.meta.dirname, "..", "baseline", "palettes");
const STATES = [
  { name: "streaming", query: "state=streaming&approval=pending" },
  { name: "trace-expanded", query: "state=trace-expanded&approval=pending-expanded" },
  { name: "idle", query: "state=idle&approval=pending" },
];

type Row = { kind: "text" | "non-text"; ratio: number; min: number; label: string; state?: string };

/** Runs in the page. Shared colour helpers are defined inside so the function is self-contained. */
function measure(): Row[] {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const rgba = (css: string): number[] => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const lum = ([r, g, b]: number[]) => {
    const c = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return Math.floor(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  };
  const backdrop = (el: Element): number[] => {
    const layers: number[][] = [];
    for (let n: Element | null = el; n; n = n.parentElement) {
      const c = rgba(getComputedStyle(n).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 0.999) break;
    }
    let bg = [255, 255, 255];
    for (const l of layers.reverse()) bg = over(l, bg);
    return bg;
  };
  const fade = (el: Element) => {
    let o = 1;
    for (let n: Element | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
    return o;
  };
  const exempt = (el: Element) => {
    if (el.closest('[disabled], [data-disabled="true"], [aria-disabled="true"], [aria-label="配色控制"], .caret')) return true;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return true; // sr-only, collapsed panels
    const cs = getComputedStyle(el);
    if (cs.visibility !== "visible" || cs.display === "none" || fade(el) < 0.05) return true;
    // Inside a collapsed panel (zero-height clipping ancestor, e.g. a closed Disclosure / Accordion).
    for (let n = el.parentElement; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.overflow !== "visible" && n.getBoundingClientRect().height <= 1) return true;
    }
    return false;
  };
  const describe = (el: Element, text: string) => {
    const cls = (el.getAttribute("class") ?? "").split(/\s+/).filter((c) => /^(text-|chip|kbd|button|badge|card|avatar|bg-|token|shiki)/.test(c)).slice(0, 3).join(".");
    return `"${text.trim().slice(0, 28)}" <${el.tagName.toLowerCase()}${cls ? "." + cls : ""}>`;
  };

  const rows: Row[] = [];
  const seen = new Set<Element>();
  const walker = document.createTreeWalker(document.getElementById("root")!, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const el = t.parentElement;
    if (!el || seen.has(el) || !t.textContent?.trim() || exempt(el)) continue;
    seen.add(el);
    const cs = getComputedStyle(el);
    const fg = rgba(cs.color);
    fg[3] *= fade(el);
    const bg = backdrop(el);
    const size = parseFloat(cs.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
    rows.push({ kind: "text", ratio: ratio(over(fg, bg), bg), min: large ? 3 : 4.5, label: describe(el, t.textContent) });
  }
  // Text in form fields (values are not text nodes).
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("#root input, #root textarea")) {
    if (exempt(el) || !el.value) continue;
    const fg = rgba(getComputedStyle(el).color);
    const bg = backdrop(el);
    rows.push({ kind: "text", ratio: ratio(over(fg, bg), bg), min: 4.5, label: describe(el, el.value) });
  }
  // Icons (<Icon> and status glyphs: Lucide data drawn by morphicons, painted with currentColor).
  for (const svg of document.querySelectorAll("#root svg")) {
    if (exempt(svg) || svg.closest(".spinner")) continue;
    const fg = rgba(getComputedStyle(svg).color);
    fg[3] *= fade(svg);
    const bg = backdrop(svg);
    const host = svg.closest("button, [role=button], a")?.getAttribute("aria-label") ?? svg.parentElement?.textContent ?? "";
    rows.push({ kind: "non-text", ratio: ratio(over(fg, bg), bg), min: 3, label: `icon ${describe(svg.parentElement ?? svg, host)}` });
  }
  return rows;
}

type Distinct = { label: string; deltaE: number; min: number };

/** Token checks, resolved on <html> in the page. */
function tokens(): { rows: Row[]; distinct: Distinct[]; hex: Record<string, string> } {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const probe = document.createElement("span");
  document.body.append(probe);
  const resolve = (expr: string) => {
    probe.style.color = "";
    probe.style.color = expr;
    if (!probe.style.color) throw new Error(`invalid colour: ${expr}`);
    return getComputedStyle(probe).color;
  };
  const at = (stack: string[]) => {
    ctx.clearRect(0, 0, 1, 1);
    for (const layer of stack) {
      ctx.fillStyle = resolve(layer);
      ctx.fillRect(0, 0, 1, 1);
    }
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
  };
  const lum = ([r, g, b]: number[]) => {
    const c = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return Math.floor(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  };
  const oklab = ([r, g, b]: number[]) => {
    const c = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const [R, G, B] = [c(r), c(g), c(b)];
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  const pair = (label: string, fg: string, bg: string[], min: number): Row => {
    const b = at(bg);
    return { kind: min === 3 ? "non-text" : "text", ratio: ratio(at([...bg, fg]), b), min, label };
  };
  const rows: Row[] = [
    pair("focus ring · background", "var(--focus)", ["var(--background)"], 3),
    pair("focus ring · surface", "var(--focus)", ["var(--background)", "var(--surface)"], 3),
    pair("focus ring · surface-secondary", "var(--focus)", ["var(--background)", "var(--surface-secondary)"], 3),
    pair("placeholder · composer", "var(--field-placeholder)", ["var(--background)", "var(--surface)"], 4.5),
  ];
  const card = ["var(--background)", "var(--surface)"];
  const dE = (label: string, a: string, b: string, min: number): Distinct => {
    const [x, y] = [oklab(at([...card, a])), oklab(at([...card, b]))];
    return { label, deltaE: Math.round(Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) * 1000) / 1000, min };
  };
  const distinct = [
    dE("primary fill ≠ external tier fill", "var(--accent)", "var(--warning)", 0.12),
    dE("primary fill ≠ irreversible tier fill", "var(--accent)", "var(--danger)", 0.12),
    dE("focus ring ≠ external tier text", "var(--focus)", "var(--warning-soft-foreground)", 0.1),
    dE("focus ring ≠ irreversible tier text", "var(--focus)", "var(--danger-soft-foreground)", 0.1),
    dE("tinted text ≠ external tier text", "var(--accent-soft-foreground)", "var(--warning-soft-foreground)", 0.1),
    dE("tinted text ≠ irreversible tier text", "var(--accent-soft-foreground)", "var(--danger-soft-foreground)", 0.1),
    dE("external ≠ irreversible tier text", "var(--warning-soft-foreground)", "var(--danger-soft-foreground)", 0.07),
    dE("external ≠ irreversible tier fill", "var(--warning)", "var(--danger)", 0.12),
    dE("tinted text ≠ success text", "var(--accent-soft-foreground)", "var(--success-soft-foreground)", 0.05),
    dE("syntax function ≠ syntax type", "var(--code-fn)", "var(--code-type)", 0.1),
  ];
  const hexOf = (expr: string) => "#" + at([expr]).map((x) => x.toString(16).padStart(2, "0")).join("");
  const hex = { primary: hexOf("var(--accent)"), primaryLabel: hexOf("var(--accent-foreground)"), focus: hexOf("var(--focus)"), bubble: hexOf("var(--bubble)"), bubbleLabel: hexOf("var(--bubble-foreground)") };
  probe.remove();
  return { rows, distinct, hex };
}

async function open(page: Page, query: string) {
  await page.goto(`/?${query}`);
  await page.waitForSelector("html[data-ready]");
  await page.waitForTimeout(400); // RAC table second pass, enter transitions
}

for (const id of PALETTE_IDS) {
  for (const scheme of ["light", "dark"] as const) {
    test(`contrast · ${id} · ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      const rows: Row[] = [];
      for (const s of STATES) {
        await open(page, `${s.query}&palette=${id}&theme=${scheme}`);
        await expect(page.locator("html")).toHaveAttribute("data-palette", id);
        for (const r of await page.evaluate(measure)) rows.push({ ...r, state: s.name });
      }
      const t = await page.evaluate(tokens);
      rows.push(...t.rows.map((r) => ({ ...r, state: "tokens" })));

      const worst = (kind: Row["kind"]) => rows.filter((r) => r.kind === kind).reduce((a, b) => (b.ratio / b.min < a.ratio / a.min ? b : a));
      const failing = rows.filter((r) => r.ratio < r.min);
      const distinctFailing = t.distinct.filter((d) => d.deltaE < d.min);
      const result = { palette: id, scheme, hex: t.hex, checked: rows.length, worstText: worst("text"), worstNonText: worst("non-text"), failing, distinct: t.distinct };
      mkdirSync(join(OUT, id), { recursive: true });
      writeFileSync(join(OUT, id, `contrast-${scheme}.json`), JSON.stringify(result, null, 2) + "\n");

      console.log(`\n${id} · ${scheme}: ${rows.length} checks, worst text ${result.worstText.ratio}:1 (${result.worstText.label}), worst non-text ${result.worstNonText.ratio}:1 (${result.worstNonText.label})`);
      for (const f of failing) console.log(`  FAIL ${f.ratio.toFixed(2)} < ${f.min}  [${f.state}] ${f.label}`);
      for (const d of t.distinct) console.log(`  ${d.deltaE >= d.min ? "ok  " : "FAIL"} ΔE ${d.deltaE.toFixed(3)} ≥ ${d.min}  ${d.label}`);
      expect(failing.map((f) => `[${f.state}] ${f.label} ${f.ratio}:1 < ${f.min}:1`)).toEqual([]);
      expect(distinctFailing.map((d) => `${d.label} ΔE ${d.deltaE} < ${d.min}`)).toEqual([]);
    });
  }
}

/* ── Status colours (states.md §8) ─────────────────────────────── */

/** Surfaces a status can sit on, as composited stacks (bottom first), with where they occur. */
const STATUS_SURFACES: Record<string, string[]> = {
  "background (thread, title bar, receipts)": ["var(--background)"],
  "background-secondary (rail)": ["var(--background)", "var(--background-secondary)"],
  "default (selected rail row)": ["var(--background)", "var(--background-secondary)", "var(--default)"],
  "default-soft (title capsule)": ["var(--background)", "var(--default-soft)"],
  "surface (cards, composer, lists)": ["var(--background)", "var(--surface)"],
  "surface-secondary (trace detail, banner)": ["var(--background)", "var(--surface-secondary)"],
  "surface-secondary on surface (block inside a card)": ["var(--background)", "var(--surface)", "var(--surface-secondary)"],
  "overlay (tooltip)": ["var(--background)", "var(--overlay)"],
};

/** Runs in the page: every status alias on every surface, text and glyph thresholds. */
function statusTokens(arg: { kinds: { id: string; cssVar: string; glyph: boolean }[]; surfaces: Record<string, string[]> }): Row[] {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const probe = document.createElement("span");
  document.body.append(probe);
  const resolve = (expr: string) => {
    probe.style.color = "";
    probe.style.color = expr;
    const c = getComputedStyle(probe).color;
    if (!probe.style.color || !c) throw new Error(`invalid colour: ${expr}`);
    return c;
  };
  const at = (stack: string[]) => {
    ctx.clearRect(0, 0, 1, 1);
    for (const layer of stack) {
      ctx.fillStyle = resolve(layer);
      ctx.fillRect(0, 0, 1, 1);
    }
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
  };
  const lum = ([r, g, b]: number[]) => {
    const c = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return Math.floor(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  };
  const rows: Row[] = [];
  for (const k of arg.kinds) {
    // The alias must resolve (declared in the theme block) and differ from transparent.
    resolve(`var(${k.cssVar})`);
    for (const [surface, stack] of Object.entries(arg.surfaces)) {
      const r = ratio(at([...stack, `var(${k.cssVar})`]), at(stack));
      rows.push({ kind: "text", ratio: r, min: 4.5, label: `${k.cssVar} text · ${surface}` });
      if (k.glyph) rows.push({ kind: "non-text", ratio: r, min: 3, label: `${k.cssVar} glyph · ${surface}` });
    }
  }
  probe.remove();
  return rows;
}

for (const scheme of ["light", "dark"] as const) {
  test(`status contrast · ${PRODUCT_PALETTE} · ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const kinds = Object.values(KINDS).map((k) => ({ id: k.cssVar, cssVar: k.cssVar, glyph: k.glyph !== null }));
    await page.goto(`/states.html?palette=${PRODUCT_PALETTE}&theme=${scheme}`);
    await page.waitForSelector("html[data-ready]");
    await expect(page.locator("html")).toHaveAttribute("data-palette", PRODUCT_PALETTE);
    await page.waitForTimeout(1200); // timing examples settle (reconnecting appears after 1 s)
    const tokenRows = (await page.evaluate(statusTokens, { kinds, surfaces: STATUS_SURFACES })).map((r) => ({ ...r, state: "status tokens" }));
    const rendered = (await page.evaluate(measure)).map((r) => ({ ...r, state: "state catalogue" }));
    const rows = [...tokenRows, ...rendered];
    // Every status colour is exercised on the catalogue page (one rendered text row per kind at least).
    expect(new Set(rendered.filter((r) => r.kind === "text").map((r) => r.label)).size).toBeGreaterThan(50);

    const failing = rows.filter((r) => r.ratio < r.min);
    const worst = (kind: Row["kind"], list: Row[]) => list.filter((r) => r.kind === kind).reduce((a, b) => (b.ratio / b.min < a.ratio / a.min ? b : a));
    const perAlias = Object.fromEntries(
      kinds.map((k) => {
        const mine = tokenRows.filter((r) => r.label.startsWith(`${k.cssVar} text`));
        return [k.cssVar, mine.reduce((a, b) => (b.ratio < a.ratio ? b : a)).ratio];
      }),
    );
    const result = { palette: PRODUCT_PALETTE, scheme, checked: rows.length, minTextRatioPerAlias: perAlias, worstToken: worst("text", tokenRows), worstRendered: worst("text", rendered), failing, tokens: tokenRows };
    mkdirSync(join(OUT, PRODUCT_PALETTE), { recursive: true });
    writeFileSync(join(OUT, PRODUCT_PALETTE, `status-contrast-${scheme}.json`), JSON.stringify(result, null, 2) + "\n");
    console.log(`\nstatus · ${PRODUCT_PALETTE} · ${scheme}: ${rows.length} checks (${tokenRows.length} token pairs over ${Object.keys(STATUS_SURFACES).length} surfaces, ${rendered.length} rendered on the catalogue)`);
    for (const [v, r] of Object.entries(perAlias)) console.log(`  ${v.padEnd(26)} min ${r.toFixed(2)}:1`);
    for (const f of failing) console.log(`  FAIL ${f.ratio.toFixed(2)} < ${f.min}  [${f.state}] ${f.label}`);
    expect(failing.map((f) => `[${f.state}] ${f.label} ${f.ratio}:1 < ${f.min}:1`)).toEqual([]);
  });
}
