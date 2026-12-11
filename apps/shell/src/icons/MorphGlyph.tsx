import { canonicalD, createMorph, type Morph } from "morphicons/dom";
import { useLayoutEffect, useRef, useState } from "react";

import { iconMorph, springs } from "../theme/motion.ts";
import { ICON_SIZES, NODES, STROKE_PX, type NodeName } from "./registry.ts";

/** spin: rotating (active, visible, < 60 s) · breathe: reduced-motion spinner · still: upright. */
export type GlyphMode = "spin" | "breathe" | "still";

export function iconSpring(): { stiffness: number; damping: number } {
  return { stiffness: iconMorph.stiffness, damping: iconMorph.damping };
}

export function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined") {
    const forced = document.documentElement.dataset["motion"];
    if (forced === "reduced") return true;
    if (forced === "full") return false;
  }
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** strokeWidth on the 24-unit grid that renders the size token's stroke (CSS px) at `size`. */
export function strokeFor(size: number): number {
  const token = [...ICON_SIZES].toReversed().find((s) => s <= size) ?? ICON_SIZES[0];
  return Math.round(((STROKE_PX[token] * 24) / size) * 1000) / 1000;
}

export interface MorphGlyphProps {
  readonly name: NodeName;
  readonly size: number;
  readonly mode?: GlyphMode;
  readonly paused?: boolean;
  readonly canMorph?: (from: NodeName, to: NodeName) => boolean;
  readonly className?: string;
  readonly tag?: string;
}

export function MorphGlyph({
  name,
  size,
  mode = "still",
  paused = false,
  canMorph,
  className = "status__glyph",
  tag,
}: MorphGlyphProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  const morphRef = useRef<Morph | null>(null);
  const shownRef = useRef<NodeName>(name);
  const [initialD] = useState(() => canonicalD(NODES[name]));

  useLayoutEffect(() => {
    const pathEl = pathRef.current;
    if (pathEl === null) return undefined;
    const reducedMode = prefersReducedMotion() ? "always" : "user";
    morphRef.current = createMorph(pathEl, NODES[shownRef.current], {
      reducedMotion: reducedMode,
      strokeWidth: strokeFor(size),
    });
    return () => {
      morphRef.current?.destroy();
      morphRef.current = null;
    };
  }, [size]);

  useLayoutEffect(() => {
    const el = svgRef.current;
    if (el === null) return;
    const was = el.dataset["motion"];
    const angle = was === "spin" && mode !== "spin" ? getComputedStyle(el).transform : "none";
    el.dataset["motion"] = mode;
    if (angle !== "none" && !prefersReducedMotion()) {
      el.animate([{ transform: angle }, { transform: "rotate(0deg)" }], {
        duration: springs.enter.runMs,
        easing: springs.enter.css,
      });
    }
  }, [mode]);

  useLayoutEffect(() => {
    if (shownRef.current === name || morphRef.current === null) return;
    const shouldMorph = !prefersReducedMotion() && (canMorph === undefined || canMorph(shownRef.current, name));
    if (shouldMorph) {
      morphRef.current.morphTo(NODES[name], iconSpring());
    } else {
      morphRef.current.set(NODES[name]);
    }
    shownRef.current = name;
  }, [name, canMorph]);

  return (
    <svg
      ref={svgRef}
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
      <path ref={pathRef} d={initialD} />
    </svg>
  );
}

export function StaticGlyph({ name, size }: { readonly name: NodeName; readonly size: number }) {
  return (
    <svg
      className="status__glyph"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeFor(size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={canonicalD(NODES[name])} />
    </svg>
  );
}
