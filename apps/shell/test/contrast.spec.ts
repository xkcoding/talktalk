import { expect, test } from "@playwright/test";

import { KINDS } from "../../../design/system/status.ts";

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

interface ColorSample {
  kind: "text" | "non-text";
  min: number;
  label: string;
  state: string;
  fg: Rgb;
  bg: Rgb;
}

interface ContrastRow {
  kind: "text" | "non-text";
  ratio: number;
  min: number;
  label: string;
  state: string;
}

const STATUS_SURFACES: Record<string, readonly string[]> = {
  "background (thread, title bar, receipts)": ["var(--background)"],
  "background-secondary (rail)": ["var(--background)", "var(--background-secondary)"],
  "default (selected rail row)": ["var(--background)", "var(--background-secondary)", "var(--default)"],
  "default-soft (title capsule)": ["var(--background)", "var(--default-soft)"],
  "surface (cards, composer, lists)": ["var(--background)", "var(--surface)"],
  "surface-secondary (trace detail, banner)": ["var(--background)", "var(--surface-secondary)"],
  "surface-secondary on surface (block inside a card)": [
    "var(--background)",
    "var(--surface)",
    "var(--surface-secondary)",
  ],
  "overlay (tooltip)": ["var(--background)", "var(--overlay)"],
};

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

function evaluateSamples(samples: readonly ColorSample[]): ContrastRow[] {
  return samples.map((sample) => ({
    kind: sample.kind,
    min: sample.min,
    label: sample.label,
    state: sample.state,
    ratio: contrastRatio(sample.fg, sample.bg),
  }));
}

interface StatusTokenArg {
  kinds: { cssVar: string; glyph: boolean }[];
  surfaces: Record<string, readonly string[]>;
}

function collectTokenSamples(arg: StatusTokenArg): ColorSample[] {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (ctx === null) throw new Error("2d canvas context unavailable");
  const probe = document.createElement("span");
  document.body.append(probe);

  const resolve = (expr: string): string => {
    probe.style.color = "";
    probe.style.color = expr;
    const computed = getComputedStyle(probe).color;
    if (!probe.style.color || !computed) throw new Error(`invalid colour: ${expr}`);
    return computed;
  };
  const composite = (stack: readonly string[]): Rgb => {
    ctx.clearRect(0, 0, 1, 1);
    for (const layer of stack) {
      ctx.fillStyle = resolve(layer);
      ctx.fillRect(0, 0, 1, 1);
    }
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
  };
  const addPair = (out: ColorSample[], label: string, fg: string, bg: readonly string[], min: number): void => {
    out.push({
      kind: min === 3 ? "non-text" : "text",
      min,
      label,
      state: "tokens",
      fg: composite([...bg, fg]),
      bg: composite(bg),
    });
  };

  const samples: ColorSample[] = [];
  addPair(samples, "focus ring · background", "var(--focus)", ["var(--background)"], 3);
  addPair(samples, "focus ring · surface", "var(--focus)", ["var(--background)", "var(--surface)"], 3);
  addPair(
    samples,
    "focus ring · surface-secondary",
    "var(--focus)",
    ["var(--background)", "var(--surface-secondary)"],
    3,
  );
  addPair(samples, "placeholder · composer", "var(--field-placeholder)", ["var(--background)", "var(--surface)"], 4.5);

  for (const kind of arg.kinds) {
    resolve(`var(${kind.cssVar})`);
    for (const [surface, stack] of Object.entries(arg.surfaces)) {
      const fg = composite([...stack, `var(${kind.cssVar})`]);
      const bg = composite(stack);
      samples.push({ kind: "text", min: 4.5, label: `${kind.cssVar} text · ${surface}`, state: "tokens", fg, bg });
      if (kind.glyph) {
        samples.push({ kind: "non-text", min: 3, label: `${kind.cssVar} glyph · ${surface}`, state: "tokens", fg, bg });
      }
    }
  }
  probe.remove();
  return samples;
}

function collectDomSamples(stateLabel: string): ColorSample[] {
  const root = document.getElementById("root");
  if (root === null) return [];
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (ctx === null) throw new Error("2d canvas context unavailable");

  const rgba = (css: string): Rgba => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgb(0, 0, 0)";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, (d[3] ?? 0) / 255];
  };
  const backdrop = (el: Element): Rgb => {
    const layers: Rgba[] = [];
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      const c = rgba(getComputedStyle(node).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 0.999) break;
    }
    let bg: Rgb = [255, 255, 255];
    for (const layer of layers.toReversed()) {
      bg = [
        layer[0] * layer[3] + bg[0] * (1 - layer[3]),
        layer[1] * layer[3] + bg[1] * (1 - layer[3]),
        layer[2] * layer[3] + bg[2] * (1 - layer[3]),
      ];
    }
    return bg;
  };
  const pushSample = (out: ColorSample[], el: Element, kind: "text" | "non-text", min: number, label: string): void => {
    let opacity = 1;
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity);
    }
    if (el.closest('[disabled], [data-disabled="true"], [aria-disabled="true"], .caret')) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    const cs = getComputedStyle(el);
    if (cs.visibility !== "visible" || cs.display === "none" || opacity < 0.05) return;
    for (let node = el.parentElement; node !== null; node = node.parentElement) {
      const s = getComputedStyle(node);
      if (s.overflow !== "visible" && node.getBoundingClientRect().height <= 1) return;
    }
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
    seen.add(el);
    const cs = getComputedStyle(el);
    const size = Number.parseFloat(cs.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
    pushSample(samples, el, "text", large ? 3 : 4.5, `"${text.slice(0, 28)}" <${el.tagName.toLowerCase()}>`);
  }
  for (const svg of root.querySelectorAll("svg")) {
    if (svg.closest(".spinner") !== null) continue;
    pushSample(samples, svg, "non-text", 3, `icon <${svg.parentElement?.tagName.toLowerCase() ?? "svg"}>`);
  }
  return samples;
}

for (const scheme of ["light", "dark"] as const) {
  test(`product contrast · warm-coral · ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.goto(`/?theme=${scheme}`);
    await page.waitForSelector("html[data-ready]");
    const expectedTheme = scheme === "dark" ? "warm-coral-dark" : "warm-coral";
    await expect(page.locator("html")).toHaveAttribute("data-theme", expectedTheme);

    const kinds = Object.values(KINDS).map((k) => ({ cssVar: k.cssVar, glyph: k.glyph !== null }));
    const tokenSamples = await page.evaluate(collectTokenSamples, { kinds, surfaces: STATUS_SURFACES });
    const frameDomSamples = await page.evaluate(collectDomSamples, "frame");

    await page.goto(`/states?theme=${scheme}`);
    await page.waitForSelector('[data-testid="state-catalogue"]');
    const catalogueDomSamples = await page.evaluate(collectDomSamples, "catalogue");

    const rows = evaluateSamples([...tokenSamples, ...frameDomSamples, ...catalogueDomSamples]);
    expect(tokenSamples.length).toBeGreaterThan(80);
    expect(catalogueDomSamples.length).toBeGreaterThan(100);

    const failing = rows.filter((r) => r.ratio < r.min);
    expect(failing.map((f) => `[${f.state}] ${f.label} ${f.ratio}:1 < ${f.min}:1`)).toEqual([]);
  });
}
