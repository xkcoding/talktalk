// In-page measurement helpers and the bridge to the Rust side.
import { invoke } from "@tauri-apps/api/core";

export type Config = { scenario: string; duration_ms: number; unlock_fps: boolean };
export type Geometry = { outer: [number, number, number, number]; inner: [number, number, number, number]; scale: number };

const inTauri = typeof (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== "undefined";

export async function getConfig(): Promise<Config> {
  if (!inTauri) {
    const q = new URLSearchParams(location.search);
    return { scenario: q.get("scenario") ?? "raf-stream", duration_ms: Number(q.get("ms") ?? 6000), unlock_fps: false };
  }
  return invoke<Config>("get_config");
}
export async function geometry(): Promise<Geometry | null> {
  return inTauri ? invoke<Geometry>("geometry") : null;
}
export async function report(name: string, data: unknown): Promise<void> {
  if (!inTauri) {
    console.log("report", name, data);
    return;
  }
  await invoke("report", { name, data });
}
export async function quit(): Promise<void> {
  if (inTauri) await invoke("quit");
}

export const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function frames(n: number) {
  for (let i = 0; i < n; i++) await nextFrame();
}

export function intervalStats(ts: number[]) {
  const iv: number[] = [];
  for (let i = 1; i < ts.length; i++) iv.push(ts[i]! - ts[i - 1]!);
  const s = [...iv].sort((a, b) => a - b);
  const p = (q: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]! : 0);
  const span = ts.length > 1 ? ts[ts.length - 1]! - ts[0]! : 0;
  const hist: Record<string, number> = {};
  for (const v of iv) {
    const n = Math.max(1, Math.round(v / (1000 / 120)));
    const k = n >= 6 ? "6+" : String(n);
    hist[k] = (hist[k] ?? 0) + 1;
  }
  return {
    count: ts.length,
    fps: span > 0 ? ((ts.length - 1) * 1000) / span : 0,
    median: p(0.5), p95: p(0.95), p99: p(0.99), max: s[s.length - 1] ?? 0,
    over12_5: iv.filter((v) => v > 12.5).length,
    over16_7: iv.filter((v) => v > 16.7).length,
    over33_4: iv.filter((v) => v > 33.4).length,
    periodsHistogram120: hist,
    sample: iv.slice(0, 40).map((v) => Math.round(v * 100) / 100),
  };
}

/** Record requestAnimationFrame timestamps until stop() is called. */
export function rafMeter() {
  const ts: number[] = [];
  let on = true;
  const loop = (t: number) => {
    ts.push(t);
    if (on) requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return { stop: () => ((on = false), intervalStats(ts)) };
}

export function rectOf(sel: string): [number, number, number, number] | null {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return [r.left, r.top, r.width, r.height];
}
