import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import type { Store, StreamDriver } from "./store";

/** Fixed-size region whose pixels the external probe watches. Nothing else draws here. */
export function MotionLab({ scenario }: { scenario: string }) {
  return (
    <div id="lab" className="relative h-[220px] overflow-hidden rounded-xl border border-neutral-200 bg-white">
      <div className="absolute left-2 top-1 text-[10px] text-neutral-400">lab · {scenario}</div>
      {scenario === "css" && <CssLab />}
      {scenario === "waapi" && <WaapiLab />}
      {scenario === "motion-layout" && <MotionWidthLab />}
      {scenario === "motion-x" && <MotionXLab />}
    </div>
  );
}

function Card({ className, style, innerRef }: { className?: string; style?: React.CSSProperties; innerRef?: React.Ref<HTMLDivElement> }) {
  return (
    <div ref={innerRef} className={`absolute rounded-lg bg-[#0a84ff] shadow ${className ?? ""}`} style={style} />
  );
}

function CssLab() {
  return (
    <>
      <Card className="s2-css-slide" style={{ left: 16, top: 24, width: 60, height: 44 }} />
      <div className="s2-css-expand absolute left-[16px] top-[84px] h-[100px] w-[150px] rounded-lg bg-emerald-500" />
      <div className="s2-css-fade absolute left-[200px] top-[84px] h-[100px] w-[80px] rounded-lg bg-amber-500" />
      <div className="s2-css-spin absolute left-[300px] top-[100px] h-[70px] w-[70px] rounded-md bg-fuchsia-500" />
    </>
  );
}

function WaapiLab() {
  const a = useRef<HTMLDivElement>(null);
  const b = useRef<HTMLDivElement>(null);
  const c = useRef<HTMLDivElement>(null);
  const d = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const anims = [
      a.current!.animate([{ transform: "translateX(0)" }, { transform: "translateX(300px)" }], { duration: 1000, iterations: Infinity, direction: "alternate", easing: "linear" }),
      b.current!.animate([{ transform: "scaleY(0.15)" }, { transform: "scaleY(1)" }], { duration: 1200, iterations: Infinity, direction: "alternate", easing: "linear" }),
      c.current!.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 900, iterations: Infinity, direction: "alternate", easing: "linear" }),
      d.current!.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], { duration: 1500, iterations: Infinity, easing: "linear" }),
    ];
    return () => anims.forEach((x) => x.cancel());
  }, []);
  return (
    <>
      <Card innerRef={a} style={{ left: 16, top: 24, width: 60, height: 44 }} />
      <div ref={b} className="absolute left-[16px] top-[84px] h-[100px] w-[150px] origin-top rounded-lg bg-emerald-500" />
      <div ref={c} className="absolute left-[200px] top-[84px] h-[100px] w-[80px] rounded-lg bg-amber-500" />
      <div ref={d} className="absolute left-[300px] top-[100px] h-[70px] w-[70px] rounded-md bg-fuchsia-500" />
    </>
  );
}

// JS-driven: a spring on `width` (a layout property) runs on the main thread every frame.
function MotionWidthLab() {
  const [wide, setWide] = useState(false);
  return (
    <>
      <motion.div
        className="absolute left-[16px] top-[24px] h-[44px] rounded-lg bg-[#0a84ff]"
        initial={{ width: 60 }}
        animate={{ width: wide ? 360 : 60 }}
        transition={{ type: "spring", stiffness: 120, damping: 14, restDelta: 1, restSpeed: 30 }}
        onAnimationComplete={() => setWide((w) => !w)}
      />
      <motion.div
        className="absolute left-[16px] top-[84px] w-[150px] rounded-lg bg-emerald-500"
        initial={{ height: 20 }}
        animate={{ height: wide ? 120 : 20 }}
        transition={{ type: "spring", stiffness: 120, damping: 14, restDelta: 1, restSpeed: 30 }}
      />
    </>
  );
}

// Motion spring on the `x` independent transform (Motion docs: hardware accelerated).
function MotionXLab() {
  const [right, setRight] = useState(false);
  return (
    <motion.div
      className="absolute left-[16px] top-[24px] h-[44px] w-[60px] rounded-lg bg-[#0a84ff]"
      initial={{ x: 0 }}
      animate={{ x: right ? 300 : 0 }}
      transition={{ type: "spring", stiffness: 120, damping: 14, restDelta: 1, restSpeed: 30 }}
      onAnimationComplete={() => setRight((r) => !r)}
    />
  );
}

/** Live tails of the three streams (always visible, repaints while streaming). */
export function Lanes({ store, driver }: { store: Store; driver: StreamDriver | null }) {
  const [, force] = useState(0);
  useEffect(() => store.subscribeTick(() => force((x) => x + 1)), [store]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {[0, 1, 2].map((i) => {
        const id = driver?.current[i];
        const m = id ? store.get(id) : null;
        const text = m && m.kind === "assistant" ? m.md.slice(-360) : "";
        return (
          <div key={i} className="min-h-0 flex-1 overflow-hidden rounded-xl border border-neutral-200 bg-white p-2">
            <div className="text-[10px] font-semibold text-neutral-500">lane {i + 1} · {driver ? driver.rates[i] : 0} tok/s</div>
            <pre className="whitespace-pre-wrap font-mono text-[10px] leading-snug text-neutral-700">{text}</pre>
          </div>
        );
      })}
    </div>
  );
}
