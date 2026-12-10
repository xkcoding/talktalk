/* Shared by contrast.spec.ts and d1.spec.ts: the as-rendered WCAG walk (see contrast.spec.ts header, point 1). */
export type Row = { kind: "text" | "non-text"; ratio: number; min: number; label: string; state?: string };

/** Runs in the page. Shared colour helpers are defined inside so the function is self-contained. */
export function measure(): Row[] {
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

