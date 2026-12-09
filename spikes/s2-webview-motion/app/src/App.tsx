import { useEffect, useMemo, useRef, useState } from "react";
import { generateTranscript } from "./data";
import { Store, StreamDriver } from "./store";
import { Transcript, type TranscriptApi } from "./Transcript";
import { Lanes, MotionLab } from "./MotionLab";
import { type Config, frames, geometry, getConfig, quit, rafMeter, rectOf, report, sleep } from "./bench";

const INITIAL_MESSAGES = 1200;
const NO_STREAM = new Set(["raf-idle", "idle"]);
const READ_HISTORY = new Set(["scroll", "scroll-fling", "anchor"]);

export function App() {
  const store = useMemo(() => new Store(generateTranscript(INITIAL_MESSAGES)), []);
  const api = useRef<TranscriptApi | null>(null);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [driver, setDriver] = useState<StreamDriver | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const c = await getConfig();
      if (cancelled) return;
      setCfg(c);
      await frames(2);
      await report("ready", { perfNow: performance.now(), messages: store.getIds().length, dpr: devicePixelRatio });
      await runScenario(c, store, api, setDriver);
    })();
    return () => {
      cancelled = true;
    };
  }, [store]);

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1 border-r border-neutral-200">
        <Transcript store={store} apiRef={api} />
      </div>
      <div className="flex w-[400px] flex-col gap-2 p-2">
        <MotionLab scenario={cfg?.scenario ?? ""} />
        <Lanes store={store} driver={driver} />
      </div>
    </div>
  );
}

async function runScenario(
  c: Config,
  store: Store,
  api: React.RefObject<TranscriptApi | null>,
  setDriver: (d: StreamDriver) => void,
) {
  const t = api.current!;
  if (c.scenario === "idle-cold") return quit(); // cold-start probe: exit right after first render
  if (READ_HISTORY.has(c.scenario)) {
    t.stick.current = false;
    t.virtualizer.scrollToIndex(600, { align: "start" });
  } else {
    t.stick.current = true;
    t.el.scrollTop = t.el.scrollHeight;
  }
  let driver: StreamDriver | null = null;
  if (!NO_STREAM.has(c.scenario)) {
    driver = new StreamDriver(store);
    driver.start();
    setDriver(driver);
  }
  await sleep(1500); // warm-up: Shiki grammars load, stream settles

  const geo = await geometry();
  await report("armed", {
    scenario: c.scenario,
    geometry: geo,
    rects: { transcript: rectOf("#transcript"), lab: rectOf("#lab") },
    dpr: devicePixelRatio,
    overflowAnchorSupported: CSS.supports("overflow-anchor", "auto"),
  });

  if (c.scenario === "anchor") {
    const res = await anchorTest(store, t);
    await report("anchor", res);
  } else {
    const scrollTop0 = t.el.scrollTop;
    const tokens0 = driver?.tokens ?? 0;
    const flush0 = store.flushes;
    let scrollEvents = 0;
    const onScroll = () => scrollEvents++;
    t.el.addEventListener("scroll", onScroll, { passive: true });
    const meter = rafMeter();
    await sleep(c.duration_ms);
    const raf = meter.stop();
    t.el.removeEventListener("scroll", onScroll);
    await report("page", {
      scenario: c.scenario,
      raf,
      scrollEvents,
      scrollTravel: Math.abs(t.el.scrollTop - scrollTop0),
      tokensPerSecond: driver ? ((driver.tokens - tokens0) * 1000) / c.duration_ms : 0,
      flushesPerSecond: ((store.flushes - flush0) * 1000) / c.duration_ms,
      messages: store.getIds().length,
      mountedRows: document.querySelectorAll("[data-index]").length,
    });
  }
  driver?.stop();
  await sleep(c.scenario === "idle" ? 0 : 300);
  await quit();
}

/**
 * Scroll anchoring: expand (then collapse) a tool group that sits entirely above the
 * viewport while reading mid-history with streaming on. The first fully visible row
 * must not move on screen. Sampled every animation frame for 20 frames.
 */
async function anchorTest(store: Store, t: TranscriptApi) {
  const trials: unknown[] = [];
  const el = t.el;
  const rowsSorted = () =>
    [...el.querySelectorAll<HTMLElement>("[data-index]")].sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index));

  for (let trial = 0; trial < 6; trial++) {
    await frames(20);
    const viewTop = el.getBoundingClientRect().top;
    const rows = rowsSorted();
    const above = rows.filter((r) => r.querySelector('[data-kind="tools"]') && r.getBoundingClientRect().bottom <= viewTop);
    const target = above[above.length - 1];
    const anchor = rows.find((r) => r.getBoundingClientRect().top >= viewTop);
    if (!target || !anchor) {
      el.scrollTop += 500;
      trials.push({ trial, skipped: "no mounted tool group above viewport" });
      continue;
    }
    const targetId = target.dataset.id!;
    const wasOpen = store.isOpen(targetId);
    const y0 = anchor.getBoundingClientRect().top;
    const h0 = target.getBoundingClientRect().height;
    const st0 = el.scrollTop;
    store.toggle(targetId);
    const drift: number[] = [];
    for (let i = 0; i < 20; i++) {
      await frames(1);
      drift.push(Math.round((anchor.getBoundingClientRect().top - y0) * 100) / 100);
    }
    const h1 = target.getBoundingClientRect().height;
    trials.push({
      trial,
      action: wasOpen ? "collapse" : "expand",
      targetIndex: Number(target.dataset.index),
      anchorIndex: Number(anchor.dataset.index),
      targetHeightDelta: Math.round(h1 - h0),
      scrollTopDelta: Math.round(el.scrollTop - st0),
      maxAbsDriftPx: Math.max(...drift.map(Math.abs)),
      firstFrameDriftPx: drift[0],
      drift,
    });
    if (trial % 2 === 1) el.scrollTop += 700; // move on to a fresh region
  }
  const done = trials.filter((x): x is { maxAbsDriftPx: number } => typeof (x as { maxAbsDriftPx?: number }).maxAbsDriftPx === "number");
  return {
    trials,
    pass: done.length >= 4 && done.every((x) => x.maxAbsDriftPx <= 1),
    worstDriftPx: Math.max(0, ...done.map((x) => x.maxAbsDriftPx)),
  };
}
