import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { MorphGlyph, prefersReducedMotion, type GlyphMode } from "../icons/MorphGlyph.tsx";
import { curves, durations, springs } from "../theme/motion.ts";
import { nextStatusMark, resolveStatusPresentation, type Placement } from "./model.ts";
import { KINDS, specOf, type ReasonOf, type StatusKey } from "./registry.ts";

import "./status.css";

/** Closed props: screens may pass ONLY status, placement, since, and reason. */
export interface StatusIndicatorProps<K extends StatusKey> {
  readonly status: K;
  readonly placement: Placement;
  readonly since?: number;
  readonly reason?: ReasonOf<K>;
}

const StatusNowContext = createContext<(() => number) | null>(null);

export const StatusNowProvider = StatusNowContext.Provider;

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(prefersReducedMotion());
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

function useVisible(el: HTMLElement | null): boolean {
  const [inView, setInView] = useState(true);
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState !== "hidden",
  );
  useEffect(() => {
    if (el === null || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver((entries) => {
      const first = entries[0];
      if (first !== undefined) setInView(first.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [el]);
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const onVis = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  return inView && pageVisible;
}

function useElapsed(status: StatusKey, since: number | undefined): number {
  const injectedNow = useContext(StatusNowContext);
  const getNow = injectedNow ?? Date.now;
  const [mounted, setMounted] = useState(() => ({ status, at: getNow() }));
  if (mounted.status !== status) {
    setMounted({ status, at: getNow() });
  }
  const start = since ?? mounted.at;
  const [, setTick] = useState(0);
  const elapsed = Math.max(0, getNow() - start);
  const next = nextStatusMark(specOf(status), elapsed);

  useEffect(() => {
    if (next === null || injectedNow !== null) return undefined;
    const delay = Math.max(0, next - (Date.now() - start)) + 20;
    const timer = setTimeout(() => setTick((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [next, start, injectedNow]);

  return elapsed;
}

function TypingGlyph({
  mode,
  paused,
  size,
}: {
  readonly mode: GlyphMode;
  readonly paused: boolean;
  readonly size: number;
}) {
  return (
    <span
      className="status__typing"
      data-motion={mode}
      data-paused={paused || undefined}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <i />
      <i />
      <i />
    </span>
  );
}

export function StatusIndicator<K extends StatusKey>({ status, placement, since, reason }: StatusIndicatorProps<K>) {
  const spec = specOf(status);
  const kind = KINDS[spec.kind];
  const reduced = useReducedMotion();
  const [root, setRoot] = useState<HTMLSpanElement | null>(null);
  const visible = useVisible(root);
  const elapsed = useElapsed(status, since);
  const resolved = resolveStatusPresentation(status, placement, elapsed, reason, reduced);

  const prevKindRef = useRef(spec.kind);
  useLayoutEffect(() => {
    const from = prevKindRef.current;
    prevKindRef.current = spec.kind;
    if (root === null || from === spec.kind) return;
    if (kind.motion === "enter-needs-owner" && !reduced) {
      root.animate(
        [
          { transform: "scale(.9)", opacity: 0 },
          { transform: "none", opacity: 1 },
        ],
        { duration: springs.enter.runMs, easing: springs.enter.css },
      );
    } else if (kind.motion !== "none") {
      root.animate([{ opacity: 0.35 }, { opacity: 1 }], {
        duration: durations.fast,
        easing: curves.standard,
      });
    }
  }, [root, spec.kind, kind.motion, reduced]);

  if (!resolved.visible) return null;

  const glyph =
    resolved.glyph === null ? null : resolved.glyph === "@typing" ? (
      <TypingGlyph mode={resolved.mode} paused={!visible} size={resolved.size} />
    ) : (
      <MorphGlyph name={resolved.glyph} mode={resolved.mode} paused={!visible} size={resolved.size} />
    );

  if (placement === "dot" || placement === "icon") {
    return (
      <span
        ref={setRoot}
        className={`status status--${placement}`}
        data-status={status}
        data-kind={resolved.kind}
        style={{ color: `var(${resolved.cssVar})` }}
        aria-label={resolved.fullText}
        title={resolved.fullText}
      >
        {glyph}
        <span className="sr-only">{resolved.fullText}</span>
      </span>
    );
  }

  return (
    <span
      ref={setRoot}
      className={`status status--${placement}`}
      data-status={status}
      data-kind={resolved.kind}
      style={{ color: `var(${resolved.cssVar})` }}
      title={resolved.reasonText !== null && placement === "label" ? resolved.fullText : undefined}
    >
      {glyph}
      <span className="status__label">{resolved.label}</span>
      {placement === "row" && resolved.reasonText !== null && (
        <span className="status__meta">{resolved.reasonText}</span>
      )}
      {resolved.elapsedText !== null && <span className="status__meta">{resolved.elapsedText}</span>}
    </span>
  );
}
