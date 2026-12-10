/* Formats from states.md §5, used by the status components. Copy comes from the registry (system/status.json). */
import { COUNTERS, type CounterId } from "../../../../system/status.ts";

/** Duration (§5): `0.8 秒` (< 10 s) · `41 秒` · `3 分 12 秒` · `2 小时 5 分`. */
export function formatDuration(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return `${s.toFixed(1)} 秒`;
  if (s < 60) return `${Math.floor(s)} 秒`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = Math.floor(s % 60);
    return r ? `${m} 分 ${r} 秒` : `${m} 分`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/** Elapsed time of a long task (§4): minute granularity, updated each minute. */
export function formatElapsed(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 60) return `${min} 分`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} 小时 ${min % 60} 分` : `${h} 小时`;
}

/** Counts (§5): plain number; ≥ 10 000 → `1.2 万`. */
export function formatCount(n: number): string {
  return n < 10_000 ? String(n) : `${(n / 10_000).toFixed(1).replace(/\.0$/, "")} 万`;
}

/** Counter copy from the registry: `counter("unread", 2)` → `2 条未读`. */
export function counter(id: CounterId, n: number): string {
  return COUNTERS[id].template.replace("{n}", formatCount(n));
}

/** Badge text: capped (`99+`) where the counter has a cap. */
export function badgeCount(id: CounterId, n: number): string {
  const cap = (COUNTERS[id] as { cap?: number }).cap;
  return cap !== undefined && n > cap ? `${cap}+` : formatCount(n);
}
