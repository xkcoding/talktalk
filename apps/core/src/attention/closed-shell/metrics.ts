// Only inspect the product's usernoted messages. Ignore other requests and
// older deliveries of this same key. The compact log uses local wall time.
export function deliveryMs(log: string, key: string, start: number): number {
  return deliveryEvidence(log, key, start).latency;
}

export function deliveryEvidence(log: string, key: string, start: number, previous?: string) {
  const lines = log
    .replaceAll('\\134"', '"')
    .split("\n")
    .filter((line) => {
      if (!line.includes('app:"dev.talktalk.shell.notifier"') || !line.includes('req:"' + key + '"')) return false;
      const stamp = line.slice(0, 23).replace(" ", "T");
      return Date.parse(stamp) >= start;
    });
  const delivered = lines.find((line) => line.includes("Delivering <NotificationRecord"));
  if (!delivered) throw new Error("No matching usernoted delivery timestamp");
  const latency = Date.parse(delivered.slice(0, 23).replace(" ", "T")) - start;
  const uuid = delivered.match(/uuid:"([^"]+)"/)?.[1] ?? "";
  const presented = lines.some(
    (line) =>
      line.includes("Presenting <NotificationRecord") &&
      line.includes('uuid:"' + uuid + '"') &&
      line.includes("as banner"),
  );
  // macOS 26 removes the previous record before adding a new UUID for the
  // same key. updatedExisting is false even on these successful replacements.
  const replaced =
    !!previous &&
    uuid !== "" &&
    (delivered.includes("updatedExisting: true") ||
      lines.some((line) => line.includes("_removeDelivered: Removed") && line.includes('uuid:"' + previous + '"')));
  return { latency, uuid, presented, replaced };
}

export type ProbeData = {
  window: boolean;
  dock: boolean;
  samples: number;
  presented: boolean;
  replaced: boolean;
  prompt: boolean;
};

function isTalktalk(id: string) {
  return id === "dev.talktalk.shell" || id === "dev.talktalk.shell.notifier";
}

// Compare in memory. Only exact product IDs may leave the focus probe.
export function focusReport(before: string, after: string) {
  const frontmostChanged = before !== after;
  return {
    frontmostChanged,
    becameTalktalk: frontmostChanged && isTalktalk(after),
    ...(isTalktalk(before) ? { talktalkBefore: before } : {}),
    ...(isTalktalk(after) ? { talktalkAfter: after } : {}),
  };
}

export interface Observation {
  frontmostChanged: boolean;
  alive: boolean;
  latency: number;
  recorded: boolean;
}
export function summarize(
  trials: Observation[],
  observed: {
    attributed: number | null;
    windows: number;
    dock: number;
    prompts: number;
    duplicates: number;
  },
) {
  const n = trials.length;
  if (
    n < 20 ||
    Object.values(observed).some((value) => value !== null && (!Number.isSafeInteger(value) || value < 0 || value > n))
  )
    throw new Error("incomplete observations");
  const warm = trials.map((t) => t.latency).toSorted((a, b) => a - b);
  const median = ((warm[Math.floor((n - 1) / 2)] ?? Infinity) + (warm[Math.floor(n / 2)] ?? Infinity)) / 2;
  const focusChanges = trials.filter((t) => t.frontmostChanged).length;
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
      (attributed === null || attributed === n) &&
      windows + dock + prompts + duplicates + focusChanges + survivingHelpers + missingResults === 0 &&
      median <= limit,
  };
}
