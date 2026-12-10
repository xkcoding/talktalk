// Pure aggregations over normalised records. Definitions: scripts/baseline/DEFINITIONS.md.

export interface Dated {
  readonly session: string;
  readonly ts: string;
}

/** Distinct sessions per UTC calendar day that has ≥1 event: active days, mean (1 decimal), max. */
export function parallelSessions(events: readonly Dated[]): {
  activeDays: number;
  avgPerDay: number;
  maxPerDay: number;
} {
  const byDay = new Map<string, Set<string>>();
  for (const event of events) {
    const day = event.ts.slice(0, 10);
    const set = byDay.get(day) ?? new Set<string>();
    set.add(event.session);
    byDay.set(day, set);
  }
  const counts = [...byDay.values()].map((set) => set.size);
  if (counts.length === 0) return { activeDays: 0, avgPerDay: 0, maxPerDay: 0 };
  const avg = counts.reduce((sum, n) => sum + n, 0) / counts.length;
  return { activeDays: counts.length, avgPerDay: round(avg, 1), maxPerDay: Math.max(...counts) };
}

/** Lanes returned at least once / three times or more, from per-lane return counts (lanes with 0 included). */
export function reworkRate(returnsPerLane: ReadonlyMap<string, number>): {
  lanes: number;
  returnedAtLeastOnce: number;
  returnedThreeOrMore: number;
  rate: number;
} {
  const values = [...returnsPerLane.values()];
  const once = values.filter((n) => n >= 1).length;
  return {
    lanes: values.length,
    returnedAtLeastOnce: once,
    returnedThreeOrMore: values.filter((n) => n >= 3).length,
    rate: values.length === 0 ? 0 : round(once / values.length, 3),
  };
}

/** Keys seen more than once: how many distinct keys repeat, and how many extra occurrences they add. */
export function repeats(keys: readonly string[]): { distinct: number; repeatedKeys: number; extraOccurrences: number } {
  const counts = countBy(keys, (key) => key);
  const repeated = [...counts.values()].filter((n) => n > 1);
  return {
    distinct: counts.size,
    repeatedKeys: repeated.length,
    extraOccurrences: repeated.reduce((sum, n) => sum + n - 1, 0),
  };
}

/** Number of event timestamps strictly after `from` and at or before `to` (ISO strings compare lexically). */
export function eventsBetween(sortedTimestamps: readonly string[], from: string, to: string): number {
  let n = 0;
  for (const ts of sortedTimestamps) {
    if (ts > to) break;
    if (ts > from) n += 1;
  }
  return n;
}

export function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}

/** Sorted plain object (deterministic JSON). */
export function sortedRecord(map: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries([...map.entries()].toSorted(([a], [b]) => a.localeCompare(b)));
}

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index] ?? 0;
}

export function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export const share = (part: number, whole: number): number => (whole === 0 ? 0 : round(part / whole, 3));
