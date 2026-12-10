/* StatusIndicator — the only way a state is rendered (states.md rule zero, §8).
 * Everything visible comes from the registry (system/status.json → status.ts): word, glyph, colour (the kind's
 * `--status-<kind>-fg` theme alias), motion. Callers pass only the status key, the placement, and the data that
 * belongs to the state: `since` (start of the state, epoch ms) and a `reason` code. There are deliberately no
 * colour, icon, label or className props.
 *
 * Timing (states.md §4): nothing before `showAfterMs`; the label changes after `after.ms`; an active glyph rotates
 * only while visible and under 60 s since `since`, then freezes upright and the elapsed time carries liveness,
 * updated each minute. Without `since`, the state is taken to start when the indicator mounts. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { KINDS, REASONS, STATUS, type ReasonOf, type Spec, type StatusKey } from "../../../../system/status.ts";
import { PROPOSED, PROPOSED_REASONS, isProposed, type AnyStatusKey, type ProposedReasonOf, type ProposedSpec } from "./proposed";
import { curves, durations, springs } from "../../../../system/motion.ts";
import { MorphGlyph, TypingGlyph, prefersReducedMotion, type GlyphMode } from "./Glyph";
import { formatElapsed } from "./format";
import "./status.css";

export type Placement = "dot" | "icon" | "label" | "row";

/** A registry state, or a proposal awaiting C0 (proposed.ts; D1). Same fields the indicator reads. */
type AnySpec = Spec | ProposedSpec;
export const specOf = (k: AnyStatusKey): AnySpec => (isProposed(k) ? PROPOSED[k] : STATUS[k]);
export const reasonTextOf = (code: string): string | null =>
  (REASONS as Record<string, string>)[code] ?? (PROPOSED_REASONS as Record<string, string>)[code] ?? null;
type ReasonFor<K extends AnyStatusKey> = (K extends StatusKey ? ReasonOf<K> : never) | ProposedReasonOf<K>;

export type StatusIndicatorProps<K extends AnyStatusKey> = {
  status: K;
  placement: Placement;
  /** When the entity entered this state (epoch ms). Drives elapsed time, `after` and `showAfterMs`. */
  since?: number;
  /** Reason code for this state (registry `reasons`); defaults to the state's `defaultReason`. */
  reason?: ReasonFor<K>;
};

/** Spinner stops rotating after this long in view (states.md §4, decision 3). */
export const LONG_TASK_MS = 60_000;
const GLYPH_SIZE: Record<Placement, number> = { dot: 12, icon: 16, label: 14, row: 16 };

/** Motion tokens for status.css, from motion.json (generated motion.ts); the HeroUI prototype has no tokens.css. */
const MOTION_VARS = {
  "--status-fast": `${durations.fast}ms`,
  "--status-spin": `${durations.spin}ms`,
  "--status-ease": curves.standard,
  "--status-linear": curves.linear,
} as CSSProperties;

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** Visible = in the viewport and the window is not hidden. */
function useVisible(el: HTMLElement | null): boolean {
  const [inView, setInView] = useState(true);
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [el]);
  useEffect(() => {
    const on = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return inView && pageVisible;
}

/** The next moment the rendering changes: showAfterMs, after.ms, 60 s, then every minute of a long task. */
function nextMark(spec: AnySpec, elapsed: number): number | null {
  const marks: number[] = [];
  if (spec.showAfterMs !== undefined) marks.push(spec.showAfterMs);
  if (spec.after) marks.push(spec.after.ms);
  if (spec.kind === "active") marks.push(elapsed < LONG_TASK_MS ? LONG_TASK_MS : (Math.floor(elapsed / 60_000) + 1) * 60_000);
  const next = marks.filter((m) => m > elapsed);
  return next.length ? Math.min(...next) : null;
}

/** Elapsed ms since the state began, re-rendering at the marks that change the output. */
function useElapsed(status: AnyStatusKey, since: number | undefined): number {
  const [mounted, setMounted] = useState(() => ({ status, at: Date.now() }));
  if (mounted.status !== status) setMounted({ status, at: Date.now() }); // a new state starts now
  const start = since ?? mounted.at;
  const [, tick] = useState(0);
  const elapsed = Date.now() - start;
  const next = nextMark(specOf(status), elapsed);
  useEffect(() => {
    if (next === null) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.max(0, next - (Date.now() - start)) + 20);
    return () => clearTimeout(t);
  }, [next, start]);
  return elapsed;
}

export function StatusIndicator<K extends AnyStatusKey>({ status, placement, since, reason }: StatusIndicatorProps<K>) {
  const spec: AnySpec = specOf(status);
  const kind = KINDS[spec.kind];
  const reduced = useReducedMotion();
  const [root, setRoot] = useState<HTMLSpanElement | null>(null);
  const visible = useVisible(root);
  const elapsed = useElapsed(status, since);

  // One-shot motion when the kind changes (states.md §6.4). Glyph morphs and the spinner settle are in Glyph.tsx.
  const prevKind = useRef(spec.kind);
  useLayoutEffect(() => {
    const from = prevKind.current;
    prevKind.current = spec.kind;
    if (!root || from === spec.kind) return;
    const fade = { duration: durations.fast, easing: curves.standard };
    if (kind.motion === "enter-needs-owner" && !reduced) {
      root.animate([{ transform: "scale(.9)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: springs.enter.runMs, easing: springs.enter.css });
    } else if (kind.motion !== "none") {
      root.animate([{ opacity: 0.35 }, { opacity: 1 }], fade); // crossfade; into-active fades the spinner in
    }
  }, [status, root, spec.kind, kind.motion, reduced]);

  if (spec.label === null) return null; // ready / idle without a word: no indicator (states.md §1)
  if (spec.showAfterMs !== undefined && elapsed < spec.showAfterMs) return null;

  const label = spec.after && elapsed >= spec.after.ms ? spec.after.label : spec.label;
  const active = spec.kind === "active";
  const long = active && elapsed >= LONG_TASK_MS;
  const mode: GlyphMode = !active || long ? "still" : reduced ? "breathe" : "spin";
  const code = (reason ?? spec.defaultReason) as string | undefined;
  const reasonText = code ? reasonTextOf(code) : null;
  const elapsedText = long ? formatElapsed(elapsed) : null;
  const full = [label, reasonText, elapsedText].filter(Boolean).join("，");
  const size = GLYPH_SIZE[placement];

  const glyph =
    spec.glyph === null ? null : spec.glyph === "@typing" ? (
      <TypingGlyph mode={mode} paused={!visible} size={size} />
    ) : (
      <MorphGlyph name={spec.glyph} mode={mode} paused={!visible} size={size} />
    );
  if ((placement === "dot" || placement === "icon") && !glyph) return null;

  const common = {
    ref: setRoot,
    className: `status status--${placement}`,
    "data-status": status,
    "data-kind": spec.kind,
    "data-proposed": isProposed(status) ? (spec as ProposedSpec).gap : undefined,
    style: { ...MOTION_VARS, color: `var(${kind.cssVar})` } as CSSProperties,
  };

  if (placement === "dot" || placement === "icon") {
    return (
      <span {...common} role="img" aria-label={full} title={full}>
        {glyph}
      </span>
    );
  }
  return (
    <span {...common} title={reasonText && placement === "label" ? full : undefined}>
      {glyph}
      <span className="status__label">{label}</span>
      {placement === "row" && reasonText && <span className="status__meta">{reasonText}</span>}
      {elapsedText && <span className="status__meta">{elapsedText}</span>}
    </span>
  );
}
