/* Status glyphs. Lucide IconNodes come from the registry (system/status.ts GLYPHS, copied from the pinned lucide);
 * the morph is morphicons (pinned in design/package.json), ADR 0001 M1-E1: icon morphs only, iconMorph spring
 * (motion.json, settles ≤ 400 ms), reduced motion → jump (reducedMotion "user" follows the OS).
 * Rotation, breathing and the typing dots are CSS (status.css); this file only switches modes and settles the
 * rotation upright when a spinner stops (states.md §6.4). */
import { useLayoutEffect, useRef } from "react";
import { canonicalD, createMorph, type Morph } from "morphicons/dom";
import { GLYPHS, type GlyphName } from "../../../../system/status.ts";
import { iconMorph, springs } from "../../../../system/motion.ts";

/** spin: rotating (active, visible, < 60 s) · breathe: reduced-motion spinner · still: upright, no loop. */
export type GlyphMode = "spin" | "breathe" | "still";

export const iconSpring = () => ({ stiffness: iconMorph.stiffness, damping: iconMorph.damping });
export const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A persistent morphing glyph: the same <path> survives status changes and morphs to the next glyph. */
export function MorphGlyph({ name, mode, paused, size }: { name: GlyphName; mode: GlyphMode; paused: boolean; size: number }) {
  const svg = useRef<SVGSVGElement>(null);
  const path = useRef<SVGPathElement>(null);
  const morph = useRef<Morph | null>(null);
  const shown = useRef<GlyphName>(name);
  // React renders the first glyph only; morphicons owns `d` afterwards (a changing prop would flash the target).
  const initialD = useRef(canonicalD(GLYPHS[name])).current;

  useLayoutEffect(() => {
    morph.current = createMorph(path.current!, GLYPHS[name], { reducedMotion: "user" });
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
    morph.current.morphTo(GLYPHS[name], iconSpring());
    shown.current = name;
  }, [name]);

  return (
    <svg
      ref={svg}
      className="status__glyph"
      data-paused={paused || undefined}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path ref={path} d={initialD} />
    </svg>
  );
}

/** A static glyph (risk tiers, the kinds legend). */
export function StaticGlyph({ name, size }: { name: GlyphName; size: number }) {
  return (
    <svg className="status__glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={canonicalD(GLYPHS[name])} />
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
