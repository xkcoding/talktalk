// CSS half of the motion rule (ADR 0001 M2): oxlint does not parse CSS, so transitions and
// @keyframes that animate layout properties are found here. Self-test: test/rules.test.ts.

export interface CssFinding {
  readonly line: number;
  readonly message: string;
}

const LAYOUT = String.raw`all|height|width|top|left|right|bottom|inset[\w-]*|margin[\w-]*|padding[\w-]*|(?:min|max)-(?:height|width)|block-size|inline-size`;
const PAINT = String.raw`background(?:-color|-position|-size)?|color|border(?:-(?:top|right|bottom|left))?-color|outline-color|box-shadow|fill|stroke`;
const LAYOUT_IN_LIST = new RegExp(String.raw`(^|[\s,])(${LAYOUT})(?=$|[\s,])`, "i");
const PAINT_IN_LIST = new RegExp(String.raw`(^|[\s,])(${PAINT})(?=$|[\s,])`, "i");
const LAYOUT_PROPERTY = new RegExp(String.raw`^(${LAYOUT})$`, "i");
const PAINT_PROPERTY = new RegExp(String.raw`^(${PAINT})$`, "i");
const DECLARATION = /([\w-]+)\s*:\s*([^;{}]*)/g;

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;

/** Blanks out comments while keeping offsets (and so line numbers) intact. */
const stripComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));

function keyframeRanges(css: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const match of css.matchAll(/@keyframes\s+[\w-]+\s*\{/g)) {
    let depth = 1;
    let index = match.index + match[0].length;
    for (; index < css.length && depth > 0; index++) {
      if (css[index] === "{") depth++;
      if (css[index] === "}") depth--;
    }
    ranges.push([match.index, index]);
  }
  return ranges;
}

export function checkCssMotion(source: string): CssFinding[] {
  const css = stripComments(source);
  const keyframes = keyframeRanges(css);
  const findings: CssFinding[] = [];
  for (const match of css.matchAll(DECLARATION)) {
    const property = (match[1] ?? "").toLowerCase();
    const value = (match[2] ?? "").trim();
    const line = lineAt(css, match.index);
    if ((property === "transition" || property === "transition-property") && LAYOUT_IN_LIST.test(value)) {
      findings.push({
        line,
        message: `'${property}: ${value}' animates layout properties (ADR 0001 M1/M2). Transition only transform/opacity.`,
      });
    } else if ((property === "transition" || property === "transition-property") && PAINT_IN_LIST.test(value)) {
      findings.push({
        line,
        message: `'${property}: ${value}' animates paint properties (ADR 0001 M1). Transition only transform/opacity.`,
      });
    }
    const inKeyframes = keyframes.some(([start, end]) => match.index > start && match.index < end);
    if (inKeyframes && LAYOUT_PROPERTY.test(property)) {
      findings.push({
        line,
        message: `@keyframes animates the layout property '${property}' (ADR 0001 M2). Animate transform (translate/scale) or clip-path instead.`,
      });
    } else if (inKeyframes && PAINT_PROPERTY.test(property)) {
      findings.push({
        line,
        message: `@keyframes animates the paint property '${property}' (ADR 0001 M1). Animate transform or opacity only.`,
      });
    }
  }
  return findings;
}
