import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { Streamdown } from "streamdown";
import { code } from "@streamdown/code";
import { type Store, useIds, useMsg, useOpen } from "./store";

const plugins = { code };
const THEMES: ["github-light", "github-dark"] = ["github-light", "github-dark"];

const Row = memo(function Row({ store, id }: { store: Store; id: string }) {
  const m = useMsg(store, id);
  const open = useOpen(store, id);
  switch (m.kind) {
    case "user":
      return (
        <div className="flex justify-end px-6 py-2">
          <div className="max-w-[70%] rounded-2xl bg-[#0a84ff] px-4 py-2 text-white">{m.text}</div>
        </div>
      );
    case "assistant":
      return (
        <div className="px-6 py-2">
          <div className="mb-1 text-xs font-semibold text-neutral-500">{m.bot}{m.streaming ? " · streaming" : ""}</div>
          <div className="rounded-xl bg-white px-4 py-3 shadow-sm">
            <Streamdown plugins={plugins} shikiTheme={THEMES} isAnimating={m.streaming} mode={m.streaming ? "streaming" : "static"}>
              {m.md}
            </Streamdown>
          </div>
        </div>
      );
    case "tools":
      return (
        <div className="px-6 py-1" data-kind="tools" data-open={open ? "1" : "0"}>
          <button
            className="flex w-full items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-left text-xs text-neutral-600"
            onClick={() => store.toggle(id)}
          >
            <span className="inline-block w-3">{open ? "▾" : "▸"}</span>
            <span className="font-medium">{m.bot}</span>
            <span>{m.title}</span>
          </button>
          {open && (
            <div className="mt-1 space-y-1 rounded-lg border border-neutral-200 bg-white p-2">
              {m.items.map((t, i) => (
                <div key={i} className="font-mono text-[11px]">
                  <div className={t.ok ? "text-emerald-700" : "text-red-700"}>$ {t.cmd}</div>
                  <pre className="whitespace-pre-wrap text-neutral-500">{t.out}</pre>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    case "approval":
      return (
        <div className="px-6 py-2">
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3">
            <div className="text-xs font-semibold text-amber-800">{m.bot} requests approval</div>
            <code className="mt-1 block rounded bg-white px-2 py-1 font-mono text-xs">{m.command}</code>
            <div className="mt-1 text-xs text-neutral-600">{m.reason}</div>
            <div className="mt-2 flex gap-2">
              <button className="rounded-md bg-neutral-900 px-3 py-1 text-xs text-white">Allow</button>
              <button className="rounded-md border border-neutral-300 px-3 py-1 text-xs">Deny</button>
              <span className="ml-auto text-xs text-neutral-500">{m.state}</span>
            </div>
          </div>
        </div>
      );
  }
});

function estimate(store: Store, id: string): number {
  const m = store.get(id);
  if (m.kind === "user") return 56;
  if (m.kind === "tools") return store.isOpen(id) ? 220 : 40;
  if (m.kind === "approval") return 130;
  return 120 + Math.min(900, m.md.length * 0.45);
}

export type TranscriptApi = {
  el: HTMLDivElement;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  stick: { current: boolean };
};

export function Transcript({ store, apiRef }: { store: Store; apiRef: RefObject<TranscriptApi | null> }) {
  const ids = useIds(store);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const virtualizer = useVirtualizer({
    count: ids.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => estimate(store, ids[i]!),
    getItemKey: (i) => ids[i]!,
    overscan: 6,
  });

  useLayoutEffect(() => {
    apiRef.current = { el: scrollRef.current!, virtualizer, stick };
  });

  // Autoscroll: when the content height changes and we are pinned, jump to the
  // bottom before paint (ResizeObserver callbacks run after layout, before paint).
  useEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight - el.clientHeight;
    });
    ro.observe(sizerRef.current!);
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) stick.current = false;
    };
    const onScroll = () => {
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 4) stick.current = true;
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  const items = virtualizer.getVirtualItems();
  return (
    <div ref={scrollRef} id="transcript" className="h-full overflow-y-auto" style={{ contain: "strict" }}>
      <div ref={sizerRef} style={{ height: virtualizer.getTotalSize(), position: "relative", width: "100%" }}>
        {items.map((vi) => (
          <div
            key={vi.key}
            data-index={vi.index}
            data-id={ids[vi.index]}
            ref={virtualizer.measureElement}
            style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vi.start}px)` }}
          >
            <Row store={store} id={ids[vi.index]!} />
          </div>
        ))}
      </div>
    </div>
  );
}
