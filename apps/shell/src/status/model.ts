import type { GlyphMode } from "../icons/MorphGlyph.tsx";
import { formatElapsed } from "./format.ts";
import { KINDS, reasonOf, specOf, type Glyph, type KindId, type Spec, type StatusKey } from "./registry.ts";

export type Placement = "dot" | "icon" | "label" | "row";

/** Spinner stops rotating after 60 s in view (states.md §4). */
export const LONG_TASK_MS = 60_000;

export const GLYPH_SIZE: Readonly<Record<Placement, number>> = {
  dot: 12,
  icon: 16,
  label: 14,
  row: 16,
};

export interface ResolvedStatusPresentation {
  readonly visible: boolean;
  readonly kind: KindId;
  readonly cssVar: string;
  readonly glyph: Glyph | null;
  readonly label: string | null;
  readonly reasonText: string | null;
  readonly elapsedText: string | null;
  readonly fullText: string;
  readonly mode: GlyphMode;
  readonly size: number;
}

/** The next elapsed-ms mark that changes rendered output (showAfterMs, after.ms, 60 s, minutes). */
export function nextStatusMark(spec: Spec, elapsedMs: number): number | null {
  const marks: number[] = [];
  if (spec.showAfterMs !== undefined) marks.push(spec.showAfterMs);
  if (spec.after !== undefined) marks.push(spec.after.ms);
  if (spec.kind === "active") {
    marks.push(elapsedMs < LONG_TASK_MS ? LONG_TASK_MS : (Math.floor(elapsedMs / 60_000) + 1) * 60_000);
  }
  const upcoming = marks.filter((m) => m > elapsedMs);
  return upcoming.length > 0 ? Math.min(...upcoming) : null;
}

export function resolveStatusPresentation(
  status: StatusKey,
  placement: Placement,
  elapsedMs: number,
  reason: string | undefined,
  reducedMotion: boolean,
): ResolvedStatusPresentation {
  const spec = specOf(status);
  const kind = KINDS[spec.kind];
  const size = GLYPH_SIZE[placement];

  if (spec.label === null) {
    return {
      visible: false,
      kind: spec.kind,
      cssVar: kind.cssVar,
      glyph: null,
      label: null,
      reasonText: null,
      elapsedText: null,
      fullText: "",
      mode: "still",
      size,
    };
  }
  if (spec.showAfterMs !== undefined && elapsedMs < spec.showAfterMs) {
    return {
      visible: false,
      kind: spec.kind,
      cssVar: kind.cssVar,
      glyph: spec.glyph,
      label: spec.label,
      reasonText: null,
      elapsedText: null,
      fullText: "",
      mode: "still",
      size,
    };
  }

  const label = spec.after !== undefined && elapsedMs >= spec.after.ms ? spec.after.label : spec.label;
  const active = spec.kind === "active";
  const isLong = active && elapsedMs >= LONG_TASK_MS;
  const mode: GlyphMode = !active || isLong ? "still" : reducedMotion ? "breathe" : "spin";
  const reasonCode = reason ?? spec.defaultReason;
  const reasonText = reasonCode !== undefined ? reasonOf(reasonCode) || null : null;
  const elapsedText = isLong ? formatElapsed(elapsedMs) : null;
  const fullText = [label, reasonText, elapsedText].filter((part): part is string => part !== null).join("，");
  const visible = !((placement === "dot" || placement === "icon") && spec.glyph === null);

  return {
    visible,
    kind: spec.kind,
    cssVar: kind.cssVar,
    glyph: spec.glyph,
    label,
    reasonText,
    elapsedText,
    fullText,
    mode,
    size,
  };
}
