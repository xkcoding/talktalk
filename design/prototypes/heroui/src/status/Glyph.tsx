/* Glyphs for status (StatusIndicator) and UI icons (<Icon>, src/icons/). Lucide IconNodes come from the one icon
 * table (system/icons.ts NODES, copied from the pinned lucide; status glyphs and icons.json icons share it);
 * the morph is morphicons (pinned in design/package.json), ADR 0001 M1-E1: icon morphs only, iconMorph spring
 * (motion.json, settles ≤ 400 ms), reduced motion → jump (reducedMotion "user" follows the OS).
 * Stroke: rendered px per size token (icons.json `stroke`: 14 → 1.25, 16 → 1.5, 20 → 1.75), so line weight follows
 * the text beside it; status glyphs take the token at or below their size (a 12 px dot uses the 14 px value).
 * Rotation, breathing and the typing dots are CSS (status.css); this file only switches modes and settles the
 * rotation upright when a spinner stops (states.md §6.4). */
import { useLayoutEffect, useRef } from "react";
import { canonicalD, createMorph, type Morph } from "morphicons/dom";
import { ICON_SIZES, NODES, STROKE_PX, type NodeName } from "../../../../system/icons.ts";
import { iconMorph, springs } from "../../../../system/motion.ts";

/** spin: rotating (active, visible, < 60 s) · breathe: reduced-motion spinner · still: upright, no loop. */
export type GlyphMode = "spin" | "breathe" | "still";

export const iconSpring = () => ({ stiffness: iconMorph.stiffness, damping: iconMorph.damping });
export const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** strokeWidth on the 24 grid that renders the size token's stroke (CSS px) at `size`. */
export function strokeFor(size: number): number {
  const token = [...ICON_SIZES].reverse().find((s) => s <= size) ?? ICON_SIZES[0];
  return Math.round(((STROKE_PX[token] * 24) / size) * 1000) / 1000;
}

type MorphGlyphProps = {
  name: NodeName;
  size: number;
  /** Status motion (spin / breathe / still); UI icons stay still. */
  mode?: GlyphMode;
  paused?: boolean;
  /** Whether a change from → to morphs; otherwise it swaps (morphicons `set`). Default: every change morphs. */
  canMorph?: (from: NodeName, to: NodeName) => boolean;
  className?: string;
  /** Rendered as data-icon (UI icons: the current name, for tests and the catalogue). */
  tag?: string;
};

/** A persistent morphing glyph: the same <path> survives name changes and morphs (or swaps) to the next glyph. */
export function MorphGlyph({ name, size, mode = "still", paused = false, canMorph, className = "status__glyph", tag }: MorphGlyphProps) {
  const svg = useRef<SVGSVGElement>(null);
  const path = useRef<SVGPathElement>(null);
  const morph = useRef<Morph | null>(null);
  const shown = useRef<NodeName>(name);
  // React renders the first glyph only; morphicons owns `d` afterwards (a changing prop would flash the target).
  const initialD = useRef(canonicalD(NODES[name])).current;

  useLayoutEffect(() => {
    morph.current = createMorph(path.current!, NODES[name], { reducedMotion: "user", strokeWidth: strokeFor(size) });
    return () => morph.current?.destroy();
  }, []); // created once; later names morph (below)

  // Mode is applied here, not in JSX: the rotation angle must be read before the animation is removed,
  // so a spinner that resolves settles upright from where it was instead of snapping.
  useLayoutEffect(() => {
    const el = svg.current!;
    const was = el.dataset.motion;
    const angle = was === "spin" && mode !== "spin" ? getComputedStyle(el).transform : "none";
    el.dataset.motion = mode;
    if (angle !== "none" && !prefersReducedMotion()) {
      el.animate([{ transform: angle }, { transform: "rotate(0deg)" }], { duration: springs.enter.runMs, easing: springs.enter.css });
    }
  }, [mode]);

  useLayoutEffect(() => {
    if (shown.current === name || !morph.current) return;
    if (!canMorph || canMorph(shown.current, name)) morph.current.morphTo(NODES[name], iconSpring());
    else morph.current.set(NODES[name]);
    shown.current = name;
  }, [name]);

  return (
    <svg
      ref={svg}
      className={className}
      data-icon={tag}
      data-paused={paused || undefined}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeFor(size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path ref={path} d={initialD} />
    </svg>
  );
}

/** A static glyph (risk tiers, the kinds legend). */
export function StaticGlyph({ name, size }: { name: NodeName; size: number }) {
  return (
    <svg className="status__glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeFor(size)} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={canonicalD(NODES[name])} />
    </svg>
  );
}

/** Typing dots: only "a reply is being written in that conversation" (states.md §6.2). */
export function TypingGlyph({ mode, paused, size }: { mode: GlyphMode; paused: boolean; size: number }) {
  return (
    <span className="status__typing" data-motion={mode} data-paused={paused || undefined} style={{ width: size, height: size }} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}
