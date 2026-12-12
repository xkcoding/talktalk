// Only inspect the product's usernoted messages. Ignore other requests and
// older deliveries of this same key. The compact log uses local wall time.
export function deliveryMs(log: string, key: string, start: number): number {
  for (const line of log.split("\n")) {
    if (
      !line.includes('Delivering <NotificationRecord app:"dev.talktalk.shell.notifier"') ||
      !line.includes('req:"' + key + '"')
    )
      continue;
    const time = line.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d{3})/);
    if (!time) continue;
    const ms = Date.parse(time[1] + "T" + time[2]) - start;
    if (ms >= 0) return ms;
  }
  throw new Error("No matching usernoted delivery timestamp");
}

export interface Observation {
  before: string;
  after: string;
  alive: boolean;
  latency: number;
  recorded: boolean;
}
export function summarize(
  trials: Observation[],
  observed: {
    attributed: number;
    windows: number;
    dock: number;
    prompts: number;
    duplicates: number;
  },
) {
  const n = trials.length;
  if (n < 20 || Object.values(observed).some((value) => !Number.isSafeInteger(value) || value < 0 || value > n))
    throw new Error("incomplete observations");
  const warm = trials.map((t) => t.latency).toSorted((a, b) => a - b);
  const median = ((warm[Math.floor((n - 1) / 2)] ?? Infinity) + (warm[Math.floor(n / 2)] ?? Infinity)) / 2;
  const focusChanges = trials.filter((t) => t.before !== t.after).length;
  const survivingHelpers = trials.filter((t) => t.alive).length;
  const missingResults = trials.filter((t) => !t.recorded).length;
  const { attributed, windows, dock, prompts, duplicates } = observed;
  // S5 ad hoc baseline (provisional). No authorized ad hoc baseline was recorded.
  const limit = 1.5 * 149;
  return {
    n,
    ...observed,
    focusChanges,
    survivingHelpers,
    missingResults,
    warm,
    median,
    limit,
    pass:
      attributed === n &&
      windows + dock + prompts + duplicates + focusChanges + survivingHelpers + missingResults === 0 &&
      median <= limit,
  };
}
